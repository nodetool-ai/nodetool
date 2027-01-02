// S5 of daemon.md: the gap operations. documents.lifecycle.v1, assets.write.v1
// and projects.write.v1 against the real nodetool-daemon: the metadata
// compare-and-set, the import handoff of 4.8 with its crash points and its copy
// path, the reconnect classes of 4.10 and the one event of documents.rename.
#include "daemon_test.h"

#include "folder_lock.h"
#include "gap_files.h"
#include "gap_names.h"
#include "gap_store.h"
#include "unicode_nfc.h"

#include <atomic>
#include <fstream>
#include <thread>

#if !defined(_WIN32)
#include <sys/resource.h>
#include <unistd.h>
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
    require(client->supports("assets.unified.v1"), "assets.unified.v1");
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
    std::error_code eqEc;
    require(fs::equivalent(fs::path(staged.at("path").get<std::string>()).parent_path(), f.folder() / ".nodetool" / "staging", eqEc) && !eqEc,
            "the staging folder");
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

void unifiedStageAndImport() {
    // Direct Unicode NFC unit checks (Latin combining, Hangul Jamo, Vietnamese canonical ordering).
    require(server::unicode::normalizeNfc("Cafe\xCC\x81") == "Caf\xC3\xA9", "NFC composes e + acute");
    require(server::unicode::normalizeNfc("\xE1\x84\x92\xE1\x85\xA1\xE1\x86\xAB") == "\xED\x95\x9C", "NFC composes Hangul Jamo");
    require(server::unicode::normalizeNfc("a\xCC\x82\xCC\xA3") == "\xE1\xBA\xAD", "NFC reorders+composes Vietnamese marks");
    require(server::unicode::normalizeNfc("a\xCC\xA3\xCC\x82") == "\xE1\xBA\xAD", "NFC canonicalizes reversed marks identically");

    const Fixture f = makeFixture("gaps-unified-stage-import");
    const std::string project = f.users.at("1").at("projectId");
    auto client = connect(f.database);

    // 1. Custom directory ("Generated") and project root (""), plus invalid/nested directory refusals.
    const Json genStaged = okValue(
        client->call("assets.stage", {{"projectId", project}, {"name", "render.txt"}, {"contentType", "text/plain"}, {"directory", "Generated"}}).wait(),
        "stage Generated").result;
    writeFile(genStaged.at("path").get<std::string>(), "gen-bytes");
    const Json genRow = payloadOf(okValue(
        client->call("assets.import", {{"handle", genStaged.at("handle")}, {"timelineId", "tl-1"}, {"sketchDocumentId", "sk-1"}}).wait(),
        "import Generated"));
    require(genRow.at("workspace_path") == "Generated/render.txt", "directory=Generated lands in Generated/");
    require(genRow.at("timeline_id") == "tl-1", "import persists timelineId");
    require(genRow.at("sketch_document_id") == "sk-1", "import persists sketchDocumentId");
    require(readFile(f.folder() / "Generated" / "render.txt") == "gen-bytes", "Generated file written");

    const Json rootStaged = okValue(
        client->call("assets.stage", {{"projectId", project}, {"name", "readme.txt"}, {"contentType", "text/plain"}, {"directory", ""}}).wait(),
        "stage root").result;
    writeFile(rootStaged.at("path").get<std::string>(), "root-bytes");
    const Json rootRow = payloadOf(okValue(client->call("assets.import", {{"handle", rootStaged.at("handle")}}).wait(), "import root"));
    require(rootRow.at("workspace_path") == "readme.txt", "directory='' lands in project root");
    require(readFile(f.folder() / "readme.txt") == "root-bytes", "root file written");

    fs::create_directories(f.folder() / "NestedProj" / ".nodetool");
    refused(client->call("assets.stage", {{"projectId", project}, {"name", "x.txt"}, {"contentType", "text/plain"}, {"directory", "../outside"}}).wait(),
            Errc::Invalid, "outside", "escape directory refused");
    refused(client->call("assets.stage", {{"projectId", project}, {"name", "x.txt"}, {"contentType", "text/plain"}, {"directory", ".nodetool"}}).wait(),
            Errc::Invalid, ".nodetool", ".nodetool directory refused");
    refused(client->call("assets.stage", {{"projectId", project}, {"name", "x.txt"}, {"contentType", "text/plain"}, {"directory", "NestedProj/Sub"}}).wait(),
            Errc::Invalid, "another project", "nested project directory refused");

    // 2. Unicode NFC normalization in fileStem: NFD and NFC names produce NFC stems and collide cleanly.
    const Json nfdStaged = okValue(
        client->call("assets.stage", {{"projectId", project}, {"name", "Cafe\xCC\x81.txt"}, {"contentType", "text/plain"}}).wait(),
        "stage NFD").result;
    writeFile(nfdStaged.at("path").get<std::string>(), "nfd-1");
    const Json nfdRow = payloadOf(okValue(client->call("assets.import", {{"handle", nfdStaged.at("handle")}}).wait(), "import NFD"));
    require(nfdRow.at("workspace_path") == "Imported/Caf\xC3\xA9.txt",
            "NFD filename normalized to NFC: " + nfdRow.at("workspace_path").dump());

    const Json nfcStaged = okValue(
        client->call("assets.stage", {{"projectId", project}, {"name", "Caf\xC3\xA9.txt"}, {"contentType", "text/plain"}}).wait(),
        "stage NFC collision").result;
    writeFile(nfcStaged.at("path").get<std::string>(), "nfc-2");
    const Json nfcRow = payloadOf(okValue(client->call("assets.import", {{"handle", nfcStaged.at("handle")}}).wait(), "import NFC collision"));
    require(nfcRow.at("workspace_path") == "Imported/Caf\xC3\xA9-2.txt",
            "NFC collides with prior NFD stem: " + nfcRow.at("workspace_path").dump());

    // 3. Exact-path staging and upsert (updates existing row, cleans stale thumb, FS-14 rollback on DB failure).
    const Json exact1 = okValue(
        client->call("assets.stage", {{"projectId", project}, {"name", "Exact.txt"}, {"contentType", "text/plain"}, {"path", "Custom/exact.txt"}}).wait(),
        "stage exact 1").result;
    writeFile(exact1.at("path").get<std::string>(), "exact-v1");
    const Json exactRow1 = payloadOf(okValue(
        client->call("assets.import", {{"handle", exact1.at("handle")}, {"timelineId", "tl-exact"}}).wait(),
        "import exact 1"));
    const std::string exactId = exactRow1.at("id").get<std::string>();
    require(exactRow1.at("workspace_path") == "Custom/exact.txt", "exact path honored");
    require(readFile(f.folder() / "Custom" / "exact.txt") == "exact-v1", "exact v1 bytes");

    const fs::path exactThumb = f.dir / "assets" / "1" / (exactId + "_thumb.jpg");
    fs::create_directories(exactThumb.parent_path());
    writeFile(exactThumb, "stale-thumb");

    const Json exact2 = okValue(
        client->call("assets.stage", {{"projectId", project}, {"name", "Exact v2.txt"}, {"contentType", "text/plain"}, {"path", "Custom/exact.txt"}}).wait(),
        "stage exact 2").result;
    writeFile(exact2.at("path").get<std::string>(), "exact-v2-updated");
    const Json exactRow2 = payloadOf(okValue(client->call("assets.import", {{"handle", exact2.at("handle")}}).wait(), "import exact upsert"));
    require(exactRow2.at("id") == exactId, "exact-path upsert keeps existing row id");
    require(exactRow2.at("timeline_id") == "tl-exact", "exact-path upsert preserves omitted provenance");
    require(readFile(f.folder() / "Custom" / "exact.txt") == "exact-v2-updated", "exact v2 bytes replaced");
    require(!fs::exists(exactThumb), "exact-path upsert unlinks stale derived thumbnail");
    require(sqlText(f.database, "SELECT count(*) FROM nodetool_assets WHERE project_id = '" + project + "' AND workspace_path = 'Custom/exact.txt'") == "1",
            "no duplicate row on exact-path upsert");

    // FS-14 rollback on exact-path upsert DB failure.
    sql(f.database, "CREATE TRIGGER test_exact_fail BEFORE UPDATE ON nodetool_assets BEGIN SELECT RAISE(ABORT, 'exact-boom'); END");
    const Json exactFailStage = okValue(
        client->call("assets.stage", {{"projectId", project}, {"name", "Exact v3.txt"}, {"contentType", "text/plain"}, {"path", "Custom/exact.txt"}}).wait(),
        "stage exact fail").result;
    writeFile(exactFailStage.at("path").get<std::string>(), "exact-v3-broken");
    const auto exactFailRes = client->call("assets.import", {{"handle", exactFailStage.at("handle")}}).wait();
    require(!exactFailRes && exactFailRes.error().code == Errc::Internal, "exact-path DB failure returns Internal");
    require(readFile(f.folder() / "Custom" / "exact.txt") == "exact-v2-updated", "exact-path upsert restored previous bytes on DB failure");
    sql(f.database, "DROP TRIGGER test_exact_fail");

    // 4. Caller-supplied stable assetId and replay without staging file.
    refused(client->call("assets.stage", {{"projectId", project}, {"name", "bad.txt"}, {"contentType", "text/plain"}, {"assetId", "not-32-hex"}}).wait(),
            Errc::Invalid, "32-character", "invalid assetId refused");
    const std::string stableId = hex32();
    const Json stableStage = okValue(
        client->call("assets.stage", {{"projectId", project}, {"name", "stable.txt"}, {"contentType", "text/plain"}, {"assetId", stableId}}).wait(),
        "stage stableId").result;
    require(stableStage.at("handle") == stableId && stableStage.at("assetId") == stableId, "stage uses caller assetId");
    require(!stableStage.contains("replayed"), "first stage has no replayed flag");
    writeFile(stableStage.at("path").get<std::string>(), "stable-bytes");
    const auto firstStableImport = okValue(client->call("assets.import", {{"handle", stableId}}).wait(), "import stableId");
    require(firstStableImport.result.at("replayed") == false, "first import not replayed");
    require(payloadOf(firstStableImport).at("id") == stableId, "imported row has caller assetId");

    const Json replayStage = okValue(
        client->call("assets.stage", {{"projectId", project}, {"name", "stable.txt"}, {"contentType", "text/plain"}, {"assetId", stableId}}).wait(),
        "replay stage stableId").result;
    require(replayStage.at("handle") == stableId && replayStage.at("assetId") == stableId &&
            replayStage.at("path") == "" && replayStage.at("replayed") == true,
            "second stage with existing assetId returns replayed with empty path");
    require(stagingEmpty(f), "replayed stage wrote no staging file");
    const auto replayImport = okValue(client->call("assets.import", {{"handle", stableId}}).wait(), "replay import stableId");
    require(replayImport.result.at("replayed") == true && payloadOf(replayImport).at("id") == stableId,
            "import after replayed stage returns existing row with replayed: true");

    close(client);
    finish(f);
}

void unifiedReplaceBytes() {
    const Fixture f = makeFixture("gaps-unified-replace");
    const std::string project = f.users.at("1").at("projectId");
    auto client = connect(f.database);

    // 1. Extension change (image/png -> image/jpeg) claims new file, unlinks old file + derived files.
    const Json s1 = okValue(
        client->call("assets.stage", {{"projectId", project}, {"name", "Hero.png"}, {"contentType", "image/png"}, {"directory", "Generated"}}).wait(),
        "stage png").result;
    writeFile(s1.at("path").get<std::string>(), "png-bytes");
    const Json r1 = payloadOf(okValue(client->call("assets.import", {{"handle", s1.at("handle")}}).wait(), "import png"));
    const std::string assetId = r1.at("id").get<std::string>();
    require(r1.at("workspace_path") == "Generated/Hero.png", "initial png path");

    const fs::path userAssetsDir = f.dir / "assets" / "1";
    fs::create_directories(userAssetsDir);
    const fs::path thumb = userAssetsDir / (assetId + "_thumb.jpg");
    const fs::path proxyMp4 = userAssetsDir / (assetId + "_proxy.mp4");
    const fs::path proxyWebm = userAssetsDir / (assetId + "_proxy.webm");
    const fs::path proxyJson = userAssetsDir / (assetId + "_proxy.json");
    for (const auto& p : {thumb, proxyMp4, proxyWebm, proxyJson}) writeFile(p, "stale-derived");

    const Json s2 = okValue(
        client->call("assets.stage", {{"name", "Hero.jpg"}, {"contentType", "image/jpeg"}, {"replaceAssetId", assetId}}).wait(),
        "stage jpg replace").result;
    writeFile(s2.at("path").get<std::string>(), "jpeg-bytes-v2");
    const Json r2 = payloadOf(okValue(
        client->call("assets.replaceBytes", {{"id", assetId}, {"handle", s2.at("handle")}, {"contentType", "image/jpeg"}}).wait(),
        "replaceBytes extension change"));
    require(r2.at("content_type") == "image/jpeg", "content_type updated to image/jpeg");
    require(r2.at("workspace_path") == "Generated/Hero.jpg", "workspace_path moved to same dir with .jpg");
    require(readFile(f.folder() / "Generated" / "Hero.jpg") == "jpeg-bytes-v2", "new .jpg file written");
    require(!fs::exists(f.folder() / "Generated" / "Hero.png"), "old .png file unlinked after commit");
    for (const auto& p : {thumb, proxyMp4, proxyWebm, proxyJson}) {
        require(!fs::exists(p), "stale derived file removed on replaceBytes: " + p.string());
    }

    // 2. Nested foreign project folder redirect to Imported/ without touching foreign file.
    fs::create_directories(f.folder() / "ChildProj" / ".nodetool");
    writeFile(f.folder() / "ChildProj" / "shot.png", "foreign-original");
    const std::string foreignAssetId = hex32();
    sql(f.database,
        "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, size, favorite, created_at, updated_at) "
        "VALUES ('" + foreignAssetId + "', '1', '" + project + "', '1', 'Shot.png', 'image/png', 'ChildProj/shot.png', 16, 0, "
        "'2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
    const Json s3 = okValue(
        client->call("assets.stage", {{"name", "Shot.png"}, {"contentType", "image/png"}, {"replaceAssetId", foreignAssetId}}).wait(),
        "stage foreign replace").result;
    writeFile(s3.at("path").get<std::string>(), "owned-replacement");
    const Json r3 = payloadOf(okValue(
        client->call("assets.replaceBytes", {{"id", foreignAssetId}, {"handle", s3.at("handle")}}).wait(),
        "replaceBytes nested foreign"));
    require(r3.at("workspace_path") == "Imported/Shot.png", "nested foreign path redirected to Imported/");
    require(readFile(f.folder() / "Imported" / "Shot.png") == "owned-replacement", "new file in Imported/");
    require(readFile(f.folder() / "ChildProj" / "shot.png") == "foreign-original", "foreign project file untouched");

    // 3. Crash recovery for extension-change replaceBytes (CPP-11):
    //    - Committed move with exact user/project/updated_at finishes unlinking oldTarget.
    //    - Uncommitted move unlinks new target while preserving old file.
    //    - Unrelated metadata update (row still points at oldTarget with newer updated_at) NEVER deletes oldTarget.
    const std::string committedUpdatedAt = r2.at("updated_at").get<std::string>();
    close(client);
    stopDaemon(f.database);
    const fs::path stagingDir = f.folder() / ".nodetool" / "staging";
    fs::create_directories(stagingDir);
    writeFile(f.folder() / "Generated" / "Hero-orphan.png", "old-png-bytes");
    const std::string hCommitted = hex32();
    writeFile(stagingDir / (hCommitted + ".json"),
              Json{{"handle", hCommitted},
                   {"userId", "1"},
                   {"projectId", project},
                   {"assetId", assetId},
                   {"target", "Generated/Hero.jpg"},
                   {"oldTarget", "Generated/Hero-orphan.png"},
                   {"oldSha256", wire::sha256Hex("old-png-bytes")},
                   {"state", "replaced"},
                   {"existedBefore", false},
                   {"nextUpdatedAt", committedUpdatedAt},
                   {"newSha256", wire::sha256Hex("jpeg-bytes-v2")}}.dump());
    writeFile(f.folder() / "Generated" / "Hero-uncommitted.webp", "uncommitted-webp");
    const std::string hUncommitted = hex32();
    writeFile(stagingDir / (hUncommitted + ".json"),
              Json{{"handle", hUncommitted},
                   {"userId", "1"},
                   {"projectId", project},
                   {"assetId", assetId},
                   {"target", "Generated/Hero-uncommitted.webp"},
                   {"oldTarget", "Generated/Hero.jpg"},
                   {"state", "replaced"},
                   {"existedBefore", false},
                   {"nextUpdatedAt", "2099-01-01T00:00:00.000Z"},
                   {"newSha256", wire::sha256Hex("uncommitted-webp")}}.dump());
    // CPP-11: journal claiming an earlier nextUpdatedAt whose target does NOT match current workspace_path
    // (simulating an unrelated metadata update bumping updated_at after a crash before publish).
    const std::string hUnrelatedBump = hex32();
    writeFile(stagingDir / (hUnrelatedBump + ".json"),
              Json{{"handle", hUnrelatedBump},
                   {"userId", "1"},
                   {"projectId", project},
                   {"assetId", assetId},
                   {"target", "Generated/NeverPublished.webp"},
                   {"oldTarget", "Generated/Hero.jpg"},
                   {"oldSha256", wire::sha256Hex("jpeg-bytes-v2")},
                   {"state", "replacing"},
                   {"existedBefore", false},
                   {"nextUpdatedAt", "2000-01-01T00:00:00.000Z"}}.dump());
    {
        auto store = okValue(server::GapStore::open({f.database, "test-replace-move-rec"}), "GapStore::open recovery");
        store.reset();
    }
    require(!fs::exists(f.folder() / "Generated" / "Hero-orphan.png"), "committed move recovery unlinked orphan oldTarget");
    require(!fs::exists(f.folder() / "Generated" / "Hero-uncommitted.webp"), "uncommitted move recovery removed new target");
    require(readFile(f.folder() / "Generated" / "Hero.jpg") == "jpeg-bytes-v2",
            "CPP-11: committed file preserved despite unrelated metadata-bump journal");
    require(stagingEmpty(f), "staging cleaned after recovery");
    finish(f);
}

void unifiedUpdateMetadataAndRelink() {
    const Fixture f = makeFixture("gaps-unified-update-relink");
    const std::string project = f.users.at("1").at("projectId");
    auto client = connect(f.database);

    // 1. Project-file asset: timelineId, sketchDocumentId, same-ext contentType, diff-ext refusal, tags without expectedMetadata, size ignored.
    const Json s1 = okValue(
        client->call("assets.stage", {{"projectId", project}, {"name", "song.mp3"}, {"contentType", "audio/mp3"}}).wait(),
        "stage mp3").result;
    writeFile(s1.at("path").get<std::string>(), "mp3-bytes");
    const Json importedRow = payloadOf(okValue(
        client->call("assets.import", {{"handle", s1.at("handle")}, {"metadata", {{"custom", 42}}}}).wait(),
        "import mp3"));
    const std::string id = importedRow.at("id").get<std::string>();

    const Json updated1 = payloadOf(okValue(
        client->call("assets.updateMetadata",
                     {{"id", id},
                      {"timelineId", "tl-9"},
                      {"sketchDocumentId", "sk-9"},
                      {"contentType", "audio/mpeg"},
                      {"size", 999999},
                      {"tags", {"  Hero ", "hero", "", "Sci-Fi"}}})
            .wait(),
        "updateMetadata new fields"));
    require(updated1.at("timeline_id") == "tl-9", "timelineId updated");
    require(updated1.at("sketch_document_id") == "sk-9", "sketchDocumentId updated");
    require(updated1.at("content_type") == "audio/mpeg", "same-extension contentType allowed");
    require(updated1.at("size") == 9, "size ignored on project-file asset");
    require(updated1.at("metadata").at("custom") == 42, "tags update preserves existing metadata keys");
    require(updated1.at("metadata").at("tags") == Json::array({"hero", "sci-fi"}), "tags normalized without requiring expectedMetadata");

    // Clear timelineId & sketchDocumentId to null; refuse extension change without bytes.
    const Json cleared = payloadOf(okValue(
        client->call("assets.updateMetadata", {{"id", id}, {"timelineId", nullptr}, {"sketchDocumentId", nullptr}}).wait(),
        "clear timelineId/sketchDocumentId"));
    require(cleared.at("timeline_id").is_null() && cleared.at("sketch_document_id").is_null(), "timelineId/sketchDocumentId cleared to null");
    refused(client->call("assets.updateMetadata", {{"id", id}, {"contentType", "audio/wav"}}).wait(),
            Errc::Invalid, "re-uploading", "extension change without bytes refused");
    // Raw metadata replacement still requires expectedMetadata.
    refused(client->call("assets.updateMetadata", {{"id", id}, {"metadata", {{"a", 1}}}}).wait(),
            Errc::Invalid, "expectedMetadata", "raw metadata still requires expectedMetadata");

    // 2. Non-file, non-external metadata-only row honors `size` (int and null).
    const std::string pendingId = hex32();
    sql(f.database,
        "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, size, favorite, created_at, updated_at) "
        "VALUES ('" + pendingId + "', '1', '" + project + "', '1', 'pending.bin', 'application/octet-stream', NULL, 0, "
        "'2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
    const Json sized = payloadOf(okValue(
        client->call("assets.updateMetadata", {{"id", pendingId}, {"size", 12345}}).wait(),
        "set size on non-file row"));
    require(sized.at("size") == 12345, "size honored on non-file non-external row");
    const Json unsized = payloadOf(okValue(
        client->call("assets.updateMetadata", {{"id", pendingId}, {"size", nullptr}}).wait(),
        "clear size on non-file row"));
    require(unsized.at("size").is_null(), "size cleared to null");

    // 3. assets.relinkExternal optional duration (number + null) on project-file and external assets.
    const fs::path extDir = f.work / "relink-ext";
    fs::create_directories(extDir);
    const fs::path extAudio1 = extDir / "take1.mp3";
    const fs::path extAudio2 = extDir / "take2.mp3";
    writeFile(extAudio1, "audio-v1");
    writeFile(extAudio2, "audio-v2-longer");

    const Json relinkProj = payloadOf(okValue(
        client->call("assets.relinkExternal", {{"id", id}, {"path", extAudio1.string()}, {"duration", 14.5}}).wait(),
        "relink project asset with duration"));
    require(relinkProj.at("duration") == 14.5, "relinkExternal persists duration on project asset");
    const Json relinkProjNull = payloadOf(okValue(
        client->call("assets.relinkExternal", {{"id", id}, {"path", extAudio2.string()}, {"duration", nullptr}}).wait(),
        "relink project asset clear duration"));
    require(relinkProjNull.at("duration").is_null(), "relinkExternal clears duration with null");
    refused(client->call("assets.relinkExternal", {{"id", id}, {"path", extAudio1.string()}, {"duration", -1.0}}).wait(),
            Errc::Invalid, "duration", "negative duration refused");

    const Json extCreated = payloadOf(okValue(
        client->call("assets.createExternal", {{"path", extAudio1.string()}, {"projectId", project}, {"duration", 3.25}}).wait(),
        "createExternal for relink"));
    const std::string extId = extCreated.at("id").get<std::string>();
    const Json relinkExt = payloadOf(okValue(
        client->call("assets.relinkExternal", {{"id", extId}, {"path", extAudio2.string()}, {"duration", 27.75}}).wait(),
        "relink external asset with duration"));
    require(relinkExt.at("duration") == 27.75, "relinkExternal persists duration on external asset");

    close(client);
    finish(f);
}

void unifiedExternalLocalPathCollect() {
    const Fixture f = makeFixture("gaps-unified-external-collect");
    const std::string project = f.users.at("1").at("projectId");
    auto client = connect(f.database);
    Watch watch;
    watch.attach(*client, "asset", "");

    const fs::path extDir = f.work / "linked-media";
    fs::create_directories(extDir);
    const fs::path fileA = extDir / "clipA.mp4";
    const fs::path fileB = extDir / "clipB.mp4";
    const fs::path fileC = extDir / "clipC.mp4";
    writeFile(fileA, "video-bytes-A-123456");
    writeFile(fileB, "video-bytes-B-abcdef");
    writeFile(fileC, "video-bytes-C-offline");

    // 1. assets.createExternal creates row, emits created event, deduplicates unchanged file.
    const auto c1 = okValue(
        client->call("assets.createExternal",
                     {{"path", fileA.string()}, {"projectId", project}, {"duration", 9.5}, {"workflowId", "wf-1"}})
            .wait(),
        "createExternal A");
    require(c1.result.at("reused") == false, "first createExternal not reused");
    const Json rowA = payloadOf(c1);
    const std::string idA = rowA.at("id").get<std::string>();
    require(rowA.at("external_path") == fs::canonical(fileA).string(), "external_path canonical");
    require(rowA.at("duration") == 9.5 && rowA.at("workflow_id") == "wf-1", "duration & workflow_id stored");
    require(waitChange(watch, wire::Change::Created, 1), "createExternal emitted created event");

    const auto c1Dup = okValue(
        client->call("assets.createExternal", {{"path", fileA.string()}, {"projectId", project}}).wait(),
        "createExternal A dedup");
    require(c1Dup.result.at("reused") == true && payloadOf(c1Dup).at("id") == idA, "unchanged file deduplicated");

    // 2. assets.localPath with includeExternal: true vs default false vs modified file.
    refused(client->call("assets.localPath", {{"id", idA}}).wait(), Errc::NotFound, "cannot be reached",
            "localPath refuses external without includeExternal");
    const Json lpOk = okValue(client->call("assets.localPath", {{"id", idA}, {"includeExternal", true}}).wait(),
                              "localPath includeExternal").result;
    require(lpOk.at("path") == fs::canonical(fileA).string(), "localPath includeExternal returns verified path");

    // Link B and C too.
    const std::string idB = payloadOf(okValue(
        client->call("assets.createExternal", {{"path", fileB.string()}, {"projectId", project}}).wait(),
        "createExternal B")).at("id").get<std::string>();
    const std::string idC = payloadOf(okValue(
        client->call("assets.createExternal", {{"path", fileC.string()}, {"projectId", project}}).wait(),
        "createExternal C")).at("id").get<std::string>();

    // Modify C after linking -> offline -> localPath refuses, createExternal makes new row, collectLinked skips.
    writeFile(fileC, "video-bytes-C-CHANGED-LONGER");
    refused(client->call("assets.localPath", {{"id", idC}, {"includeExternal", true}}).wait(), Errc::NotFound, "cannot be reached",
            "localPath includeExternal refuses modified external file");

    // Pre-populate a valid collect_path reservation for A to verify crash-reservation reuse.
    fs::create_directories(f.folder() / "Imported");
    writeFile(f.folder() / "Imported" / "pre-reserved-A.mp4", "video-bytes-A-123456");
    sql(f.database,
        "UPDATE nodetool_assets SET metadata = json_set(metadata, '$.collect_path', 'Imported/pre-reserved-A.mp4') WHERE id = '" + idA + "'");

    // 3. Collect single asset (A) reusing collect_path reservation (CPP-25: counts in result, arrays in payload).
    const Reply singleCollectReply = okValue(
        client->call("assets.collectLinked", {{"projectId", project}, {"assetId", idA}}).wait(),
        "collectLinked single A");
    require(singleCollectReply.result.at("copiedCount").get<int>() == 1 &&
            singleCollectReply.result.at("skippedCount").get<int>() == 0 &&
            singleCollectReply.result.at("failedCount").get<int>() == 0 &&
            singleCollectReply.result.at("interrupted") == false,
            "single collectLinked scalar header counts: " + singleCollectReply.result.dump());
    const Json singleCollect = payloadOf(singleCollectReply);
    require(singleCollect.at("copied").size() == 1 &&
            singleCollect.at("copied")[0].at("id") == idA &&
            singleCollect.at("copied")[0].at("workspace_path") == "Imported/pre-reserved-A.mp4",
            "single collectLinked reused matching collect_path reservation: " + singleCollect.dump());
    const Json afterA = assetRow(*client, idA);
    require(afterA.at("workspace_path") == "Imported/pre-reserved-A.mp4" && afterA.at("external_path").is_null(),
            "collected asset switched to workspace_path and cleared external_path");
    require(!afterA.at("metadata").contains("external_size") && !afterA.at("metadata").contains("external_mtime") &&
            !afterA.at("metadata").contains("collect_path") && afterA.at("metadata").contains("workspace_hash"),
            "collected asset cleared link keys and wrote workspace fingerprint");

    // 4. Collect all remaining linked assets in project: B copied into Imported/, C skipped as offline.
    const Reply allCollectReply = okValue(
        client->call("assets.collectLinked", {{"projectId", project}}).wait(),
        "collectLinked all");
    require(allCollectReply.result.at("copiedCount").get<int>() == 1 &&
            allCollectReply.result.at("skippedCount").get<int>() == 1 &&
            allCollectReply.result.at("failedCount").get<int>() == 0 &&
            allCollectReply.result.at("interrupted") == false,
            "collectLinked scalar header counts: " + allCollectReply.result.dump());
    const Json allCollect = payloadOf(allCollectReply);
    require(allCollect.at("copied").size() == 1 && allCollect.at("copied")[0].at("id") == idB,
            "collectLinked copied B: " + allCollect.dump());
    require(allCollect.at("skipped").size() == 1 && allCollect.at("skipped")[0].at("id") == idC,
            "collectLinked skipped offline C: " + allCollect.dump());
    require(allCollect.at("failed").empty(), "no failures");
    require(readFile(f.folder() / wire::pathFromUtf8(allCollect.at("copied")[0].at("workspace_path").get<std::string>())) ==
            "video-bytes-B-abcdef", "collected B bytes match source");
    require(waitChange(watch, wire::Change::Updated, 2), "collectLinked emitted updated events for A and B");

    close(client);
    finish(f);
}

void unifiedCopyAndMoveProjects() {
    const Fixture f = makeFixture("gaps-unified-copy-move");
    const std::string projA = f.users.at("1").at("projectId");
    auto client = connect(f.database);

    // Create destination project B with its own folder.
    const fs::path locB = f.work / "proj-b-root";
    fs::create_directories(locB);
    const Json projBRow = payloadOf(okValue(
        client->call("projects.create", {{"name", "Project B"}, {"location", locB.string()}}).wait(),
        "projects.create B"));
    const std::string projB = projBRow.at("id").get<std::string>();
    const fs::path folderB = wire::pathFromUtf8(sqlText(f.database,
        "SELECT w.path FROM projects p JOIN nodetool_workspaces w ON w.id = p.workspace_id WHERE p.id = '" + projB + "'"));
    Watch watchB;
    watchB.attach(*client, "asset", "");

    // 1. Copy entity asset with recursive reference_asset_id and lora.asset_id from A -> B.
    const Json refStaged = stage(*client, f, "ref.png", "ref-image-bytes");
    const std::string refId = payloadOf(okValue(client->call("assets.import", {{"handle", refStaged.at("handle")}}).wait(), "import ref")).at("id");
    const Json loraStaged = stage(*client, f, "style.bin", "lora-weight-bytes");
    const std::string loraId = payloadOf(okValue(client->call("assets.import", {{"handle", loraStaged.at("handle")}}).wait(), "import lora")).at("id");
    const Json entStaged = stage(*client, f, "hero.png", "hero-avatar-bytes");
    const Json entMeta = {{"nodetool_entity",
                           {{"kind", "character"},
                            {"name", "Hero"},
                            {"reference_asset_id", " " + refId + " "},
                            {"lora", {{"asset_id", loraId}, {"scale", 0.8}}}}}};
    const std::string entId = payloadOf(okValue(
        client->call("assets.import", {{"handle", entStaged.at("handle")}, {"metadata", entMeta}}).wait(),
        "import entity")).at("id");

    const auto copy1 = okValue(
        client->call("assets.copyToProject", {{"assetId", entId}, {"projectId", projB}}).wait(),
        "copyToProject entity A -> B");
    require(copy1.result.at("copied") == true, "first copy reports copied=true");
    const Json copiedEnt = payloadOf(copy1);
    const std::string copiedEntId = copiedEnt.at("id").get<std::string>();
    require(copiedEntId != entId && copiedEnt.at("project_id") == projB, "copied entity lives in project B");
    require(copiedEnt.at("metadata").at("copied_from_asset_id") == entId, "copied_from_asset_id set");
    const std::string copiedRefId = copiedEnt.at("metadata").at("nodetool_entity").at("reference_asset_id").get<std::string>();
    const std::string copiedLoraId = copiedEnt.at("metadata").at("nodetool_entity").at("lora").at("asset_id").get<std::string>();
    require(copiedRefId != refId && copiedLoraId != loraId, "recursive entity references remapped to project B copies");
    require(assetRow(*client, copiedRefId).at("project_id") == projB, "copied ref lives in project B");
    require(assetRow(*client, copiedLoraId).at("project_id") == projB, "copied lora lives in project B");
    // Note: watchB was attached before staging ref/lora/entity in A, so count Created events specifically for project B!
    require(waitFor([&] {
                watchB.receiver->drain();
                std::size_t inB = 0;
                for (const auto& e : *watchB.events) {
                    if (e.change == wire::Change::Created && e.projectId == projB) ++inB;
                }
                return inB >= 3;
            }, milliseconds(15000)),
            "created events emitted for entity + ref + lora in project B: " + watchB.dump());

    // Second copy of unchanged entity deduplicates.
    const auto copy2 = okValue(
        client->call("assets.copyToProject", {{"assetId", entId}, {"projectId", projB}}).wait(),
        "copyToProject dedup");
    require(copy2.result.at("copied") == false && payloadOf(copy2).at("id") == copiedEntId, "unchanged source deduplicates");

    // Copy into same project is a no-op returning original.
    const auto copySame = okValue(
        client->call("assets.copyToProject", {{"assetId", copiedEntId}, {"projectId", projB}}).wait(),
        "copyToProject same project");
    require(copySame.result.at("copied") == false && payloadOf(copySame).at("id") == copiedEntId, "same-project copy returns original");

    // 2. moveToProject preserves subdirectory, handles collision suffix, unlinks source after commit, rolls back on DB failure.
    const Json mvStaged = okValue(
        client->call("assets.stage", {{"projectId", projA}, {"name", "take.txt"}, {"contentType", "text/plain"}, {"directory", "Shots"}}).wait(),
        "stage move asset").result;
    writeFile(mvStaged.at("path").get<std::string>(), "shot-take-1");
    const std::string mvId = payloadOf(okValue(client->call("assets.import", {{"handle", mvStaged.at("handle")}}).wait(), "import move")).at("id");

    // Pre-occupy Shots/take.txt in project B so moveToProject claims Shots/take-2.txt without overwriting.
    fs::create_directories(folderB / "Shots");
    writeFile(folderB / "Shots" / "take.txt", "already-here");

    // Inject DB failure to verify rollback removes destination copy and preserves source.
    sql(f.database, "CREATE TRIGGER test_move_fail BEFORE UPDATE ON nodetool_assets BEGIN SELECT RAISE(ABORT, 'move-boom'); END");
    const auto failedMove = client->call("assets.moveToProject", {{"assetId", mvId}, {"projectId", projB}}).wait();
    require(!failedMove && failedMove.error().code == Errc::Internal, "moveToProject DB failure returns Internal");
    require(fs::exists(f.folder() / "Shots" / "take.txt"), "failed move preserved source file");
    require(!fs::exists(folderB / "Shots" / "take-2.txt"), "failed move cleaned destination copy");
    sql(f.database, "DROP TRIGGER test_move_fail");

    const Json moved = payloadOf(okValue(
        client->call("assets.moveToProject", {{"assetId", mvId}, {"projectId", projB}}).wait(),
        "moveToProject A -> B"));
    require(moved.at("project_id") == projB && moved.at("workspace_path") == "Shots/take-2.txt",
            "moved asset preserved dir and suffixed collision: " + moved.dump());
    require(readFile(folderB / "Shots" / "take-2.txt") == "shot-take-1", "moved bytes in project B");
    require(readFile(folderB / "Shots" / "take.txt") == "already-here", "existing file in project B untouched");
    require(!fs::exists(f.folder() / "Shots" / "take.txt"), "source file unlinked after commit");
    require(waitChange(watchB, wire::Change::Updated, 1), "moveToProject emitted updated event");

    close(client);
    finish(f);
}

void unifiedDirectoryPaginationAndFolderLock() {
    const Fixture f = makeFixture("gaps-unified-dirs-lock");
    const std::string project = f.users.at("1").at("projectId");
    // Start with a clean asset set in this project so exact page counts are deterministic.
    sql(f.database, "DELETE FROM nodetool_assets WHERE user_id = '1' AND project_id = '" + project + "'");
    auto client = connect(f.database);

    // 1. Insert system entities (both top-level and nodetool_entity.system) and verify they are filtered from directory listing.
    const std::string sysTop = hex32();
    const std::string sysMarker = hex32();
    sql(f.database,
        "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, metadata, favorite, created_at, updated_at) "
        "VALUES ('" + sysTop + "', '1', '" + project + "', '1', 'SysTop.png', 'image/png', '{\"system\":true}', 0, "
        "'2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
    sql(f.database,
        "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, metadata, favorite, created_at, updated_at) "
        "VALUES ('" + sysMarker + "', '1', '" + project + "', '1', 'SysNoir.png', 'image/png', "
        "'{\"nodetool_entity\":{\"kind\":\"style\",\"system\":true}}', 0, '2026-01-01T00:00:01.000Z', '2026-01-01T00:00:01.000Z')");

    // Create 3 root files, plus nested Alpha/a.txt and Alpha/Beta/b.txt with distinct timestamps.
    const auto insertTimedFile = [&](const std::string& name, const std::string& wsPath, const std::string& createdAt) {
        const std::string id = hex32();
        const fs::path full = f.folder() / wire::pathFromUtf8(wsPath);
        fs::create_directories(full.parent_path());
        writeFile(full, name);
        sql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, size, favorite, created_at, updated_at) "
            "VALUES ('" + id + "', '1', '" + project + "', '1', '" + name + "', 'text/plain', '" + wsPath + "', " +
            std::to_string(name.size()) + ", 0, '" + createdAt + "', '" + createdAt + "')");
        return id;
    };
    const std::string r1 = insertTimedFile("r1.txt", "r1.txt", "2026-01-02T00:00:01.000Z");
    const std::string r2 = insertTimedFile("r2.txt", "r2.txt", "2026-01-02T00:00:02.000Z");
    const std::string r3 = insertTimedFile("r3.txt", "r3.txt", "2026-01-02T00:00:03.000Z");
    const std::string a1 = insertTimedFile("a1.txt", "Alpha/a1.txt", "2026-01-02T00:00:04.000Z");
    const std::string b1 = insertTimedFile("b1.txt", "Alpha/Beta/b1.txt", "2026-01-02T00:00:05.000Z");

    // 2. Non-recursive cursor pagination on project root (page_size=2).
    const auto p1Reply = okValue(
        client->call("rows.list", {{"kind", "asset"}, {"query", {{"project_id", project}, {"page_size", 2}}}}).wait(),
        "dir list page 1");
    const Json p1 = payloadOf(p1Reply);
    require(p1.at("next").is_string() && !p1.at("next").get<std::string>().empty(), "page 1 returns non-null next cursor");
    require(p1Reply.result.at("hasMore") == true && p1Reply.result.at("nextCursor") == p1.at("next"), "envelope cursor matches body next");
    std::vector<std::string> p1Folders;
    std::vector<std::string> p1Files;
    for (const auto& item : p1.at("assets")) {
        const std::string iid = item.at("id").get<std::string>();
        require(iid != sysTop && iid != sysMarker, "system entity excluded from directory listing");
        if (item.at("content_type") == "folder") p1Folders.push_back(item.at("name").get<std::string>());
        else p1Files.push_back(iid);
    }
    require(std::find(p1Folders.begin(), p1Folders.end(), "Alpha") != p1Folders.end(), "page 1 includes Alpha folder");
    require(p1Files == std::vector<std::string>({r3, r2}), "page 1 returns 2 newest root files");

    const Json p2 = payloadOf(okValue(
        client->call("rows.list", {{"kind", "asset"}, {"query", {{"project_id", project}, {"page_size", 2}, {"cursor", p1.at("next")}}}}).wait(),
        "dir list page 2"));
    require(p2.at("next").is_null(), "page 2 is last page (next=null)");
    require(p2.at("assets").size() == 1 && p2.at("assets")[0].at("id") == r1, "page 2 omits folders and returns remaining root file");

    // Invalid cursor refused.
    refused(client->call("rows.list", {{"kind", "asset"}, {"query", {{"project_id", project}, {"cursor", "!!!bad!!!"}}}}).wait(),
            Errc::Invalid, "Invalid cursor", "invalid directory cursor refused");

    // 3. Recursive listing across all depths with cursor pagination.
    const Json rec1 = payloadOf(okValue(
        client->call("rows.list", {{"kind", "asset"}, {"query", {{"project_id", project}, {"recursive", true}, {"page_size", 2}}}}).wait(),
        "recursive page 1"));
    require(rec1.at("next").is_string(), "recursive page 1 has next cursor");
    std::set<std::string> recDirs;
    std::vector<std::string> recFiles;
    for (const auto& item : rec1.at("assets")) {
        if (item.at("content_type") == "folder") recDirs.insert(item.at("id").get<std::string>());
        else recFiles.push_back(item.at("id").get<std::string>());
    }
    require(recDirs.contains("dir:" + project + ":Alpha") && recDirs.contains("dir:" + project + ":Alpha%2FBeta"),
            "recursive page 1 returns nested subdirectories");
    require(recFiles == std::vector<std::string>({b1, a1}), "recursive page 1 returns 2 newest descendant files");

    const Json rec2 = payloadOf(okValue(
        client->call("rows.list", {{"kind", "asset"}, {"query", {{"project_id", project}, {"recursive", true}, {"page_size", 2}, {"cursor", rec1.at("next")}}}}).wait(),
        "recursive page 2"));
    require(rec2.at("next").is_string(), "recursive page 2 has next cursor");
    for (const auto& item : rec2.at("assets")) {
        require(item.at("content_type") != "folder", "recursive page 2 omits folders");
        recFiles.push_back(item.at("id").get<std::string>());
    }
    const Json rec3 = payloadOf(okValue(
        client->call("rows.list", {{"kind", "asset"}, {"query", {{"project_id", project}, {"recursive", true}, {"page_size", 2}, {"cursor", rec2.at("next")}}}}).wait(),
        "recursive page 3"));
    require(rec3.at("next").is_null(), "recursive page 3 ends pagination");
    for (const auto& item : rec3.at("assets")) recFiles.push_back(item.at("id").get<std::string>());
    require(recFiles == std::vector<std::string>({b1, a1, r3, r2, r1}), "recursive pages cover all 5 files newest-first");

    // 4. Deterministic real-contention FolderLock serialization in GapStore (Q5 / CPP-33).
    const Json lockStaged = stage(*client, f, "locked-contention.txt", "serialized-bytes-2");
    const std::string lockHandle = lockStaged.at("handle").get<std::string>();
    {
        auto observer = connect(f.database);
        std::optional<Op<Reply>> inFlightImport;
        {
            server::savefiles::FolderLock externalHolder(
                f.database, "1", project, std::chrono::steady_clock::now() + std::chrono::seconds(10));
            require(externalHolder.held(), "CPP-33: external test FolderLock acquired");
            inFlightImport.emplace(client->call("assets.import", {{"handle", lockHandle}}));
            // Deterministically wait until the daemon has accepted AND started running the write job
            // on the gap worker (so it is genuinely blocked inside FolderLock::acquire).
            require(waitFor([&] {
                        const auto st = observer->call("daemon.status").wait();
                        return st.has_value() && st.value().result.value("writeRunning", false);
                    }, milliseconds(5000)),
                    "CPP-33: daemon entered active writeRunning state while FolderLock is held");
            // While held, the import must NOT have published the file or committed the row.
            require(!fs::exists(imported(f, "locked-contention.txt")),
                    "CPP-33: destination file absent while external FolderLock is held");
            require(rowCount(f, lockHandle) == "0",
                    "CPP-33: asset row absent while external FolderLock is held");
            // Keep externalHolder briefly after writeRunning is observed to confirm contention holds.
            std::this_thread::sleep_for(milliseconds(100));
            require(!fs::exists(imported(f, "locked-contention.txt")) && rowCount(f, lockHandle) == "0",
                    "CPP-33: import remained blocked for full contention interval");
        }
        // External FolderLock released: import must now complete and commit cleanly.
        const Json lockRow = payloadOf(okValue(std::move(*inFlightImport).wait(), "CPP-33: import after FolderLock release"));
        require(lockRow.at("workspace_path") == "Imported/locked-contention.txt", "serialized import committed cleanly");
        require(readFile(imported(f, "locked-contention.txt")) == "serialized-bytes-2", "serialized import bytes on disk");
        close(observer);
    }
    close(client);
    finish(f);
}

void unifiedRescanReconcile() {
    const Fixture f = makeFixture("gaps-unified-rescan");
    const std::string project = f.users.at("1").at("projectId");
    // Start with an empty project folder & clean rows so reconcile counts are exact.
    sql(f.database, "DELETE FROM nodetool_assets WHERE user_id = '1' AND project_id = '" + project + "'");
    for (const auto& entry : fs::directory_iterator(f.folder())) {
        if (entry.path().filename() == ".nodetool") continue;
        fs::remove_all(entry.path());
    }

    auto client = connect(f.database);
    const auto getRow = [&](const std::string& id) {
        return payloadOf(okValue(client->call("rows.get", {{"kind", "asset"}, {"id", id}}).wait(), "rows.get " + id));
    };

    // 1. Validate reconcile parameter type.
    refused(client->call("assets.rescan", {{"projectId", project}, {"reconcile", "yes"}}).wait(),
            Errc::Invalid, "boolean", "non-boolean reconcile refused");

    // 2. New-file discovery + hidden/ignored/nested-foreign/symlink/non-media exclusions.
    fs::create_directories(f.folder() / "Media" / "Sub");
    fs::create_directories(f.folder() / ".git");
    fs::create_directories(f.folder() / "node_modules" / "pkg");
    fs::create_directories(f.folder() / "ForeignMarker" / ".nodetool");
    fs::create_directories(f.folder() / "ForeignDeclared");
    writeFile(f.folder() / "Media" / "hero.png", "png-bytes-hero-001");
    writeFile(f.folder() / "Media" / "Sub" / "clip.mp4", "mp4-bytes-clip-002");
    writeFile(f.folder() / "notes.txt", "plain-text-not-auto-indexed");
    writeFile(f.folder() / "flow.workflow.json", "{}");
    writeFile(f.folder() / ".hidden.png", "hidden-file-ignored");
    writeFile(f.folder() / ".git" / "inside-git.png", "git-ignored");
    writeFile(f.folder() / "node_modules" / "pkg" / "logo.png", "node-modules-ignored");
    writeFile(f.folder() / "ForeignMarker" / "nested-marker.png", "nested-marker-ignored");
    writeFile(f.folder() / "ForeignDeclared" / "nested-declared.png", "nested-declared-ignored");

    // Register ForeignDeclared in nodetool_workspaces as another project's folder.
    const std::string foreignWsId = hex32();
    const std::string foreignProjId = hex32();
    sql(f.database,
        "INSERT INTO nodetool_workspaces (id, user_id, name, path, is_default, created_at, updated_at, project_id, origin) "
        "VALUES ('" + foreignWsId + "', '1', 'Foreign', '" + wire::pathUtf8(f.folder() / "ForeignDeclared") +
        "', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '" + foreignProjId + "', 'created')");

    // Create an escaping symlink outside the project folder.
    const fs::path outsideFile = f.database.parent_path() / "outside-secret.png";
    writeFile(outsideFile, "outside-bytes");
#if !defined(_WIN32)
    fs::create_symlink(outsideFile, f.folder() / "escape.png");
#endif

    // 2a. v1 default (`reconcile` omitted / false) must NOT auto-index new files and returns exact v1 keys.
    const Json v1Scan = okValue(client->call("assets.rescan", {{"projectId", project}}).wait(), "v1 rescan").result;
    require(v1Scan.at("total").get<int>() == 0 && v1Scan.at("updated").get<int>() == 0 &&
            !v1Scan.contains("created") && !v1Scan.contains("createdAssetIds"),
            "v1 rescan stays backward compatible: " + v1Scan.dump());

    // 2b. Full reconcile discovers only the 2 owned media files (CPP-25: counts in result, ID arrays in payload).
    const Reply rec1Reply = okValue(client->call("assets.rescan", {{"projectId", project}, {"reconcile", true}}).wait(),
                                    "reconcile discover");
    const Json& rec1 = rec1Reply.result;
    const Json rec1Body = payloadOf(rec1Reply);
    require(!rec1.contains("createdAssetIds") && !rec1.contains("updatedAssetIds") &&
            !rec1.contains("movedAssetIds") && !rec1.contains("offlineAssetIds"),
            "CPP-25: rescan header contains only fixed-size scalar counters: " + rec1.dump());
    require(rec1.at("created").get<int>() == 2 && rec1Body.at("createdAssetIds").size() == 2 &&
            rec1.at("updated").get<int>() == 0 && rec1.at("moved").get<int>() == 0 &&
            rec1.at("offline").get<int>() == 0 && rec1.at("online").get<int>() == 0,
            "reconcile discovered exactly 2 media files: " + rec1.dump() + " " + rec1Body.dump());

    std::string heroId;
    std::string clipId;
    for (const auto& cid : rec1Body.at("createdAssetIds")) {
        const Json row = getRow(cid.get<std::string>());
        const std::string ws = row.at("workspace_path").get<std::string>();
        if (ws == "Media/hero.png") {
            heroId = row.at("id").get<std::string>();
            require(row.at("content_type") == "image/png" && row.at("name") == "hero.png",
                    "hero row metadata: " + row.dump());
        } else if (ws == "Media/Sub/clip.mp4") {
            clipId = row.at("id").get<std::string>();
            require(row.at("content_type") == "video/mp4" && row.at("name") == "clip.mp4",
                    "clip row metadata: " + row.dump());
        } else {
            throw std::runtime_error("unexpected discovered workspace_path: " + ws);
        }
    }
    require(!heroId.empty() && !clipId.empty(), "both hero and clip indexed");

    // 2c. Re-running reconcile when nothing changed is a clean no-op.
    const Reply recNoopReply = okValue(client->call("assets.rescan", {{"projectId", project}, {"reconcile", true}}).wait(),
                                       "reconcile noop");
    const Json& recNoop = recNoopReply.result;
    require(recNoop.at("created").get<int>() == 0 && recNoop.at("updated").get<int>() == 0 &&
            recNoop.at("moved").get<int>() == 0 && recNoop.at("offline").get<int>() == 0 &&
            recNoop.at("online").get<int>() == 0,
            "unchanged reconcile is a no-op: " + recNoop.dump());

    // 2d. Test assets.updateMetadata with duration (used by post-reconcile media hooks).
    const Json withDur = payloadOf(okValue(
        client->call("assets.updateMetadata", {{"id", clipId}, {"duration", 12.75}}).wait(),
        "updateMetadata duration"));
    require(std::abs(withDur.at("duration").get<double>() - 12.75) < 0.001,
            "updateMetadata persisted duration: " + withDur.dump());

    // 3. Changed-file fingerprint update + stale derived thumbnail cleanup.
    const fs::path staleThumb = f.database.parent_path() / "assets" / "1" / (heroId + "_thumb.jpg");
    fs::create_directories(staleThumb.parent_path());
    writeFile(staleThumb, "stale-thumb");
    writeFile(f.folder() / "Media" / "hero.png", "png-bytes-hero-001-MODIFIED-LONGER");
    const Reply recModReply = okValue(client->call("assets.rescan", {{"projectId", project}, {"reconcile", true}}).wait(),
                                      "reconcile modified");
    const Json& recMod = recModReply.result;
    const Json recModBody = payloadOf(recModReply);
    require(recMod.at("updated").get<int>() == 1 && recModBody.at("updatedAssetIds") == Json::array({heroId}) &&
            recMod.at("created").get<int>() == 0 && recMod.at("moved").get<int>() == 0,
            "modified file updated in place: " + recMod.dump());
    require(!fs::exists(staleThumb), "stale derived thumbnail removed when file fingerprint changed");
    const Json heroAfterMod = getRow(heroId);
    require(heroAfterMod.at("size").get<int>() == 34, "updated size recorded: " + heroAfterMod.dump());

    // 4. Hash-matched move/rename keeping asset ID!
    fs::create_directories(f.folder() / "Moved");
    fs::rename(f.folder() / "Media" / "hero.png", f.folder() / "Moved" / "hero-renamed.png");
    const Reply recMoveReply = okValue(client->call("assets.rescan", {{"projectId", project}, {"reconcile", true}}).wait(),
                                       "reconcile move");
    const Json& recMove = recMoveReply.result;
    const Json recMoveBody = payloadOf(recMoveReply);
    require(recMove.at("moved").get<int>() == 1 && recMoveBody.at("movedAssetIds") == Json::array({heroId}) &&
            recMove.at("created").get<int>() == 0 && recMove.at("offline").get<int>() == 0,
            "moved file preserved asset ID: " + recMove.dump());
    const Json heroAfterMove = getRow(heroId);
    require(heroAfterMove.at("workspace_path") == "Moved/hero-renamed.png" &&
            heroAfterMove.at("name") == "hero-renamed.png",
            "moved row updated workspace_path and name: " + heroAfterMove.dump());

    // 5. Full SHA-256 tie-breaker when two >2 MiB candidates share size + partial hash (head 1 MiB + tail 1 MiB).
    constexpr std::size_t kTieSize = std::size_t{2} * 1024 * 1024 + 64;
    std::string bigA(kTieSize, 'x');
    std::string bigB(kTieSize, 'x');
    bigA.at(1024 * 1024 + 16) = 'A';
    bigB.at(1024 * 1024 + 16) = 'B';
    writeFile(f.folder() / "big-orig.png", bigA);
    const Reply recBigReply = okValue(client->call("assets.rescan", {{"projectId", project}, {"reconcile", true}}).wait(),
                                      "reconcile index bigA");
    require(recBigReply.result.at("created").get<int>() == 1, "bigA indexed");
    const std::string bigId = payloadOf(recBigReply).at("createdAssetIds")[0].get<std::string>();
    const auto bigHashes = server::gapnames::hashesOf(f.folder() / "big-orig.png", kTieSize);
    if (!bigHashes.has_value()) throw std::runtime_error("computed full SHA-256 for bigA");
    sql(f.database, "UPDATE nodetool_assets SET content_hash = '" + bigHashes->full + "' WHERE id = '" + bigId + "'");
    fs::rename(f.folder() / "big-orig.png", f.folder() / "big-cand-a.png");
    writeFile(f.folder() / "big-cand-b.png", bigB);
    const Reply recTieReply = okValue(client->call("assets.rescan", {{"projectId", project}, {"reconcile", true}}).wait(),
                                      "reconcile full-hash tie-breaker");
    const Json& recTie = recTieReply.result;
    const Json recTieBody = payloadOf(recTieReply);
    require(recTie.at("moved").get<int>() == 1 && recTieBody.at("movedAssetIds") == Json::array({bigId}) &&
            recTie.at("created").get<int>() == 1,
            "full SHA-256 tie-breaker matched big-cand-a and indexed big-cand-b: " + recTie.dump());
    require(getRow(bigId).at("workspace_path") == "big-cand-a.png", "tie-breaker chose exact full-hash match");

    // 6. Missing file -> workspace_offline: true (never deleted when pruneMissing is false), then return online!
    const fs::path clipPath = f.folder() / "Media" / "Sub" / "clip.mp4";
    const fs::path backupClip = f.database.parent_path() / "clip-backup.mp4";
    fs::rename(clipPath, backupClip);
    const Reply recOffReply = okValue(client->call("assets.rescan", {{"projectId", project}, {"reconcile", true}}).wait(),
                                      "reconcile offline");
    const Json& recOff = recOffReply.result;
    const Json recOffBody = payloadOf(recOffReply);
    require(recOff.at("missing").get<int>() == 1 && recOff.at("offline").get<int>() == 1 &&
            recOffBody.at("offlineAssetIds") == Json::array({clipId}) && recOff.at("pruned").get<int>() == 0,
            "missing file marked workspace_offline: " + recOff.dump());
    const Json clipOffline = getRow(clipId);
    require(clipOffline.at("metadata").at("workspace_offline") == true,
            "row has workspace_offline=true and was not deleted: " + clipOffline.dump());

    // Second reconcile while still offline does not re-emit offline.
    const Reply recOff2Reply = okValue(client->call("assets.rescan", {{"projectId", project}, {"reconcile", true}}).wait(),
                                       "reconcile still offline");
    const Json& recOff2 = recOff2Reply.result;
    const Json recOff2Body = payloadOf(recOff2Reply);
    require(recOff2.at("missing").get<int>() == 1 && recOff2.at("offline").get<int>() == 0 &&
            recOff2Body.at("offlineAssetIds").empty(),
            "already-offline row not re-emitted: " + recOff2.dump());

    // Bring file back with original mtime -> clears workspace_offline, increments online, includes in updatedAssetIds.
    fs::rename(backupClip, clipPath);
    const Reply recOnReply = okValue(client->call("assets.rescan", {{"projectId", project}, {"reconcile", true}}).wait(),
                                     "reconcile back online");
    const Json& recOn = recOnReply.result;
    const Json recOnBody = payloadOf(recOnReply);
    require(recOn.at("online").get<int>() == 1 && recOnBody.at("updatedAssetIds") == Json::array({clipId}) &&
            recOn.at("missing").get<int>() == 0,
            "restored file cleared workspace_offline: " + recOn.dump());
    const Json clipOnline = getRow(clipId);
    require(!clipOnline.at("metadata").contains("workspace_offline"),
            "workspace_offline key cleared from metadata: " + clipOnline.dump());

    // 7. pruneMissing: true with reconcile: true prunes unreferenced missing row.
    fs::remove(clipPath);
    const Json recPrune = okValue(
        client->call("assets.rescan", {{"projectId", project}, {"reconcile", true}, {"pruneMissing", true}}).wait(),
        "reconcile pruneMissing").result;
    require(recPrune.at("missing").get<int>() == 1 && recPrune.at("pruned").get<int>() == 1 &&
            recPrune.at("offline").get<int>() == 0,
            "reconcile with pruneMissing pruned unreferenced missing row: " + recPrune.dump());
    require(rowCount(f, clipId) == "0", "pruned row removed from database");

    close(client);
    finish(f);
}

void astraReviewRegressions() {
    const Fixture f = makeFixture("gaps-astra-regressions");
    const std::string project = f.users.at("1").at("projectId");
    auto client = connect(f.database);
    const auto getRow = [&](const std::string& id) {
        return payloadOf(okValue(client->call("rows.get", {{"kind", "asset"}, {"id", id}}).wait(), "rows.get " + id));
    };

    // CPP-2: symlinked intermediate directory inside project folder must never allow escaping writes
    // (both immediately at assets.stage AND via TOCTOU directory-to-symlink swap before assets.import).
#if !defined(_WIN32)
    const fs::path outsideDir = f.work / "outside-symlink-target";
    fs::create_directories(outsideDir);
    fs::create_symlink(outsideDir, f.folder() / "SymDir");
    const auto symStageImmediate = client->call(
        "assets.stage", {{"projectId", project}, {"name", "bad.txt"}, {"contentType", "text/plain"}, {"path", "SymDir/escape.txt"}}).wait();
    require(!symStageImmediate, "CPP-2: stage immediately refuses symlinked parent directory");
    require(!fs::exists(outsideDir / "escape.txt"), "CPP-2: no file created outside project root on stage");

    fs::create_directories(f.folder() / "SwapDir");
    const Json toctouStage = okValue(
        client->call("assets.stage", {{"projectId", project}, {"name", "bad2.txt"}, {"contentType", "text/plain"}, {"path", "SwapDir/escape2.txt"}}).wait(),
        "CPP-2 stage real dir before TOCTOU swap").result;
    writeFile(toctouStage.at("path").get<std::string>(), "should-never-escape");
    fs::remove_all(f.folder() / "SwapDir");
    fs::create_symlink(outsideDir, f.folder() / "SwapDir");
    const auto symImport = client->call("assets.import", {{"handle", toctouStage.at("handle")}}).wait();
    require(!symImport, "CPP-2: import refuses TOCTOU symlinked directory");
    require(!fs::exists(outsideDir / "escape2.txt"), "CPP-2: no file created outside project root on import");
    (void)client->call("assets.discard", {{"handle", toctouStage.at("handle")}}).wait();
    fs::remove(f.folder() / "SwapDir");

    const auto symFolder = client->call("assets.createFolder", {{"projectId", project}, {"name", "Child"}, {"parentId", "dir:" + project + ":SymDir"}}).wait();
    require(!symFolder, "CPP-2: createFolder under symlinked directory refused");
    require(!fs::exists(outsideDir / "Child"), "CPP-2: no directory created outside project root");
    fs::remove(f.folder() / "SymDir");
#endif

    // CPP-4 + CPP-10: exact-path upsert replay + case-alias ownership resolution.
    const Json ex1 = okValue(
        client->call("assets.stage", {{"projectId", project}, {"name", "Replay.txt"}, {"contentType", "text/plain"}, {"path", "Custom/Replay.txt"}}).wait(),
        "CPP-10 stage initial").result;
    writeFile(ex1.at("path").get<std::string>(), "replay-v1");
    const std::string exactAssetId = payloadOf(okValue(client->call("assets.import", {{"handle", ex1.at("handle")}}).wait(), "CPP-10 import v1")).at("id");

    const Json ex2 = okValue(
        client->call("assets.stage", {{"projectId", project}, {"name", "Replay.txt"}, {"contentType", "text/plain"}, {"path", "Custom/Replay.txt"}}).wait(),
        "CPP-10 stage upsert").result;
    const std::string upsertHandle = ex2.at("handle").get<std::string>();
    writeFile(ex2.at("path").get<std::string>(), "replay-v2");
    const auto upFirst = okValue(client->call("assets.import", {{"handle", upsertHandle}}).wait(), "CPP-10 import v2");
    require(upFirst.result.at("replayed") == false && payloadOf(upFirst).at("id") == exactAssetId, "CPP-10 upsert updated existing id");
    // Replaying the exact-path upsert handle must succeed with replayed: true and return exactAssetId!
    const auto upReplay = okValue(client->call("assets.import", {{"handle", upsertHandle}}).wait(), "CPP-10 replay upsert");
    require(upReplay.result.at("replayed") == true && payloadOf(upReplay).at("id") == exactAssetId,
            "CPP-10: exact-path upsert replay returns committed existing asset with replayed=true");
#if defined(__APPLE__) || defined(_WIN32)
    // CPP-4 / CARBON-ASSET-CPP-6: case-folded exact-path alias resolves to existing owner row
    // on case-insensitive volumes, and creates a distinct asset on Case-Sensitive APFS volumes.
    const Json exCase = okValue(
        client->call("assets.stage", {{"projectId", project}, {"name", "replay.txt"}, {"contentType", "text/plain"}, {"path", "Custom/replay.txt"}}).wait(),
        "CPP-4 stage case alias").result;
    writeFile(exCase.at("path").get<std::string>(), "replay-v3-case");
    const Json caseRow = payloadOf(okValue(client->call("assets.import", {{"handle", exCase.at("handle")}}).wait(), "CPP-4 import case alias"));
#if defined(__APPLE__) && defined(_PC_CASE_SENSITIVE)
    const bool isCaseInsensitiveVol = (::pathconf(f.folder().c_str(), _PC_CASE_SENSITIVE) == 0);
#else
    const bool isCaseInsensitiveVol = true;
#endif
    if (isCaseInsensitiveVol) {
        require(caseRow.at("id") == exactAssetId, "CPP-4: case-folded exact-path updated existing row instead of duplicating");
    } else {
        require(caseRow.at("id") != exactAssetId, "CARBON-ASSET-CPP-6: Case-Sensitive APFS kept distinct case-differing asset row");
    }
#endif

    // CPP-5: staging handle bound to replaceAssetId A cannot be consumed to replace a different asset B.
    const Json otherStaged = stage(*client, f, "other-target.txt", "other-bytes");
    const std::string otherAssetId =
        payloadOf(okValue(client->call("assets.import", {{"handle", otherStaged.at("handle")}}).wait(), "CPP-5 import other"))
            .at("id")
            .get<std::string>();
    const Json boundStage = okValue(
        client->call("assets.stage", {{"name", "bound.txt"}, {"contentType", "text/plain"}, {"replaceAssetId", exactAssetId}}).wait(),
        "CPP-5 stage bound to exactAssetId").result;
    writeFile(boundStage.at("path").get<std::string>(), "bound-bytes");
    refused(client->call("assets.replaceBytes", {{"id", otherAssetId}, {"handle", boundStage.at("handle")}}).wait(),
            Errc::Invalid, "bound to a different asset", "CPP-5: replaceBytes rejects handle bound to different asset");
    (void)client->call("assets.discard", {{"handle", boundStage.at("handle")}}).wait();

    // CPP-8: ambiguous 12-hex prefix must return an error without crashing the daemon.
    const std::string sharedPrefix = "a1b2c3d4e5f6";
    const std::string ambig1 = sharedPrefix + "00000000000000000001";
    const std::string ambig2 = sharedPrefix + "00000000000000000002";
    for (const auto& aid : {ambig1, ambig2}) {
        const Json s = okValue(
            client->call("assets.stage", {{"projectId", project}, {"name", aid + ".txt"}, {"contentType", "text/plain"}, {"assetId", aid}}).wait(),
            "CPP-8 stage").result;
        writeFile(s.at("path").get<std::string>(), "ambig-bytes");
        (void)okValue(client->call("assets.import", {{"handle", aid}}).wait(), "CPP-8 import");
    }
    const auto ambigStage = client->call("assets.stage", {{"name", "x.txt"}, {"contentType", "text/plain"}, {"replaceAssetId", sharedPrefix}}).wait();
    require(!ambigStage, "CPP-8: ambiguous prefix refused on stage");
    // Daemon must still be alive and responsive!
    (void)okValue(client->call("daemon.status").wait(), "CPP-8: daemon stayed alive after ambiguous prefix");

    // CPP-6: copyToProject refuses reading a file inside a nested child project folder.
    const fs::path destLoc = f.work / "cpp6-dest";
    fs::create_directories(destLoc);
    const std::string destProj = payloadOf(okValue(
        client->call("projects.create", {{"name", "CPP6 Dest"}, {"location", destLoc.string()}}).wait(),
        "CPP-6 create dest project")).at("id").get<std::string>();
    fs::create_directories(f.folder() / "NestedChild" / ".nodetool");
    writeFile(f.folder() / "NestedChild" / "secret.png", "nested-secret");
    const std::string nestedAssetId = hex32();
    sql(f.database,
        "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, size, favorite, created_at, updated_at) "
        "VALUES ('" + nestedAssetId + "', '1', '" + project + "', '1', 'secret.png', 'image/png', 'NestedChild/secret.png', 13, 0, "
        "'2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
    refused(client->call("assets.copyToProject", {{"assetId", nestedAssetId}, {"projectId", destProj}}).wait(),
            Errc::Invalid, "folder of another project", "CPP-6: copyToProject refused nested-project file");

    // CPP-26: legacy replaceBytes on .jpeg without contentType preserves .jpeg filename in place.
    const Json jpegStage = okValue(
        client->call("assets.stage", {{"projectId", project}, {"name", "photo.jpeg"}, {"contentType", "image/jpeg"}, {"path", "Photos/photo.jpeg"}}).wait(),
        "CPP-26 stage jpeg").result;
    writeFile(jpegStage.at("path").get<std::string>(), "jpeg-v1");
    const std::string jpegId = payloadOf(okValue(client->call("assets.import", {{"handle", jpegStage.at("handle")}}).wait(), "CPP-26 import jpeg")).at("id");
    const Json jpegRepStage = okValue(
        client->call("assets.stage", {{"name", "photo.jpeg"}, {"contentType", "image/jpeg"}, {"replaceAssetId", jpegId}}).wait(),
        "CPP-26 stage replace").result;
    writeFile(jpegRepStage.at("path").get<std::string>(), "jpeg-v2-in-place");
    const Json jpegReplaced = payloadOf(okValue(
        client->call("assets.replaceBytes", {{"id", jpegId}, {"handle", jpegRepStage.at("handle")}}).wait(),
        "CPP-26 replace without contentType"));
    require(jpegReplaced.at("workspace_path") == "Photos/photo.jpeg",
            "CPP-26: omitted contentType preserved .jpeg path: " + jpegReplaced.dump());
    require(readFile(f.folder() / "Photos" / "photo.jpeg") == "jpeg-v2-in-place", "CPP-26 bytes updated in place");

    // TS-19: atomic combined metadata + bytes in assets.replaceBytes (including CAS rollback on conflict).
    const Json comboStage1 = okValue(
        client->call("assets.stage", {{"name", "photo.jpeg"}, {"contentType", "image/jpeg"}, {"replaceAssetId", jpegId}}).wait(),
        "TS-19 stage conflict").result;
    writeFile(comboStage1.at("path").get<std::string>(), "jpeg-v3-aborted");
    const auto comboConflict = client->call("assets.replaceBytes",
                                            {{"id", jpegId},
                                             {"handle", comboStage1.at("handle")},
                                             {"favorite", true},
                                             {"expectedMetadata", {{"wrong", 1}}},
                                             {"metadata", {{"right", 2}}}})
                                   .wait();
    require(!comboConflict && comboConflict.error().code == Errc::Conflict,
            "TS-19: mismatched expectedMetadata aborts combined replaceBytes");
    require(getRow(jpegId).at("favorite") == false && readFile(f.folder() / "Photos" / "photo.jpeg") == "jpeg-v2-in-place",
            "TS-19: neither favorite nor bytes changed after CAS conflict");
    (void)client->call("assets.discard", {{"handle", comboStage1.at("handle")}}).wait();

    const Json jpegCur = getRow(jpegId);
    const Json comboStage2 = okValue(
        client->call("assets.stage", {{"name", "RenamedPhoto.jpeg"}, {"contentType", "image/jpeg"}, {"replaceAssetId", jpegId}}).wait(),
        "TS-19 stage commit").result;
    writeFile(comboStage2.at("path").get<std::string>(), "jpeg-v3-atomic");
    const Json comboCommitted = payloadOf(okValue(
        client->call("assets.replaceBytes",
                     {{"id", jpegId},
                      {"handle", comboStage2.at("handle")},
                      {"name", "RenamedPhoto.jpeg"},
                      {"favorite", true},
                      {"tags", {"\xC3\x89t\xC3\xA9", "\xC3\xA9t\xC3\xA9"}},
                      {"timelineId", "tl-combo"},
                      {"sketchDocumentId", "sk-combo"},
                      {"expectedMetadata", jpegCur.at("metadata")}})
            .wait(),
        "TS-19 atomic combined replaceBytes"));
    require(comboCommitted.at("favorite") == true &&
            comboCommitted.at("timeline_id") == "tl-combo" &&
            comboCommitted.at("sketch_document_id") == "sk-combo" &&
            comboCommitted.at("name") == "RenamedPhoto.jpeg" &&
            comboCommitted.at("workspace_path") == "Photos/RenamedPhoto.jpeg",
            "TS-19: atomic combined replaceBytes updated metadata + renamed file: " + comboCommitted.dump());
    // CPP-31: Unicode tag lowercasing deduplicated "Été" and "été" to ["été"]!
    require(comboCommitted.at("metadata").at("tags") == Json::array({"\xC3\xA9t\xC3\xA9"}),
            "CPP-31: Unicode tag normalization matched TS: " + comboCommitted.at("metadata").dump());
    require(readFile(f.folder() / "Photos" / "RenamedPhoto.jpeg") == "jpeg-v3-atomic", "TS-19 bytes committed");
    require(!fs::exists(f.folder() / "Photos" / "photo.jpeg"), "TS-19 old renamed file removed");

    // CPP-31: Unicode whitespace (NBSP U+00A0) in filename collapses to '-' like TS.
    const Json nbspStage = stage(*client, f, "Hello\xC2\xA0World.txt", "nbsp-bytes");
    const Json nbspRow = payloadOf(okValue(client->call("assets.import", {{"handle", nbspStage.at("handle")}}).wait(), "CPP-31 import nbsp"));
    require(nbspRow.at("workspace_path") == "Imported/Hello-World.txt",
            "CPP-31: NBSP normalized to dash: " + nbspRow.dump());

    // CPP-29: large combining-mark run normalizes quickly without quadratic stall.
    std::string longMarks = "a";
    for (int i = 0; i < 4000; ++i) longMarks += "\xCC\x81"; // class 230
    for (int i = 0; i < 4000; ++i) longMarks += "\xCC\x96"; // class 220
    longMarks += ".txt";
    const auto nfcStart = Clock::now();
    const Json nfcStage = okValue(
        client->call("assets.stage", {{"projectId", project}, {"name", longMarks}, {"contentType", "text/plain"}}).wait(),
        "CPP-29 stage long combining marks").result;
    const auto nfcElapsedMs = std::chrono::duration_cast<milliseconds>(Clock::now() - nfcStart).count();
    require(nfcElapsedMs < 3000, "CPP-29: NFC canonical ordering completed in bounded linear time (" + std::to_string(nfcElapsedMs) + " ms)");
    (void)client->call("assets.discard", {{"handle", nfcStage.at("handle")}}).wait();

    // CPP-27: recursive directory listing with dir: parent and content_type/favorite/folder filters.
    const Json dirFiltered = payloadOf(okValue(
        client->call("rows.list",
                     {{"kind", "asset"},
                      {"query", {{"project_id", project}, {"parent_id", "dir:" + project + ":Photos"}, {"recursive", true}, {"content_type", "image"}, {"favorite", true}}}})
            .wait(),
        "CPP-27 recursive filtered dir listing"));
    require(dirFiltered.at("assets").size() == 1 && dirFiltered.at("assets")[0].at("id") == jpegId,
            "CPP-27: filtered recursive listing under dir: parent preserved directory semantics: " + dirFiltered.dump());

    // CPP-17 & CPP-18: createExternal strips caller-supplied collect_path, and failed collectLinked never deletes pre-existing files.
    const fs::path ext18 = f.work / "cpp18-src.mp4";
    writeFile(ext18, "cpp18-video-bytes");
    fs::create_directories(f.folder() / "Imported");
    writeFile(f.folder() / "Imported" / "keep-precious.mp4", "precious-unrelated-user-file");
    const Json ext18Row = payloadOf(okValue(
        client->call("assets.createExternal",
                     {{"path", ext18.string()},
                      {"projectId", project},
                      {"metadata", {{"collect_path", "Imported/keep-precious.mp4"}, {"external_size", 1e100}}}})
            .wait(),
        "CPP-18/30 createExternal"));
    require(!ext18Row.at("metadata").contains("collect_path"), "CPP-18: createExternal stripped caller collect_path");
    // CPP-30: out-of-range float metadata size does not crash / invoke UB on dedup or rescan.
    sql(f.database,
        "UPDATE nodetool_assets SET metadata = json_set(metadata, '$.external_size', 1e100) WHERE id = '" +
            ext18Row.at("id").get<std::string>() + "'");
    const auto dedupAfterHuge = okValue(
        client->call("assets.createExternal", {{"path", ext18.string()}, {"projectId", project}}).wait(),
        "CPP-30 createExternal against 1e100 metadata");
    require(dedupAfterHuge.result.at("reused") == false, "CPP-30: out-of-range float external_size safely rejected without UB");
    require(readFile(f.folder() / "Imported" / "keep-precious.mp4") == "precious-unrelated-user-file",
            "CPP-18: pre-existing file untouched");

    // CPP-19, CPP-20, CPP-21, CPP-23, CPP-24 on a dedicated clean project folder.
    const fs::path scanLoc = f.work / "cpp-scan-proj";
    fs::create_directories(scanLoc);
    const std::string scanProj = payloadOf(okValue(
        client->call("projects.create", {{"name", "ScanChecks"}, {"location", scanLoc.string()}}).wait(),
        "create scan project")).at("id").get<std::string>();
    const fs::path scanFolder = wire::pathFromUtf8(sqlText(f.database,
        "SELECT w.path FROM projects p JOIN nodetool_workspaces w ON w.id = p.workspace_id WHERE p.id = '" + scanProj + "'"));

    // CPP-19: transfer_placements in-flight path is skipped by rescan reconcile.
    writeFile(scanFolder / "in-flight.png", "transfer-in-flight");
    sql(f.database,
        "INSERT INTO transfer_placements (id, project_id, user_id, transfer_id, path, hash, created_at) "
        "VALUES ('tp1', '" + scanProj + "', '1', 'tr1', 'in-flight.png', 'abc', '2026-01-01T00:00:00.000Z')");
    const Reply rec19 = okValue(client->call("assets.rescan", {{"projectId", scanProj}, {"reconcile", true}}).wait(), "CPP-19 rescan");
    require(rec19.result.at("created").get<int>() == 0, "CPP-19: transfer_placements file not auto-indexed: " + rec19.result.dump());
    sql(f.database, "DELETE FROM transfer_placements WHERE id = 'tp1'");
    fs::remove(scanFolder / "in-flight.png");

    // CPP-20: symlinked workspace_path is NOT pruned as missing when pruneMissing=true.
#if !defined(_WIN32)
    const fs::path outsideImg = f.work / "outside-img.png";
    writeFile(outsideImg, "outside-img");
    fs::create_symlink(outsideImg, scanFolder / "linked.png");
    const std::string symAssetId = hex32();
    sql(f.database,
        "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, size, favorite, created_at, updated_at) "
        "VALUES ('" + symAssetId + "', '1', '" + scanProj + "', '1', 'linked.png', 'image/png', 'linked.png', 11, 0, "
        "'2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
    const Reply rec20 = okValue(client->call("assets.rescan", {{"projectId", scanProj}, {"pruneMissing", true}}).wait(), "CPP-20 rescan");
    require(rec20.result.at("pruned").get<int>() == 0 && rowCount(f, symAssetId) == "1",
            "CPP-20: symlink workspace_path not pruned as missing: " + rec20.result.dump());
    sql(f.database, "DELETE FROM nodetool_assets WHERE id = '" + symAssetId + "'");
    fs::remove(scanFolder / "linked.png");
#endif

    // CPP-23: copy-then-delete preserves asset ID via copy grace deferral.
    writeFile(scanFolder / "orig.png", "copy-grace-unique-payload");
    const Reply rec23a = okValue(client->call("assets.rescan", {{"projectId", scanProj}, {"reconcile", true}}).wait(), "CPP-23 index orig");
    const std::string origId = payloadOf(rec23a).at("createdAssetIds")[0].get<std::string>();
    fs::copy_file(scanFolder / "orig.png", scanFolder / "copied.png");
    const Reply rec23b = okValue(client->call("assets.rescan", {{"projectId", scanProj}, {"reconcile", true}}).wait(), "CPP-23 defer copy");
    require(rec23b.result.at("created").get<int>() == 0, "CPP-23: duplicate copy deferred within grace window");
    fs::remove(scanFolder / "orig.png");
    const Reply rec23c = okValue(client->call("assets.rescan", {{"projectId", scanProj}, {"reconcile", true}}).wait(), "CPP-23 move after delete");
    require(rec23c.result.at("moved").get<int>() == 1 && payloadOf(rec23c).at("movedAssetIds") == Json::array({origId}),
            "CPP-23: copy-then-delete preserved asset ID: " + rec23c.result.dump());
    require(getRow(origId).at("workspace_path") == "copied.png", "CPP-23 workspace_path updated to copied.png");

    // CPP-24: single partial-hash match is REJECTED when recorded full SHA-256 differs.
    constexpr std::size_t kBigSize = std::size_t{2} * 1024 * 1024 + 64;
    std::string big1(kBigSize, 'M');
    std::string big2(kBigSize, 'M');
    big1.at(1024 * 1024 + 8) = '1';
    big2.at(1024 * 1024 + 8) = '2';
    writeFile(scanFolder / "fullhash-orig.png", big1);
    const Reply rec24a = okValue(client->call("assets.rescan", {{"projectId", scanProj}, {"reconcile", true}}).wait(), "CPP-24 index big1");
    const std::string big1Id = payloadOf(rec24a).at("createdAssetIds")[0].get<std::string>();
    const auto big1Hashes = server::gapnames::hashesOf(scanFolder / "fullhash-orig.png", kBigSize);
    if (!big1Hashes.has_value()) throw std::runtime_error("CPP-24 hashed big1");
    sql(f.database, "UPDATE nodetool_assets SET content_hash = '" + big1Hashes->full + "' WHERE id = '" + big1Id + "'");
    fs::remove(scanFolder / "fullhash-orig.png");
    writeFile(scanFolder / "fullhash-different.png", big2);
    const Reply rec24b = okValue(client->call("assets.rescan", {{"projectId", scanProj}, {"reconcile", true}}).wait(), "CPP-24 mismatch");
    require(rec24b.result.at("moved").get<int>() == 0 && rec24b.result.at("offline").get<int>() == 1 &&
            rec24b.result.at("created").get<int>() == 1,
            "CPP-24: single partial-hash candidate with differing full SHA-256 rejected as move: " + rec24b.result.dump());
    require(getRow(big1Id).at("workspace_path") == "fullhash-orig.png", "CPP-24 original asset kept its path (offline)");

    // CPP-21: SQLite error inside rescan transaction rolls back cleanly with no partial commits.
    writeFile(scanFolder / "rollback-trigger.png", "rollback-bytes");
    sql(f.database, "CREATE TRIGGER test_rescan_abort BEFORE INSERT ON nodetool_assets BEGIN SELECT RAISE(ABORT, 'rescan-boom'); END");
    const auto rec21 = client->call("assets.rescan", {{"projectId", scanProj}, {"reconcile", true}}).wait();
    require(!rec21 && rec21.error().code == Errc::Internal, "CPP-21: rescan DB failure returns Internal");
    sql(f.database, "DROP TRIGGER test_rescan_abort");
    require(sqlText(f.database, "SELECT count(*) FROM nodetool_assets WHERE project_id = '" + scanProj + "' AND workspace_path = 'rollback-trigger.png'") == "0",
            "CPP-21: aborted rescan transaction left zero partial rows");

    close(client);
    finish(f);
}

// Targeted regression coverage for Round 2 C++ findings (CARBON-ASSET-CPP-2..11).
void carbonReviewRegressions() {
    // CARBON-ASSET-CPP-2, CPP-10, CPP-11: startup recovery of crashed copy_project / moving_project
    // journals (both with (dev, ino, sha256) and hash-only cross-device fallback), orphan sweep for
    // collect-<32-hex>.part & Windows <leaf>.<32-hex>.tmp, and document_mutations receipt/op pruning.
    {
        const Fixture f = makeFixture("gaps-carbon-recover");
        const std::string project = f.users.at("1").at("projectId");
        const fs::path staging = f.folder() / ".nodetool" / "staging";
        const fs::path importedDir = f.folder() / "Imported";
        fs::create_directories(staging);
        fs::create_directories(importedDir);

        // (CPP-2) Uncommitted copy_project with hash-only fallback entry + stagingPart + divergent file guard.
        const std::string copyPayload = "uncommitted-copy-payload-non-empty";
        writeFile(importedDir / "crashed-copy-hashonly.txt", copyPayload);
        const auto copyHash = server::gapfiles::sha256File(importedDir / "crashed-copy-hashonly.txt");
        if (!copyHash.has_value()) throw std::runtime_error("CARBON-CPP-2 hashed crashed copy");
        writeFile(importedDir / "divergent-keep.txt", "unrelated-user-content");
        const std::string copyPart = hex32() + ".part";
        writeFile(staging / copyPart, "leftover-copy-stage");
        const std::string copyOpId = hex32();
        const Json copyJournal = {
            {"state", "copy_project"},
            {"opId", copyOpId},
            {"hasCommitMarker", true},
            {"userId", "1"},
            {"destProjectId", project},
            {"destFolder", f.folder().string()},
            {"entries",
             Json::array({{{"assetId", hex32()}, {"target", "Imported/crashed-copy-hashonly.txt"}, {"sha256", *copyHash}, {"stagingPart", copyPart}},
                          {{"assetId", hex32()}, {"target", "Imported/divergent-keep.txt"}, {"sha256", std::string(64, '0')}}})},
        };
        writeFile(staging / (copyOpId + ".json"), copyJournal.dump());

        // (CPP-2) Uncommitted moving_project with hash-only cross-device fallback + stagingPart.
        const std::string movePayload = "uncommitted-move-payload-non-empty";
        writeFile(importedDir / "crashed-move-hashonly.txt", movePayload);
        const auto moveHash = server::gapfiles::sha256File(importedDir / "crashed-move-hashonly.txt");
        if (!moveHash.has_value()) throw std::runtime_error("CARBON-CPP-2 hashed crashed move");
        const std::string moveOpId = hex32();
        const std::string movePart = moveOpId + ".part";
        writeFile(staging / movePart, "leftover-move-stage");
        const Json moveJournal = {
            {"state", "moving_project"},
            {"opId", moveOpId},
            {"hasCommitMarker", true},
            {"userId", "1"},
            {"assetId", hex32()},
            {"srcProjectId", project},
            {"srcFolder", f.folder().string()},
            {"oldTarget", "Imported/source.txt"},
            {"oldSha256", *moveHash},
            {"destProjectId", project},
            {"destFolder", f.folder().string()},
            {"target", "Imported/crashed-move-hashonly.txt"},
            {"sha256", *moveHash},
            {"stagingPart", movePart},
        };
        writeFile(staging / (moveOpId + ".json"), moveJournal.dump());

        // (CPP-10) Orphan staging files: collect-<32-hex>.part + Windows non-dot-prefixed .tmp + unrelated user file.
        const std::string collectOrphan = "collect-" + hex32() + ".part";
        const std::string winBakTmp = hex32() + ".bak." + hex32() + ".tmp";
        const std::string winCollectTmp = "collect-" + hex32() + ".part." + hex32() + ".tmp";
        const std::string unrelatedFile = "user-keep.txt";
        writeFile(staging / collectOrphan, "stale-collect");
        writeFile(staging / winBakTmp, "stale-win-bak-tmp");
        writeFile(staging / winCollectTmp, "stale-win-collect-tmp");
        writeFile(staging / unrelatedFile, "do-not-delete");

        // (CPP-11) Seed 270 __asset_import_receipt__ rows + 3 stale __asset_op_commit__ rows.
        for (int i = 0; i < 270; ++i) {
            const std::string mid = hex32();
            const std::string ts = std::string("2026-01-01T00:") + (i / 60 < 10 ? "0" : "") + std::to_string(i / 60) + ":" +
                                   (i % 60 < 10 ? "0" : "") + std::to_string(i % 60) + ".000Z";
            sql(f.database,
                "INSERT INTO document_mutations (id, kind, document_id, mutation_id, result_updated_at, schema_version, "
                "stripped_json, left_file_json, created_at) VALUES ('" + hex32() + "', '__asset_import_receipt__', '1', '" +
                    mid + "', '" + ts + "', 1, '[]', '{\"assetId\":\"" + mid + "\",\"projectId\":\"" + project + "\"}', '" + ts + "')");
        }
        for (int i = 0; i < 3; ++i) {
            const std::string mid = hex32();
            sql(f.database,
                "INSERT INTO document_mutations (id, kind, document_id, mutation_id, result_updated_at, schema_version, "
                "stripped_json, left_file_json, created_at) VALUES ('" + hex32() + "', '__asset_op_commit__', '1', '" +
                    mid + "', '2026-01-01T00:00:00.000Z', 1, '[]', '{}', '2026-01-01T00:00:00.000Z')");
        }

        auto client = connect(f.database);
        (void)okValue(client->call("daemon.status").wait(), "CARBON recover daemon started");

        // Verify CPP-2 recovery cleaned non-empty hash-only orphans + staging parts + journals, kept divergent file.
        require(!fs::exists(importedDir / "crashed-copy-hashonly.txt"), "CARBON-CPP-2: crashed copy_project non-empty orphan removed");
        require(!fs::exists(staging / copyPart), "CARBON-CPP-2: copy_project stagingPart removed");
        require(!fs::exists(staging / (copyOpId + ".json")), "CARBON-CPP-2: copy_project journal removed");
        require(readFile(importedDir / "divergent-keep.txt") == "unrelated-user-content",
                "CARBON-CPP-2: divergent file preserved during copy_project recovery");
        require(!fs::exists(importedDir / "crashed-move-hashonly.txt"), "CARBON-CPP-2: crashed moving_project non-empty orphan removed");
        require(!fs::exists(staging / movePart), "CARBON-CPP-2: moving_project stagingPart removed");
        require(!fs::exists(staging / (moveOpId + ".json")), "CARBON-CPP-2: moving_project journal removed");

        // Verify CPP-10 orphan sweep.
        require(!fs::exists(staging / collectOrphan), "CARBON-CPP-10: collect-<32-hex>.part swept on startup");
        require(!fs::exists(staging / winBakTmp), "CARBON-CPP-10: Windows <32-hex>.bak.<32-hex>.tmp swept on startup");
        require(!fs::exists(staging / winCollectTmp), "CARBON-CPP-10: Windows collect-*.part.<32-hex>.tmp swept on startup");
        require(readFile(staging / unrelatedFile) == "do-not-delete", "CARBON-CPP-10: non-daemon file preserved");

        // Verify CPP-11 pruning on startup AND on subsequent import.
        const std::string receiptsAfterBoot =
            sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__asset_import_receipt__' AND document_id = '1'");
        const std::string commitsAfterBoot =
            sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__asset_op_commit__'");
        require(receiptsAfterBoot == "256", "CARBON-CPP-11: startup pruned import receipts to 256, got " + receiptsAfterBoot);
        require(commitsAfterBoot == "0", "CARBON-CPP-11: startup pruned stale __asset_op_commit__ rows, got " + commitsAfterBoot);

        const Json sNew = stage(*client, f, "prune-check.txt", "prune-bytes");
        (void)okValue(client->call("assets.import", {{"handle", sNew.at("handle")}}).wait(), "CARBON-CPP-11 import");
        const std::string receiptsAfterImport =
            sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__asset_import_receipt__' AND document_id = '1'");
        require(receiptsAfterImport == "256", "CARBON-CPP-11: import kept receipt count bounded at 256, got " + receiptsAfterImport);

        close(client);
        finish(f);
    }

    // CARBON-ASSET-CPP-3, CPP-4, CPP-6, CPP-7, CPP-8, CPP-9: confinement, pathconf, metadata stripping, rescan safety.
    {
        const Fixture f = makeFixture("gaps-carbon-confinement");
        const std::string project = f.users.at("1").at("projectId");
        auto client = connect(f.database);
        const auto getRow = [&](const std::string& id) {
            return payloadOf(okValue(client->call("rows.get", {{"kind", "asset"}, {"id", id}}).wait(), "rows.get " + id));
        };

        // (CPP-6) Case-sensitivity check matches actual volume pathconf + Unicode non-ASCII case folding.
#if defined(__APPLE__) && defined(_PC_CASE_SENSITIVE)
        const bool expectedCi = (::pathconf(f.folder().c_str(), _PC_CASE_SENSITIVE) == 0);
        require(server::gapnames::isSameProjectPathAlias(f.folder(), "Shots/Hero.png", "Shots/hero.png") == expectedCi,
                "CARBON-CPP-6: isSameProjectPathAlias matches pathconf(_PC_CASE_SENSITIVE)");
#endif
        require(server::gapfiles::foldPathCaseInsensitive("Shots/\xC3\x89t\xC3\xA9.png") ==
                    server::gapfiles::foldPathCaseInsensitive("Shots/\xC3\xA9t\xC3\xA9.png"),
                "CARBON-CPP-6: foldPathCaseInsensitive folds non-ASCII Unicode letters");

        // (CPP-7) Metadata-only updateMetadata must strip collect_path/external_size/external_mtime from
        // workspace assets and workspace_move_target from external assets so rescan inFluxPaths is not poisoned.
        const Json wStaged = stage(*client, f, "ws-asset.txt", "ws-bytes");
        const std::string wsId =
            payloadOf(okValue(client->call("assets.import", {{"handle", wStaged.at("handle")}}).wait(), "CPP-7 import ws"))
                .at("id").get<std::string>();
        const Json wsUpdated = payloadOf(okValue(
            client->call("assets.updateMetadata",
                         {{"id", wsId},
                          {"expectedMetadata", getRow(wsId).at("metadata")},
                          {"metadata",
                           {{"user_tag", "ok"},
                            {"collect_path", "Media/poison1.png"},
                            {"external_size", 123},
                            {"external_mtime", 456},
                            {"workspace_move_target", "Media/poison2.png"}}}})
                .wait(),
            "CPP-7 update workspace metadata"));
        const Json& wsMeta = wsUpdated.at("metadata");
        require(wsMeta.at("user_tag") == "ok" && !wsMeta.contains("collect_path") &&
                    !wsMeta.contains("external_size") && !wsMeta.contains("external_mtime") &&
                    !wsMeta.contains("workspace_move_target"),
                "CARBON-CPP-7: workspace updateMetadata stripped reservation/external keys: " + wsMeta.dump());

        const fs::path extFile = f.work / "cpp7-ext.png";
        writeFile(extFile, "ext-bytes");
        const std::string extId = payloadOf(okValue(
            client->call("assets.createExternal", {{"path", extFile.string()}, {"projectId", project}}).wait(),
            "CPP-7 create external")).at("id").get<std::string>();
        const Json extUpdated = payloadOf(okValue(
            client->call("assets.updateMetadata",
                         {{"id", extId},
                          {"expectedMetadata", getRow(extId).at("metadata")},
                          {"metadata",
                           {{"user_note", "ok2"},
                            {"workspace_move_target", "Media/poison3.png"},
                            {"collect_path", "Media/poison4.png"}}}})
                .wait(),
            "CPP-7 update external metadata"));
        const Json& extMeta = extUpdated.at("metadata");
        require(extMeta.at("user_note") == "ok2" && extMeta.contains("external_size") &&
                    !extMeta.contains("workspace_move_target") && !extMeta.contains("collect_path"),
                "CARBON-CPP-7: external updateMetadata stripped workspace_move_target & collect_path: " + extMeta.dump());

        fs::create_directories(f.folder() / "Media");
        writeFile(f.folder() / "Media" / "poison1.png", "poison1-bytes");
        writeFile(f.folder() / "Media" / "poison3.png", "poison3-bytes");
        const Reply rec7 = okValue(client->call("assets.rescan", {{"projectId", project}, {"reconcile", true}}).wait(), "CPP-7 rescan");
        require(rec7.result.at("created").get<int>() >= 2,
                "CARBON-CPP-7: rescan discovered Media/poison1.png & Media/poison3.png unpoisoned: " + rec7.result.dump());

#if !defined(_WIN32)
        // (CPP-3) removeEmptyDirectory & relink must never traverse symlinked parent directories or leaf symlinks.
        const fs::path outsideTree = f.work / "cpp3-outside";
        fs::create_directories(outsideTree / "TargetTree" / "EmptySub");
        writeFile(outsideTree / "secret.png", "outside-secret-png");
        fs::create_directory_symlink(outsideTree, f.folder() / "SymParent");
        (void)okValue(client->call("assets.delete", {{"id", "dir:" + project + ":SymParent%2FTargetTree"}}).wait(),
                      "CPP-3 delete dir through symlink parent");
        require(fs::exists(outsideTree / "TargetTree" / "EmptySub"),
                "CARBON-CPP-3: removeEmptyDirectory did not delete empty directory tree outside project root");

        const Json relinkStaged = okValue(
            client->call("assets.stage", {{"projectId", project}, {"name", "relink-orig.png"}, {"contentType", "image/png"}}).wait(),
            "CPP-3 stage relink asset").result;
        writeFile(relinkStaged.at("path").get<std::string>(), "orig-png-bytes");
        const std::string relinkId =
            payloadOf(okValue(client->call("assets.import", {{"handle", relinkStaged.at("handle")}}).wait(), "CPP-3 import relink asset"))
                .at("id").get<std::string>();
        refused(client->call("assets.relinkExternal", {{"id", relinkId}, {"path", "SymParent/secret.png"}}).wait(),
                Errc::Invalid, "No file at", "CARBON-CPP-3: relink refused symlinked parent directory");
        fs::create_symlink(outsideTree / "secret.png", f.folder() / "leaf-sym.png");
        refused(client->call("assets.relinkExternal", {{"id", relinkId}, {"path", "leaf-sym.png"}}).wait(),
                Errc::Invalid, "No file at", "CARBON-CPP-3: relink refused leaf symlink");
        fs::remove(f.folder() / "leaf-sym.png");
        fs::remove(f.folder() / "SymParent");

        // (CPP-4) dropHandleFiles (discard & connectionClosed) and fillFrom must not follow symlinked staging dir or leaf.
        const fs::path outsideStaging = f.work / "cpp4-outside-staging";
        fs::create_directories(outsideStaging);
        const Json sDiscard = okValue(
            client->call("assets.stage", {{"projectId", project}, {"name", "d1.txt"}, {"contentType", "text/plain"}}).wait(),
            "CPP-4 stage discard").result;
        const std::string hDiscard = sDiscard.at("handle").get<std::string>();
        writeFile(outsideStaging / (hDiscard + ".part"), "keep-outside-part");
        writeFile(outsideStaging / (hDiscard + ".json"), "keep-outside-json");
        const fs::path realStaging = f.folder() / ".nodetool" / "staging";
        const fs::path savedStaging = f.work / "cpp4-saved-staging";
        fs::rename(realStaging, savedStaging);
        fs::create_directory_symlink(outsideStaging, realStaging);
        (void)okValue(client->call("assets.discard", {{"handle", hDiscard}}).wait(), "CPP-4 discard with symlinked staging");
        require(fs::exists(outsideStaging / (hDiscard + ".part")) && fs::exists(outsideStaging / (hDiscard + ".json")),
                "CARBON-CPP-4: discard did not follow symlinked .nodetool/staging");
        fs::remove(realStaging);
        fs::rename(savedStaging, realStaging);

        // fill / fillFrom against a leaf symlink target in staging.
        const fs::path hostSrc = f.work / "cpp4-host-src.txt";
        const fs::path outsideFillTarget = f.work / "cpp4-outside-fill-target.txt";
        writeFile(hostSrc, "overwrite-attempt");
        writeFile(outsideFillTarget, "must-remain-untouched");
        const Json sFill = okValue(
            client->call("assets.stage", {{"projectId", project}, {"name", "f1.txt"}, {"contentType", "text/plain"}}).wait(),
            "CPP-4 stage fill").result;
        const std::string hFill = sFill.at("handle").get<std::string>();
        fs::remove(realStaging / (hFill + ".part"));
        fs::create_symlink(outsideFillTarget, realStaging / (hFill + ".part"));
        const auto fillRes = client->call("assets.import", {{"handle", hFill}, {"source", hostSrc.string()}}).wait();
        require(!fillRes, "CARBON-CPP-4: import with source refused leaf symlink in staging");
        require(readFile(outsideFillTarget) == "must-remain-untouched",
                "CARBON-CPP-4: fill did not overwrite external symlink target");
        require(!server::gapfiles::fillFrom(hostSrc, realStaging / (hFill + ".part")),
                "CARBON-CPP-4: gapfiles::fillFrom directly refused leaf symlink");
        require(readFile(outsideFillTarget) == "must-remain-untouched",
                "CARBON-CPP-4: gapfiles::fillFrom left external symlink target untouched");
        (void)client->call("assets.discard", {{"handle", hFill}}).wait();

        // (CPP-8) fileInsideChecked must classify symlinked/non-dir intermediate parents as Outside/Error,
        // NOT confirmed NotFound, so pruneMissing=true preserves the asset row and text_document_versions!
        const fs::path cpp8Loc = f.work / "cpp8-proj";
        fs::create_directories(cpp8Loc);
        const std::string cpp8Proj = payloadOf(okValue(
            client->call("projects.create", {{"name", "CPP8Proj"}, {"location", cpp8Loc.string()}}).wait(),
            "CPP-8 create project")).at("id").get<std::string>();
        const fs::path cpp8Folder = wire::pathFromUtf8(sqlText(f.database,
            "SELECT w.path FROM projects p JOIN nodetool_workspaces w ON w.id = p.workspace_id WHERE p.id = '" + cpp8Proj + "'"));
        const std::string docAssetId = hex32();
        sql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, size, favorite, created_at, updated_at) "
            "VALUES ('" + docAssetId + "', '1', '" + cpp8Proj + "', '1', 'notes.md', 'text/markdown', 'NotesDir/notes.md', 5, 0, "
            "'2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
        // Case A: intermediate parent replaced by dangling symlink to unmounted external drive.
        fs::create_directory_symlink(f.work / "unmounted-ext-drive-absent", cpp8Folder / "NotesDir");
        const Reply r8a = okValue(client->call("assets.rescan", {{"projectId", cpp8Proj}, {"pruneMissing", true}}).wait(), "CPP-8a v1");
        const Reply r8b = okValue(client->call("assets.rescan", {{"projectId", cpp8Proj}, {"reconcile", true}, {"pruneMissing", true}}).wait(), "CPP-8a reconcile");
        require(r8a.result.at("pruned").get<int>() == 0 && r8b.result.at("pruned").get<int>() == 0 && rowCount(f, docAssetId) == "1",
                "CARBON-CPP-8: symlinked dangling intermediate parent NOT pruned: " + r8a.result.dump() + " / " + r8b.result.dump());
        // Case B: intermediate parent replaced by a regular file (ENOTDIR).
        fs::remove(cpp8Folder / "NotesDir");
        writeFile(cpp8Folder / "NotesDir", "regular-file-not-a-dir");
        const Reply r8c = okValue(client->call("assets.rescan", {{"projectId", cpp8Proj}, {"pruneMissing", true}}).wait(), "CPP-8b v1");
        const Reply r8d = okValue(client->call("assets.rescan", {{"projectId", cpp8Proj}, {"reconcile", true}, {"pruneMissing", true}}).wait(), "CPP-8b reconcile");
        require(r8c.result.at("pruned").get<int>() == 0 && r8d.result.at("pruned").get<int>() == 0 && rowCount(f, docAssetId) == "1",
                "CARBON-CPP-8: non-directory intermediate parent NOT pruned: " + r8c.result.dump() + " / " + r8d.result.dump());
        // Case C: genuine deletion of NotesDir -> confirmed NotFound -> pruned.
        fs::remove(cpp8Folder / "NotesDir");
        const Reply r8e = okValue(client->call("assets.rescan", {{"projectId", cpp8Proj}, {"pruneMissing", true}}).wait(), "CPP-8c genuine prune");
        require(r8e.result.at("pruned").get<int>() == 1 && rowCount(f, docAssetId) == "0",
                "CARBON-CPP-8: genuinely absent file IS pruned: " + r8e.result.dump());

        // (CPP-9) copyToProject must refuse reading a nested child project's file through an in-project symlink Alias -> ChildProj.
        const fs::path cpp9DestLoc = f.work / "cpp9-dest";
        fs::create_directories(cpp9DestLoc);
        const std::string cpp9DestProj = payloadOf(okValue(
            client->call("projects.create", {{"name", "CPP9Dest"}, {"location", cpp9DestLoc.string()}}).wait(),
            "CPP-9 create dest project")).at("id").get<std::string>();
        fs::create_directories(f.folder() / "ChildProj" / ".nodetool");
        writeFile(f.folder() / "ChildProj" / "shot.png", "child-project-secret");
        fs::create_directory_symlink(f.folder() / "ChildProj", f.folder() / "Alias");
        const std::string aliasAssetId = hex32();
        sql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, size, favorite, created_at, updated_at) "
            "VALUES ('" + aliasAssetId + "', '1', '" + project + "', '1', 'shot.png', 'image/png', 'Alias/shot.png', 20, 0, "
            "'2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
        refused(client->call("assets.copyToProject", {{"assetId", aliasAssetId}, {"projectId", cpp9DestProj}}).wait(),
                Errc::Invalid, "folder of another project",
                "CARBON-CPP-9: copyToProject refused nested child-project file reached through in-project symlink");
        fs::remove(f.folder() / "Alias");
#endif

        // (CPP-2) End-to-end live copyToProject + moveToProject with staged-then-rename flow leaves staging empty.
        const fs::path cpp2DestLoc = f.work / "cpp2-live-dest";
        fs::create_directories(cpp2DestLoc);
        const std::string cpp2DestProj = payloadOf(okValue(
            client->call("projects.create", {{"name", "CPP2LiveDest"}, {"location", cpp2DestLoc.string()}}).wait(),
            "CPP-2 live dest project")).at("id").get<std::string>();
        const Json liveCopy = payloadOf(okValue(
            client->call("assets.copyToProject", {{"assetId", wsId}, {"projectId", cpp2DestProj}}).wait(),
            "CPP-2 live copyToProject"));
        require(liveCopy.at("project_id") == cpp2DestProj, "CARBON-CPP-2: live copyToProject succeeded");
        const Json liveMoved = payloadOf(okValue(
            client->call("assets.moveToProject", {{"assetId", wsId}, {"projectId", cpp2DestProj}}).wait(),
            "CPP-2 live moveToProject"));
        require(liveMoved.at("project_id") == cpp2DestProj && getRow(wsId).at("project_id") == cpp2DestProj,
                "CARBON-CPP-2: live moveToProject succeeded");

        // (CARBON-ASSET-R3-CPP-2) Cross-platform nested empty directory tree deletion via assets.delete:
        // removes multi-level directories (Outer/Mid/Inner + Outer/Sibling) without holding open parent
        // PinnedDir handles across child/leaf removal, and emits wire::Change::Deleted for Outer.
        fs::create_directories(f.folder() / "Outer" / "Mid" / "Inner");
        fs::create_directories(f.folder() / "Outer" / "Sibling");
        const std::string nestedAssetId = hex32();
        writeFile(f.folder() / "Outer" / "Mid" / "Inner" / "clip.txt", "nested-asset-bytes");
        sql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, size, favorite, created_at, updated_at) "
            "VALUES ('" + nestedAssetId + "', '1', '" + project + "', '1', 'clip.txt', 'text/plain', 'Outer/Mid/Inner/clip.txt', 18, 0, "
            "'2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
        Watch outerWatch;
        outerWatch.attach(*client, "asset", "dir:" + project + ":Outer");
        (void)okValue(client->call("assets.delete", {{"id", "dir:" + project + ":Outer"}}).wait(),
                      "R3-CPP-2 delete nested directory Outer");
        require(!fs::exists(f.folder() / "Outer"),
                "CARBON-R3-CPP-2: nested directory tree Outer/Mid/Inner + Outer/Sibling fully removed");
        require(waitChange(outerWatch, wire::Change::Deleted, 1),
                "CARBON-R3-CPP-2: wire::Change::Deleted event emitted for Outer: " + outerWatch.dump());

        // Also verify a nested tree containing a child project removes empty subtrees while preserving the child project.
        fs::create_directories(f.folder() / "KeepTree" / "SubEmpty" / "LeafEmpty");
        fs::create_directories(f.folder() / "KeepTree" / "ChildProj2" / ".nodetool");
        (void)okValue(client->call("assets.delete", {{"id", "dir:" + project + ":KeepTree"}}).wait(),
                      "R3-CPP-2 delete KeepTree with nested child project");
        require(!fs::exists(f.folder() / "KeepTree" / "SubEmpty"),
                "CARBON-R3-CPP-2: empty subtree SubEmpty/LeafEmpty removed inside kept parent");
        require(fs::exists(f.folder() / "KeepTree" / "ChildProj2" / ".nodetool"),
                "CARBON-R3-CPP-2: nested child project preserved inside KeepTree");
        fs::remove_all(f.folder() / "KeepTree");

        close(client);
        finish(f);
    }

    // CARBON-ASSET-R3-CPP-1: startup recover() must not prune __asset_op_commit__ rows when any workspace
    // folder is unmounted or unreadable in Pass 1, so remount recovery honors committed operations.
    {
        const Fixture f = makeFixture("gaps-carbon-r3-unmounted");
        const fs::path extParent = f.work / "ext-mount-parent";
        fs::create_directories(extParent);
        std::string extProj;
        fs::path extFolder;
        {
            auto client = connect(f.database);
            extProj = payloadOf(okValue(
                client->call("projects.create", {{"name", "ExtVolProj"}, {"location", extParent.string()}}).wait(),
                "R3-CPP-1 create external project")).at("id").get<std::string>();
            extFolder = wire::pathFromUtf8(sqlText(f.database,
                "SELECT w.path FROM projects p JOIN nodetool_workspaces w ON w.id = p.workspace_id WHERE p.id = '" + extProj + "'"));
            close(client);
            stopDaemon(f.database);
        }

        // Seed a committed replaceBytes journal + backup + committed file + __asset_op_commit__ marker on extFolder.
        const fs::path extStaging = extFolder / ".nodetool" / "staging";
        fs::create_directories(extStaging);
        const std::string committedBytes = "committed-new-hero-bytes";
        const std::string staleBackupBytes = "stale-old-hero-backup";
        const fs::path heroPath = extFolder / "hero.txt";
        writeFile(heroPath, committedBytes);
        const auto heroFacts = server::gapfiles::factsOf(heroPath);
        const auto heroSha = server::gapfiles::sha256File(heroPath);
        if (!heroFacts.has_value() || !heroSha.has_value()) throw std::runtime_error("R3-CPP-1 hero facts/hash");
        const std::string opId = hex32();
        const std::string assetId = hex32();
        const std::string backupName = opId + ".bak";
        writeFile(extStaging / backupName, staleBackupBytes);
        const auto origSha = server::gapfiles::sha256File(extStaging / backupName);
        if (!origSha.has_value()) throw std::runtime_error("R3-CPP-1 backup hash");
        const Json journal = {
            {"state", "replaced"},
            {"opId", opId},
            {"hasCommitMarker", true},
            {"userId", "1"},
            {"projectId", extProj},
            {"assetId", assetId},
            {"target", "hero.txt"},
            {"backup", backupName},
            {"existedBefore", true},
            {"newSha256", *heroSha},
            {"origSha256", *origSha},
            {"device", heroFacts->device},
            {"inode", heroFacts->inode},
            {"nextUpdatedAt", "2026-01-01T00:00:05.000Z"},
        };
        writeFile(extStaging / (opId + ".json"), journal.dump());
        sql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, size, favorite, created_at, updated_at) "
            "VALUES ('" + assetId + "', '1', '" + extProj + "', '1', 'hero.txt', 'text/plain', 'hero.txt', " +
            std::to_string(committedBytes.size()) + ", 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:05.000Z')");
        sql(f.database,
            "INSERT INTO document_mutations (id, kind, document_id, mutation_id, result_updated_at, schema_version, "
            "stripped_json, left_file_json, created_at) VALUES ('" + hex32() + "', '__asset_op_commit__', '1', '" +
            opId + "', '2026-01-01T00:00:05.000Z', 1, '[]', '{}', '2026-01-01T00:00:05.000Z')");

        // Unmount extFolder, boot daemon, and verify __asset_op_commit__ is NOT pruned while unmounted.
        const fs::path extUnmounted = f.work / "ext-mount-offline";
        fs::rename(extFolder, extUnmounted);
        {
            auto client = connect(f.database);
            (void)okValue(client->call("daemon.status").wait(), "R3-CPP-1 daemon boot while unmounted");
            close(client);
            stopDaemon(f.database);
        }
        const std::string commitsWhileUnmounted =
            sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__asset_op_commit__' AND mutation_id = '" + opId + "'");
        require(commitsWhileUnmounted == "1",
                "CARBON-R3-CPP-1: __asset_op_commit__ preserved while workspace unmounted, got " + commitsWhileUnmounted);

        // Remount extFolder, boot daemon, and verify committed bytes stay intact and journal/commit marker clean up.
        fs::rename(extUnmounted, extFolder);
        {
            auto client = connect(f.database);
            (void)okValue(client->call("daemon.status").wait(), "R3-CPP-1 daemon boot after remount");
            close(client);
            stopDaemon(f.database);
        }
        require(readFile(heroPath) == committedBytes,
                "CARBON-R3-CPP-1: remount recovery preserved committed bytes instead of rolling back to stale backup");
        require(!fs::exists(extStaging / (opId + ".json")) && !fs::exists(extStaging / backupName),
                "CARBON-R3-CPP-1: remount recovery cleaned journal and backup after confirming commit");
        const std::string commitsAfterRemount =
            sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__asset_op_commit__'");
        require(commitsAfterRemount == "0",
                "CARBON-R3-CPP-1: __asset_op_commit__ pruned once all folders recovered, got " + commitsAfterRemount);

        // Non-NotFound .nodetool / staging open failures in Pass 1 must also retain __asset_op_commit__ rows.
        const std::string guardOpId = hex32();
        sql(f.database,
            "INSERT INTO document_mutations (id, kind, document_id, mutation_id, result_updated_at, schema_version, "
            "stripped_json, left_file_json, created_at) VALUES ('" + hex32() + "', '__asset_op_commit__', '1', '" +
            guardOpId + "', '2026-01-01T00:00:06.000Z', 1, '[]', '{}', '2026-01-01T00:00:06.000Z')");
        // Case A: .nodetool/staging replaced with a regular file (stat != NotFound, openChildDir fails).
        fs::remove_all(extStaging);
        writeFile(extStaging, "not-a-directory");
        {
            auto client = connect(f.database);
            (void)okValue(client->call("daemon.status").wait(), "R3-CPP-1 boot with non-dir staging");
            close(client);
            stopDaemon(f.database);
        }
        require(sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__asset_op_commit__' AND mutation_id = '" + guardOpId + "'") == "1",
                "CARBON-R3-CPP-1: __asset_op_commit__ preserved when .nodetool/staging is non-directory");
        fs::remove(extStaging);

        // Case B: .nodetool replaced with a regular file (stat != NotFound, openChildDir fails).
        fs::remove_all(extFolder / ".nodetool");
        writeFile(extFolder / ".nodetool", "not-a-directory");
        {
            auto client = connect(f.database);
            (void)okValue(client->call("daemon.status").wait(), "R3-CPP-1 boot with non-dir .nodetool");
            close(client);
            stopDaemon(f.database);
        }
        require(sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__asset_op_commit__' AND mutation_id = '" + guardOpId + "'") == "1",
                "CARBON-R3-CPP-1: __asset_op_commit__ preserved when .nodetool is non-directory");
        fs::remove(extFolder / ".nodetool");

#if !defined(_WIN32)
        // Case C: unreadable .nodetool/staging directory (chmod 0000 -> openChildDir/listEntryNames failure).
        if (::geteuid() != 0) {
            fs::create_directories(extStaging);
            std::error_code permEc;
            fs::permissions(extStaging, fs::perms::none, fs::perm_options::replace, permEc);
            {
                auto client = connect(f.database);
                (void)okValue(client->call("daemon.status").wait(), "R3-CPP-1 boot with unreadable staging");
                close(client);
                stopDaemon(f.database);
            }
            fs::permissions(extStaging, fs::perms::owner_all, fs::perm_options::replace, permEc);
            require(sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__asset_op_commit__' AND mutation_id = '" + guardOpId + "'") == "1",
                    "CARBON-R3-CPP-1: __asset_op_commit__ preserved when .nodetool/staging is unreadable");
        }
#endif

        // Once restored to healthy state, stale guardOpId is cleanly pruned on next boot.
        {
            auto client = connect(f.database);
            (void)okValue(client->call("daemon.status").wait(), "R3-CPP-1 boot after restoring healthy state");
            close(client);
            stopDaemon(f.database);
        }
        require(sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__asset_op_commit__'") == "0",
                "CARBON-R3-CPP-1: stale __asset_op_commit__ pruned after workspace restored");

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
                     {"fsHardeningRegressions", fsHardeningRegressions},
                     {"unifiedStageAndImport", unifiedStageAndImport},
                     {"unifiedReplaceBytes", unifiedReplaceBytes},
                     {"unifiedUpdateMetadataAndRelink", unifiedUpdateMetadataAndRelink},
                     {"unifiedExternalLocalPathCollect", unifiedExternalLocalPathCollect},
                     {"unifiedCopyAndMoveProjects", unifiedCopyAndMoveProjects},
                     {"unifiedDirectoryPaginationAndFolderLock", unifiedDirectoryPaginationAndFolderLock},
                     {"unifiedRescanReconcile", unifiedRescanReconcile},
                     {"astraReviewRegressions", astraReviewRegressions},
                     {"carbonReviewRegressions", carbonReviewRegressions}});
} catch (...) {
    return EXIT_FAILURE;
}
