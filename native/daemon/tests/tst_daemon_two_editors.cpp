// tst_daemon_two_editors (docs/plans/native-apps/daemon.md, section 12): the
// S1 acceptance test. Two independently launched real editors, the timeline
// and the document editor, write one data folder through their normal entry
// points. Every editor runs headless, with NODETOOL_DAEMON=1 and no daemon
// path set, so each one finds the nodetool-daemon beside itself.
#include "daemon_test.h"

#include <array>
#include <cstdio>

namespace {

using namespace dt;

// A child process with its stdout in a file. Test thread only. The destructor
// kills a child that still runs, so a failed case leaves no editor behind.
class Child {
public:
    Child() = default;
    Child(const Child&) = delete;
    Child& operator=(const Child&) = delete;
    Child(Child&& other) noexcept : m_pid(std::exchange(other.m_pid, -1)), m_out(std::move(other.m_out)) {}
    Child& operator=(Child&&) = delete;
    ~Child() {
        if (m_pid <= 0) return;
        (void)::kill(m_pid, SIGKILL);
        int status = 0;
        while (::waitpid(m_pid, &status, 0) < 0 && errno == EINTR) {}
    }

    // `env`: NAME=VALUE sets, NAME alone removes.
    static Child start(const std::vector<std::string>& argv, const std::vector<std::string>& env, fs::path out) {
        Child child;
        child.m_out = std::move(out);
        const pid_t pid = ::fork();
        require(pid >= 0, "fork failed");
        if (pid == 0) {
            const int fd = ::open(child.m_out.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0600);
            if (fd >= 0) (void)::dup2(fd, 1);
            const fs::path errPath = child.m_out.string() + ".err";
            const int efd = ::open(errPath.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0600);
            if (efd >= 0) (void)::dup2(efd, 2);
            for (const auto& entry : env) {
                const auto eq = entry.find('=');
                if (eq == std::string::npos) (void)::unsetenv(entry.c_str());
                else (void)::setenv(entry.substr(0, eq).c_str(), entry.substr(eq + 1).c_str(), 1);
            }
            std::vector<char*> args;
            for (const auto& arg : argv) args.push_back(const_cast<char*>(arg.c_str()));  // NOLINT(cppcoreguidelines-pro-type-const-cast): execv signature
            args.push_back(nullptr);
            ::execv(args[0], args.data());
            ::_exit(127);
        }
        child.m_pid = pid;
        return child;
    }

    pid_t pid() const noexcept { return m_pid; }
    std::string output() const { return readFile(m_out); }
    std::string errors() const { return readFile(m_out.string() + ".err"); }

    // The exit code, or -1 for a signal. Fails the case after `limit`.
    int wait(milliseconds limit = milliseconds(120000)) {
        require(m_pid > 0, "the child was already collected");
        int status = 0;
        const bool done = waitFor([&] {
            const pid_t got = ::waitpid(m_pid, &status, WNOHANG);
            return got == m_pid;
        }, limit);
        require(done, "a child did not exit in time. stdout: " + output() + " stderr: " + errors());
        m_pid = -1;
        return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
    }

    void terminate() {
        if (m_pid <= 0) return;
        (void)::kill(m_pid, SIGTERM);
        int status = 0;
        while (::waitpid(m_pid, &status, 0) < 0 && errno == EINTR) {}
        m_pid = -1;
    }

    // The first complete stdout line that is a JSON object with `key` and passes `accept`.
    Json waitLine(const std::string& key, milliseconds limit = milliseconds(120000),
                  const std::function<bool(const Json&)>& accept = {}) {
        Json found;
        const bool ok = waitFor([&] {
            for (const Json& parsed : lines()) {
                if (parsed.contains(key) && (!accept || accept(parsed))) {
                    found = parsed;
                    return true;
                }
            }
            int status = 0;
            require(::waitpid(m_pid, &status, WNOHANG) == 0, "a child exited before it printed `" + key + "`. stdout: " + output() + " stderr: " + errors());
            return false;
        }, limit);
        require(ok, "a child did not print `" + key + "`. stdout: " + output() + " stderr: " + errors());
        return found;
    }

    // Every complete stdout line that is a JSON object.
    std::vector<Json> lines() const {
        std::vector<Json> out;
        const std::string text = output();
        std::size_t start = 0;
        for (std::size_t end = text.find('\n'); end != std::string::npos; start = end + 1, end = text.find('\n', start)) {
            Json parsed = Json::parse(text.substr(start, end - start), nullptr, false);
            if (parsed.is_object()) out.push_back(std::move(parsed));
        }
        return out;
    }

private:
    pid_t m_pid = -1;
    fs::path m_out;
};

// The fixture of step 1. An immutable value.
struct Folder {
    fs::path dir;   // the data folder
    fs::path work;  // the project folders, outside the data folder
    fs::path scratch;
    fs::path database;
    Json seed;
};

Folder makeFolder() {
    Folder f;
    f.dir = freshDir("two-editors");
    f.work = freshDir("two-editors-work");
    f.scratch = freshDir("two-editors-scratch");
    f.database = f.dir / "nodetool.sqlite3";
    const fs::path out = f.scratch / "fixture.json";
    const int rc = runProcess({NODETOOL_DAEMON_NODE, NODETOOL_TWO_EDITORS_FIXTURE_SCRIPT, f.database.string(), f.work.string()}, out);
    require(rc == 0, "the fixture script failed with " + std::to_string(rc));
    f.seed = Json::parse(readFile(out));
    return f;
}

// The environment of every editor: daemon by default (NODETOOL_DAEMON unset),
// no window, no development path, and a cache folder of the test.
std::vector<std::string> editorEnv(const Folder& f, const std::string& user = "1") {
    return {"NODETOOL_DAEMON", "QT_QPA_PLATFORM=offscreen", "NODETOOL_DAEMON_PATH",
            "NODETOOL_WRITE_MODULE_DIR", "NODETOOL_READ_MODULE_DIR", "NODETOOL_DATA_DIR", "NODETOOL_LOCAL_DATASTORE",
            "NODETOOL_TIMELINE_CACHE_DIR=" + (f.scratch / "cache").string(), "NODETOOL_LOCAL_USER_ID=" + user};
}

Child startTimeline(const Folder& f, const std::string& tag, const std::string& id, const std::string& clipName,
                    bool hold, const std::string& user = "1") {
    std::vector<std::string> argv = {NODETOOL_TWO_EDITORS_TIMELINE_BIN, "--data-dir", f.dir.string(), "--timeline", id, "--save",
                                     "--set-clip-field", "c1:name=\"" + clipName + "\"",
                                     "--save-report", (f.scratch / (tag + ".report.json")).string()};
    if (hold) {
        argv.push_back("--wait-before-save");
        argv.push_back((f.scratch / (tag + ".go")).string());
    }
    return Child::start(argv, editorEnv(f, user), f.scratch / (tag + ".out"));
}

void release(const Folder& f, const std::string& tag) { std::ofstream(f.scratch / (tag + ".go")) << "go"; }

Json report(const Folder& f, const std::string& tag) {
    const Json parsed = Json::parse(readFile(f.scratch / (tag + ".report.json")), nullptr, false);
    require(parsed.is_object(), tag + " wrote no report");
    return parsed;
}

// The processes that serve `database` now, from the process table.
int daemonProcesses(const fs::path& database) {
    // NOLINTNEXTLINE(cert-env33-c,bugprone-command-processor): a fixed command of the test
    FILE* pipe = ::popen("ps -axo command=", "r");
    require(pipe != nullptr, "ps failed");
    int count = 0;
    std::array<char, 8192> line{};
    const std::string needle = "serve --database " + database.string();
    while (std::fgets(line.data(), static_cast<int>(line.size()), pipe) != nullptr) {
        const std::string text(line.data());
        if (text.find("nodetool-daemon") != std::string::npos && text.find(needle) != std::string::npos) ++count;
    }
    (void)::pclose(pipe);
    return count;
}

datastore::LockHolder holderOf(const Folder& f) { return okValue(datastore::WriterLock::readHolder(f.dir), "readHolder"); }

std::string mutations(const Folder& f, const std::string& kind, const std::string& id) {
    return sqlText(f.database,
                   "SELECT count(*) FROM document_mutations "
                   "WHERE (kind = '" + kind + "' AND document_id = '" + id + "') "
                   "OR (kind = '__rows_write__' AND stripped_json LIKE '%\"id\":\"' || '" + id + "' || '\"%')");
}

// The expected project file of a row, from the server's file adapter.
Json expectedFile(const Folder& f, const std::string& kind, const std::string& id) {
    const fs::path out = f.scratch / ("expected-" + kind + ".json");
    const int rc = runProcess({NODETOOL_DAEMON_NODE, NODETOOL_TWO_EDITORS_ORACLE_SCRIPT, f.database.string(), kind, id}, out);
    require(rc == 0, "the oracle script failed with " + std::to_string(rc));
    return Json::parse(readFile(out));
}

void twoEditors() {
    // Step 1: the database, two projects with a workspace row each, the project files.
    const Folder f = makeFolder();
    const std::string timelineId = f.seed.at("timeline").at("id").get<std::string>();
    const std::string timelineBase = f.seed.at("timeline").at("updatedAt").get<std::string>();
    const fs::path timelineFilePath = f.seed.at("timeline").at("file").get<std::string>();
    const std::string scriptId = f.seed.at("script").at("id").get<std::string>();
    const fs::path scriptFilePath = f.seed.at("script").at("file").get<std::string>();
    require(fs::exists(timelineFilePath) && fs::exists(scriptFilePath), "step 1: the project files are on disk");
    const std::string timelineFileBefore = readFile(timelineFilePath);
    const std::string scriptFileBefore = readFile(scriptFilePath);
    require(!lockHeld(f.dir) && daemonProcesses(f.database) == 0, "step 1: no daemon runs yet");

    // Step 2: A and B load the timeline of P1 through main and the startup
    // factory, and wait with the same base revision.
    Child a = startTimeline(f, "a", timelineId, "from A", true);
    Child b = startTimeline(f, "b", timelineId, "from B", true);
    const Json loadedA = a.waitLine("loaded");
    const Json loadedB = b.waitLine("loaded");
    require(loadedA.at("loaded") == timelineBase && loadedB.at("loaded") == timelineBase,
            "step 2: both hold the base revision: " + loadedA.dump() + " " + loadedB.dump());
    const std::string instanceA = loadedA.at("instance").get<std::string>();
    const std::string instanceB = loadedB.at("instance").get<std::string>();
    require(instanceA.size() == 32 && instanceB.size() == 32 && instanceA != instanceB, "step 2: each process has its editing instance");
    std::cout << "step 2 ok: A and B loaded " << timelineBase << std::endl;

    // Step 3: one daemon, and neither editor holds writer.lock.
    require(daemonProcesses(f.database) == 1, "step 3: one nodetool-daemon runs, found " + std::to_string(daemonProcesses(f.database)));
    const datastore::LockHolder holder = holderOf(f);
    require(holder.appName == "nodetool-daemon", "step 3: the daemon holds writer.lock, not " + holder.appName);
    require(holder.pid != a.pid() && holder.pid != b.pid() && holder.pid != ::getpid(), "step 3: no editor holds writer.lock");
    require(lockHeld(f.dir), "step 3: writer.lock is held");
    const fs::path daemonBin = fs::path(NODETOOL_TWO_EDITORS_TIMELINE_BIN).parent_path() / "nodetool-daemon";
    Child w = Child::start({daemonBin.string(), "watch", "--database", f.database.string(), "--kind", "timeline", "--id", timelineId},
                           {}, f.scratch / "w.out");
    // W is subscribed when the daemon counts its subscription.
    auto probeOptions = options(f.database);
    probeOptions.startOnDemand = false;
    probeOptions.daemonPath.clear();
    auto probe = okValue(Client::connect(probeOptions), "step 3: connect to the running daemon");
    require(probe->welcome().daemon.pid == holder.pid, "step 3: the lock holder is the daemon that answers");
    require(waitFor([&] { return status(*probe).value("subscriptions", 0) >= 1; }),
            "step 3: W subscribed: " + status(*probe).dump());
    std::cout << "step 3 ok: daemon pid " << holder.pid << std::endl;

    // Step 4: A saves. One commit.
    release(f, "a");
    const int codeA = a.wait();
    const Json reportA = report(f, "a");
    require(codeA == 0 && reportA.value("ok", false), "step 4: A saved: " + reportA.dump() + " stderr: " + a.errors());
    require(reportA.value("daemon", false), "step 4: A saved through the daemon");
    const std::string revisionA = reportA.at("updatedAt").get<std::string>();
    require(!revisionA.empty() && revisionA != timelineBase, "step 4: a new revision");
    require(sqlText(f.database, "SELECT updated_at FROM timeline_sequences WHERE id = '" + timelineId + "'") == revisionA,
            "step 4: the row holds A's revision");
    require(mutations(f, "timeline", timelineId) == "1", "step 4: one document_mutations row, found " + mutations(f, "timeline", timelineId));
    const Json afterA = status(*probe);
    require(afterA.at("afterCommit").empty() && afterA.at("afterCommitFailures").get<int>() == 0,
            "step 4: an empty afterCommit list: " + afterA.dump());
    std::cout << "step 4 ok: A committed " << revisionA << std::endl;

    // Step 5: W got one `updated` event with A's editing instance and revision.
    // A new subscription starts with a baseline line, which names no document.
    const auto named = [](const Json& line) { return !line.value("id", std::string()).empty(); };
    const Json event = w.waitLine("kind", milliseconds(20000), named);
    require(event.value("id", std::string()) == timelineId, "step 5: the event names the timeline: " + event.dump());
    require(event.value("change", std::string()) == "updated", "step 5: an updated event: " + event.dump());
    require(event.value("writerInstance", std::string()) == instanceA, "step 5: A is the writer: " + event.dump());
    require(event.at("revision").value("updatedAt", std::string()) == revisionA, "step 5: A's revision: " + event.dump());
    std::cout << "step 5 ok: " << event.dump() << std::endl;

    // Step 6: B saves on the old base. A conflict, and no second commit.
    release(f, "b");
    const int codeB = b.wait();
    const Json reportB = report(f, "b");
    require(codeB == 3 && reportB.value("conflict", false) && !reportB.value("ok", true),
            "step 6: B got a conflict: " + reportB.dump() + " stderr: " + b.errors());
    require(reportB.value("currentUpdatedAt", std::string()) == revisionA, "step 6: the report holds A's revision: " + reportB.dump());
    require(sqlText(f.database, "SELECT updated_at FROM timeline_sequences WHERE id = '" + timelineId + "'") == revisionA,
            "step 6: the row still holds A's revision");
    require(mutations(f, "timeline", timelineId) == "1", "step 6: no second commit");
    // No second event either: W still holds one line.
    std::this_thread::sleep_for(milliseconds(500));
    w.terminate();
    int events = 0;
    for (const Json& line : w.lines()) if (named(line)) ++events;
    require(events == 1, "step 5 and 6: W received one event, not " + std::to_string(events) + ": " + w.output());
    std::cout << "step 6 ok: B conflict with currentUpdatedAt " << revisionA << std::endl;

    // Step 7: the document editor saves the script of P2 on the same daemon.
    // The daemon first sees P2's folder at this save.
    const fs::path markdown = f.scratch / "script.md";
    std::ofstream(markdown) << "# Final\n\nSaved by the document editor.\n";
    Child preview = Child::start({NODETOOL_TWO_EDITORS_PREVIEW_BIN, "--data-dir", f.dir.string(), "--document", "script:" + scriptId,
                                  "--save-markdown", markdown.string(), "--save-report", (f.scratch / "preview.report.json").string()},
                                 editorEnv(f), f.scratch / "preview.out");
    const int codePreview = preview.wait();
    // Step 8 starts here: A and the preview have exited. No wait and no retry
    // before the file reads, because a save answers after phase 3 (D12).
    const std::string timelineFileAfter = readFile(timelineFilePath);
    const std::string scriptFileAfter = readFile(scriptFilePath);
    const Json reportPreview = report(f, "preview");
    require(codePreview == 0 && reportPreview.value("ok", false),
            "step 7: the document editor saved: " + reportPreview.dump() + " stderr: " + preview.errors());
    require(reportPreview.value("daemon", false), "step 7: the document editor saved through the daemon");
    require(mutations(f, "script", scriptId) == "1", "step 7: one script commit");
    require(holderOf(f).pid == holder.pid && daemonProcesses(f.database) == 1, "step 7: the same one daemon served both editors");
    const Json afterPreview = status(*probe);
    require(afterPreview.at("afterCommit").empty(), "step 7: an empty afterCommit list: " + afterPreview.dump());
    std::cout << "step 7 ok: script revision " << reportPreview.value("updatedAt", std::string()) << std::endl;

    // Step 8: the bytes of both project files equal the expected serialization.
    const Json expectedTimeline = expectedFile(f, "timeline", timelineId);
    const Json expectedScript = expectedFile(f, "script", scriptId);
    require(timelineFileAfter != timelineFileBefore && scriptFileAfter != scriptFileBefore, "step 8: both project files changed");
    require(timelineFileAfter == expectedTimeline.at("text").get<std::string>(),
            "step 8: the timeline file differs from the expected serialization:\n" + timelineFileAfter);
    require(scriptFileAfter == expectedScript.at("text").get<std::string>(),
            "step 8: the script file differs from the expected serialization:\n" + scriptFileAfter);
    require(timelineFileAfter.find("from A") != std::string::npos && timelineFileAfter.find("from B") == std::string::npos,
            "step 8: the timeline file holds A's edit only");
    require(scriptFileAfter.find("Saved by the document editor.") != std::string::npos, "step 8: the script file holds the editor's Markdown");
    require(f.work / "P1" / expectedTimeline.at("filePath").get<std::string>() == timelineFilePath &&
                f.work / "P2" / expectedScript.at("filePath").get<std::string>() == scriptFilePath,
            "step 8: the rows name the files that were read");
    std::cout << "step 8 ok: both project files match" << std::endl;

    // Step 9: a timeline in a fresh personal project, which has a row and no
    // folder. D13 left open whether the save makes the workspace row it then
    // writes to. It does not: the row commits, no project file is written.
    // Under v2 generic writes (`store.generic.v1`), the client omits file ops
    // cleanly without an afterCommit error; legacy `documents.save` records a
    // `file` afterCommit entry.
    const std::string personalId = f.seed.at("personal").at("id").get<std::string>();
    Child c = startTimeline(f, "c", personalId, "personal", false, "3");
    const int codeC = c.wait();
    const Json reportC = report(f, "c");
    require(codeC == 0 && reportC.value("ok", false), "step 9: the save commits: " + reportC.dump() + " stderr: " + c.errors());
    const std::string personalFile = sqlText(f.database, "SELECT file_path FROM timeline_sequences WHERE id = '" + personalId + "'");
    const std::string personalWorkspace = sqlText(f.database, "SELECT workspace_id FROM projects WHERE id = 'personal:3'");
    const std::string workspaces = sqlText(f.database, "SELECT count(*) FROM nodetool_workspaces WHERE user_id = '3'");
    const Json afterC = status(*probe);
    std::cout << "step 9 result: file_path '" << personalFile << "', workspace_id '" << personalWorkspace << "', workspace rows "
              << workspaces << ", afterCommit " << afterC.at("afterCommit").dump() << std::endl;
    require(personalFile.empty() && personalWorkspace.empty() && workspaces == "0",
            "step 9: the save made no workspace row and recorded no project file");
    require(mutations(f, "timeline", personalId) == "1",
            "step 9: one personal timeline commit, found " + mutations(f, "timeline", personalId));
    if (probe->supports(wire::capability::kStoreGeneric)) {
        require(afterC.at("afterCommitFailures").get<int>() == 0 && afterC.at("afterCommit").empty(),
                "step 9: v2 generic save omits file ops cleanly with empty afterCommit: " + afterC.dump());
    } else {
        require(afterC.at("afterCommitFailures").get<int>() == 1 && afterC.at("afterCommit").size() == 1 &&
                    afterC.at("afterCommit").at(0).value("step", std::string()) == "file" &&
                    afterC.at("afterCommit").at(0).value("id", std::string()) == personalId,
                "step 9: daemon.status holds one `file` record of the personal timeline: " + afterC.dump());
    }
    std::cout << "step 9 ok" << std::endl;

    close(probe);
    stopDaemon(f.database);
    std::error_code ec;
    fs::remove_all(f.dir, ec);
    fs::remove_all(f.work, ec);
    fs::remove_all(f.scratch, ec);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"two-editors", twoEditors}});
} catch (...) {
    return EXIT_FAILURE;
}
