// tst_daemon_roots (daemon.md section 12, D13): the folder roots of a save
// come from the owner's workspace rows at the time of the save.
#include "daemon_test.h"

#include <nodetool/module_runtime.h>

#include <atomic>

using namespace dt;

namespace {

Json afterCommitOf(const Reply& reply) { return reply.result.at("afterCommit"); }

bool hasFileRecord(const Json& afterCommit) {
    for (const auto& record : afterCommit) if (record.value("step", std::string()) == "file") return true;
    return false;
}

// The project's folder has no workspace row of the owner: the row commits,
// the file step fails, and the daemon counts it.
void noWorkspaceRow() {
    const Fixture f = makeFixture("roots-norow");
    sql(f.database, "UPDATE nodetool_workspaces SET user_id = 'ghost' WHERE id = '" + f.users["1"]["workspaceId"].get<std::string>() + "'");
    auto client = connect(f.database);
    const Reply saved = okValue(save(*client, f.timeline(), f.updatedAt(), "no-row"), "save");
    require(hasFileRecord(afterCommitOf(saved)), "afterCommit has a `file` record: " + afterCommitOf(saved).dump());
    require(!fs::exists(timelineFile(f)), "no project file was written");
    require(Json::parse(text(load(*client, f.timeline()).payload)).at("markers").at(0).at("label") == "no-row", "the row committed");
    const Json state = status(*client);
    require(state.at("afterCommitFailures").get<int>() >= 1 && !state.at("afterCommit").empty(), "daemon.status counts the failure");
    require(state.at("afterCommit").at(0).at("step") == "file" && state.at("afterCommit").at(0).at("id") == f.timeline(), "status record");
    close(client);
    finish(f);
}

// A workspace row added after the daemon started is writable at the next save.
void rowAddedLater() {
    const Fixture f = makeFixture("roots-added");
    auto client = connect(f.database);
    const Reply first = okValue(save(*client, f.timeline(), f.updatedAt(), "first"), "save");
    require(afterCommitOf(first).empty() && fs::exists(timelineFile(f)), "the first save wrote the project file");
    const fs::path added = f.work / "added-later";
    fs::create_directories(added);
    const std::string workspace = f.users["1"]["workspaceId"].get<std::string>();
    sql(f.database,
        "CREATE TEMP TABLE w AS SELECT * FROM nodetool_workspaces WHERE id = '" + workspace + "';"
        "UPDATE w SET id = 'addedlater0000000000000000000000', name = 'Added later', path = '" + added.string() + "';"
        "INSERT INTO nodetool_workspaces SELECT * FROM w;"
        "UPDATE projects SET workspace_id = 'addedlater0000000000000000000000' WHERE id = '" + f.users["1"]["projectId"].get<std::string>() + "';");
    const Reply second = okValue(save(*client, f.timeline(), updatedAtOf(first), "second"), "save");
    require(afterCommitOf(second).empty(), "the save into the new folder has no afterCommit record: " + afterCommitOf(second).dump());
    const fs::path file = added / "Timelines" / "Timeline 1.timeline.json";
    require(fs::exists(file) && readFile(file).find("second") != std::string::npos, "the new folder holds the project file");
    require(status(*client).at("foldersReads").get<int>() == 2, "one folders read for each save");
    close(client);
    finish(f);
}

// A symlink inside a root that leaves every root is refused.
void symlinkLeavesRoot() {
    const Fixture f = makeFixture("roots-symlink");
    const fs::path outside = freshDir("roots-symlink-outside");
    auto client = connect(f.database);
    fs::create_directory_symlink(outside, f.folder() / "Timelines");
    const Reply second = okValue(save(*client, f.timeline(), f.updatedAt(), "escaped"), "save");
    // The row commits. The file step writes nothing through the link and
    // records no project file. It reports no afterCommit record for this case.
    require(updatedAtOf(second) != f.updatedAt(), "the row committed");
    require(sqlText(f.database, "SELECT file_path FROM timeline_sequences WHERE id = '" + f.timeline() + "'").empty(),
            "no project file is recorded for the row");
    require(fs::is_empty(outside), "nothing was written outside the roots");
    close(client);
    finish(f);
    fs::remove_all(outside);
}

// replace() on one thread against snapshot() on another (the TSan case).
void replaceAgainstSnapshot() {
    auto roots = std::make_shared<gr::FolderRoots>();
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
