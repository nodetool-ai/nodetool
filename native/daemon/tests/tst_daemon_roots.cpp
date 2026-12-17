// tst_daemon_roots (daemon.md section 12, D13): the folder roots of a save
// come from the owner's workspace rows at the time of the save.
#include "daemon_test.h"

#include <nodetool/core/folder_roots.h>

#include <atomic>

using namespace dt;

namespace {

Result<Reply> saveWithFile(Client& client, const Fixture& f, const std::string& base, const std::string& label, const fs::path& destPath) {
    const auto staged = okValue(
        client.call("assets.stage", {{"projectId", f.users["1"]["projectId"]}, {"name", label + ".json"}, {"contentType", "application/json"}}).wait(),
        "assets.stage").result;
    {
        std::ofstream out(staged.at("path").get<std::string>(), std::ios::binary | std::ios::trunc);
        out << Json{{"label", label}}.dump();
    }
    const std::string mut = hex32();
    Json body = Json::parse(saveWriteBody(f.timeline(), base, label, mut));
    body["files"] = Json::array({{{"publish", destPath.string()}, {"staged", staged.at("handle")}}});
    return client.call("rows.write", {{"mutationId", mut}}, bytes(body.dump())).wait();
}

// The project's folder has no workspace row of the owner: a file-bearing
// rows.write into that folder is refused before commit and writes nothing.
void noWorkspaceRow() {
    const Fixture f = makeFixture("roots-norow");
    auto client = connect(f.database);
    const auto staged = okValue(
        client->call("assets.stage", {{"projectId", f.users["1"]["projectId"]}, {"name", "norow.json"}, {"contentType", "application/json"}}).wait(),
        "assets.stage").result;
    {
        std::ofstream out(staged.at("path").get<std::string>(), std::ios::binary | std::ios::trunc);
        out << R"({"label":"no-row"})";
    }
    sql(f.database, "UPDATE nodetool_workspaces SET user_id = 'ghost' WHERE id = '" + f.users["1"]["workspaceId"].get<std::string>() + "'");
    const std::string mut = hex32();
    Json body = Json::parse(saveWriteBody(f.timeline(), f.updatedAt(), "no-row", mut));
    body["files"] = Json::array({{{"publish", timelineFile(f).string()}, {"staged", staged.at("handle")}}});
    const auto res = client->call("rows.write", {{"mutationId", mut}}, bytes(body.dump())).wait();
    require(!res, "file write into unauthorized folder is refused");
    require(!fs::exists(timelineFile(f)), "no project file was written");
    close(client);
    finish(f);
}

// A workspace row added after the daemon started is writable at the next file-bearing rows.write.
void rowAddedLater() {
    const Fixture f = makeFixture("roots-added");
    auto client = connect(f.database);
    const Reply first = okValue(saveWithFile(*client, f, f.updatedAt(), "first", timelineFile(f)), "first saveWithFile");
    require(fs::exists(timelineFile(f)) && readFile(timelineFile(f)).find("first") != std::string::npos, "the first save wrote the project file");
    const fs::path added = f.work / "added-later";
    fs::create_directories(added);
    const std::string workspace = f.users["1"]["workspaceId"].get<std::string>();
    sql(f.database,
        "CREATE TEMP TABLE w AS SELECT * FROM nodetool_workspaces WHERE id = '" + workspace + "';"
        "UPDATE w SET id = 'addedlater0000000000000000000000', name = 'Added later', path = '" + added.string() + "';"
        "INSERT INTO nodetool_workspaces SELECT * FROM w;"
        "UPDATE projects SET workspace_id = 'addedlater0000000000000000000000' WHERE id = '" + f.users["1"]["projectId"].get<std::string>() + "';");
    const fs::path file = added / "Timelines" / "Timeline 1.timeline.json";
    const Reply second = okValue(saveWithFile(*client, f, updatedAtOf(first), "second", file), "second saveWithFile");
    (void)second;
    require(fs::exists(file) && readFile(file).find("second") != std::string::npos, "the new folder holds the project file");
    require(status(*client).at("foldersReads").get<int>() == 2, "one folders read for each file-bearing save");
    close(client);
    finish(f);
}

// A symlink inside a root that leaves every root is refused before commit.
void symlinkLeavesRoot() {
    const Fixture f = makeFixture("roots-symlink");
    const fs::path outside = freshDir("roots-symlink-outside");
    auto client = connect(f.database);
    fs::create_directory_symlink(outside, f.folder() / "Timelines");
    const auto escaped = saveWithFile(*client, f, f.updatedAt(), "escaped", timelineFile(f));
    require(!escaped, "file write through symlink escaping root is refused");
    require(fs::is_empty(outside), "nothing was written outside the roots");
    close(client);
    finish(f);
    fs::remove_all(outside);
}

// replace() on one thread against snapshot() on another (the TSan case).
void replaceAgainstSnapshot() {
    auto roots = std::make_shared<FolderRoots>();
    std::atomic<bool> stop{false};
    std::atomic<std::uint64_t> reads{0};
    std::thread reader([&] {
        while (!stop.load()) {
            const auto snapshot = roots->snapshot();
            reads.fetch_add(1);
            (void)snapshot;
        }
    });
    const fs::path base = freshDir("roots-replace");
    for (int i = 0; i < 2000; ++i) (void)roots->replace({base, base / std::to_string(i % 7)});
    require(waitFor([&] { return reads.load() > 100; }), "the reader ran");
    stop.store(true);
    reader.join();
    fs::remove_all(base);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"no-workspace-row", noWorkspaceRow}, {"row-added-later", rowAddedLater},
                                 {"symlink-leaves-root", symlinkLeavesRoot}, {"replace-against-snapshot", replaceAgainstSnapshot}});
} catch (...) {
    return EXIT_FAILURE;
}
