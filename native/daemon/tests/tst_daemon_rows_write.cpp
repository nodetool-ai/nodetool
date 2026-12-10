// tst_daemon_rows_write (daemon.md section 12, row S7): the row writes of
// rows.write.v1 and the project writes. The golden cases run every step that
// document-services and project-services answer through the C++ store, the
// other cases run the real nodetool-daemon, and the interop case reads the
// rows the daemon wrote with document-services. Run under ASan+UBSan.
#include "daemon_test.h"

#include "row_write_store.h"
#include "store_common.h"

#include <cstdlib>
#include <map>
#include <regex>
#include <string>
#include <utility>
#include <vector>

using namespace dt;

namespace {

namespace server = nodetool::daemon::server;
using Ordered = nlohmann::ordered_json;

Reply write(Client& client, const std::string& method, const Json& body) {
    return okValue(client.call(method, Json::object(), bytes(body.dump())).wait(), method);
}

Json rowOf(const Reply& reply) { return Json::parse(text(reply.payload)); }

Result<Reply> getRow(Client& client, const std::string& kind, const std::string& id) {
    return client.call("rows.get", {{"kind", kind}, {"id", id}}).wait();
}

// rows.get answers null for a row that is missing.
bool missing(Client& client, const std::string& kind, const std::string& id) {
    const auto reply = getRow(client, kind, id);
    return reply.has_value() && text(reply.value().payload) == "null";
}

bool refused(const Result<Reply>& reply, Errc code) { return !reply && reply.error().code == code; }

Result<Reply> tryWrite(Client& client, const std::string& method, const Json& body) {
    return client.call(method, Json::object(), bytes(body.dump())).wait();
}

// A thread and its messages: the rows a chat with no server stores.
void threadsAndMessages() {
    const Fixture f = makeFixture("rows-write-chat");
    auto client = connect(f.database);
    auto reader = connect(f.database);
    auto other = connect(f.database, "2");
    require(client->supports(wire::capability::kRowsWrite), "the daemon advertises rows.write.v1");

    Watch watch;
    watch.attach(*reader, "thread", "");
    require(watch.waitCount(1), "the watcher got its first Resync");
    const std::size_t before = watch.events->size();

    const Json thread = rowOf(write(*client, "threads.create", {{"title", "Daemon chat"}}));
    const std::string threadId = thread.at("id").get<std::string>();
    require(thread.at("title") == "Daemon chat" && thread.at("user_id") == "1", "threads.create answers the stored row: " + thread.dump());
    require(waitFor([&] { watch.receiver->drain(); return watch.events->size() > before; }), "the thread write reached the change feed");
    const auto& event = watch.events->back();
    require(event.id == threadId && event.writerInstance == client->instanceId() && event.projectId == "personal:1",
            "the event names the thread, its project and the writing instance: " + watch.dump());

    // The row input may also be the request params.
    const Json first = rowOf(okValue(
        client->call("messages.create", {{"thread_id", threadId}, {"role", "user"}, {"content", "hello"}}).wait(), "messages.create"));
    const Json second = rowOf(write(*client, "messages.create",
                                    {{"thread_id", threadId}, {"role", "assistant"}, {"content", "hi"}, {"provider", "fake"}, {"model", "m"}}));
    require(first.at("thread_id") == threadId && second.at("role") == "assistant", "messages.create answers the stored rows");
    require(first.at("project_id") == "personal:1", "a message answers the project of its thread: " + first.dump());

    // A second connection reads what the first one wrote.
    const Json read = rowOf(okValue(getRow(*reader, "thread", threadId), "rows.get thread"));
    require(read.at("title") == "Daemon chat", "another connection reads the thread: " + read.dump());
    const Json listed = rowOf(okValue(
        reader->call("rows.list", {{"kind", "message"}, {"query", {{"thread_id", threadId}}}}).wait(), "rows.list message"));
    require(listed.at("messages").size() == 2, "another connection lists both messages: " + listed.dump());
    // Messages written in one millisecond keep the order of their writes. The
    // writes go out before the first answer, as the chat backend sends them.
    std::vector<std::string> written{first.at("id").get<std::string>(), second.at("id").get<std::string>()};
    std::vector<decltype(client->call("", Json::object()))> pending;
    for (int i = 0; i < 40; ++i) {
        const Json body{{"thread_id", threadId}, {"role", "tool"}, {"content", std::to_string(i)}};
        pending.push_back(client->call("messages.create", Json::object(), bytes(body.dump())));
    }
    for (auto& call : pending) written.push_back(rowOf(okValue(std::move(call).wait(), "messages.create")).at("id").get<std::string>());
    const Json ordered = rowOf(okValue(
        reader->call("rows.list", {{"kind", "message"}, {"query", {{"thread_id", threadId}, {"limit", 100}}}}).wait(), "rows.list message"));
    std::vector<std::string> listedIds;
    for (const auto& message : ordered.at("messages")) listedIds.push_back(message.at("id").get<std::string>());
    require(listedIds == written, "the list keeps the order of the writes: " + ordered.dump());

    // A message for a thread of nobody is refused, and so is every write of another user.
    require(refused(tryWrite(*client, "messages.create", {{"thread_id", hex32()}, {"role", "user"}, {"content", "x"}}), Errc::NotFound),
            "a message for a missing thread is not_found");
    require(refused(tryWrite(*other, "threads.update", {{"id", threadId}, {"title", "Stolen"}}), Errc::NotFound),
            "another user cannot rename the thread");
    require(refused(tryWrite(*other, "threads.remove", {{"id", threadId}}), Errc::NotFound), "another user cannot remove the thread");
    require(refused(tryWrite(*client, "threads.create", Json::array()), Errc::Invalid), "a row input that is no object is refused");

    const Json renamed = rowOf(write(*client, "threads.update", {{"id", threadId}, {"title", "Renamed"}}));
    require(renamed.at("title") == "Renamed", "threads.update answers the renamed row");
    (void)write(*client, "threads.remove", {{"id", threadId}});
    require(missing(*reader, "thread", threadId), "the removed thread is gone");
    require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_messages WHERE thread_id = '" + threadId + "'") == "0",
            "threads.remove removes the messages of the thread");
    watch.subscription = {};
    close(other);
    close(reader);
    close(client);
    finish(f);
}

void workflows() {
    const Fixture f = makeFixture("rows-write-workflow");
    auto client = connect(f.database);
    auto other = connect(f.database, "2");
    const Json created = rowOf(write(*client, "workflows.create",
                                     {{"name", "Daemon workflow"}, {"graph", {{"nodes", Json::array()}, {"edges", Json::array()}}}}));
    const std::string id = created.at("id").get<std::string>();
    require(created.at("name") == "Daemon workflow", "workflows.create answers the stored row: " + created.dump());
    require(getRow(*client, "workflow", id).has_value(), "the workflow row reads back");
    require(client->call("documents.load", {{"kind", "workflow"}, {"id", id}}).wait().has_value(), "the workflow loads as a document");
    require(refused(tryWrite(*client, "workflows.create", {{"name", "No graph"}}), Errc::Invalid), "a create with no graph is refused");
    require(refused(tryWrite(*other, "workflows.remove", {{"id", id}}), Errc::NotFound), "another user cannot remove the workflow");
    (void)write(*client, "workflows.remove", {{"id", id}});
    require(missing(*client, "workflow", id), "the removed workflow is gone");
    require(refused(tryWrite(*client, "workflows.remove", {{"id", id}}), Errc::NotFound), "a second remove is not_found");
    close(other);
    close(client);
    finish(f);
}

void entities() {
    const Fixture f = makeFixture("rows-write-entity");
    auto client = connect(f.database);
    auto other = connect(f.database, "2");
    const std::string assetId = f.users.at("1").at("assetId").get<std::string>();
    const Json upsert = rowOf(write(*client, "entities.upsert",
                                    {{"kind", "prop"}, {"name", "Cube"}, {"descriptor", "a red cube"}, {"imageAssetId", assetId}}));
    require(upsert.at("created") == true && upsert.at("entity").at("id") == assetId, "entities.upsert marks the image: " + upsert.dump());
    const Json asset = rowOf(okValue(getRow(*client, "asset", assetId), "rows.get asset"));
    require(asset.at("metadata").at("nodetool_entity").at("name") == "Cube", "the asset row carries the marker: " + asset.dump());

    require(refused(tryWrite(*other, "entities.update", {{"id", assetId}, {"name", "Theirs"}}), Errc::NotFound),
            "another user cannot change the entity");
    require(refused(tryWrite(*client, "entities.upsert",
                            {{"kind", "vehicle"}, {"name", "Car"}, {"descriptor", "d"}, {"imageAssetId", assetId}}), Errc::Invalid),
            "an unknown entity kind is refused");
    const Json updated = rowOf(write(*client, "entities.update", {{"id", assetId}, {"descriptor", "a blue cube"}}));
    require(updated.at("descriptor") == "a blue cube" && updated.at("name") == "Cube", "entities.update answers the entity: " + updated.dump());

    (void)write(*client, "entities.remove", {{"id", assetId}});
    const Json after = rowOf(okValue(getRow(*client, "asset", assetId), "rows.get asset"));
    require(!after.at("metadata").is_object() || !after.at("metadata").contains("nodetool_entity"),
            "entities.remove keeps the asset and drops the marker: " + after.dump());
    require(refused(tryWrite(*client, "entities.remove", {{"id", assetId}}), Errc::NotFound), "a second remove is not_found");
    close(other);
    close(client);
    finish(f);
}

// A write whose answer is above the payload limit is refused with too_large
// before its commit, so no refusal follows a stored write (4.2). The row input
// travels in params, which the header bound of 1 MiB admits.
void replyBound() {
    const Fixture f = makeFixture("rows-write-bound");
    auto client = connect(f.database, "1", {"--max-payload-bytes", "65536"});
    Raw raw = Raw::open(f.database);
    const std::string big(70000, 'x');
    const auto tooLarge = [&](const std::string& method, const Json& params) {
        const wire::Response reply = raw.response(raw.request(method, params));
        const bool refusal = refusedWith(reply, wire::ErrorCode::TooLarge) && reply.error->data.value("limit", Json()) == 65536;
        require(refusal, method + " with an answer above the limit is too_large: " + (reply.ok() ? std::string("ok") : reply.error->message));
    };
    const auto count = [&](const std::string& query) { return sqlText(f.database, "SELECT COUNT(*) FROM " + query); };

    const std::string threads = count("nodetool_threads");
    tooLarge("threads.create", {{"title", big}});
    require(count("nodetool_threads") == threads, "the refused threads.create stores no thread");
    const std::string threadId = rowOf(write(*client, "threads.create", {{"title", "Small"}})).at("id");
    tooLarge("threads.update", {{"id", threadId}, {"title", big}});
    require(sqlText(f.database, "SELECT title FROM nodetool_threads WHERE id = '" + threadId + "'") == "Small",
            "the refused threads.update keeps the title");
    tooLarge("messages.create", {{"thread_id", threadId}, {"role", "user"}, {"content", big}});
    require(count("nodetool_messages WHERE thread_id = '" + threadId + "'") == "0", "the refused messages.create stores no message");

    const Json graph = {{"nodes", Json::array()}, {"edges", Json::array()}};
    tooLarge("workflows.create", {{"name", "Big"}, {"description", big}, {"graph", graph}});
    require(count("nodetool_workflows WHERE name = 'Big'") == "0", "the refused workflows.create stores no workflow");
    // The room kept for the file state still admits a small workflow under this limit.
    (void)write(*client, "workflows.create", {{"name", "Small"}, {"graph", graph}});

    const std::string assetId = f.users.at("1").at("assetId").get<std::string>();
    const auto metadata = [&] { return sqlText(f.database, "SELECT metadata FROM nodetool_assets WHERE id = '" + assetId + "'"); };
    const std::string plain = metadata();
    tooLarge("entities.upsert", {{"kind", "prop"}, {"name", "Cube"}, {"descriptor", "d"}, {"imageAssetId", assetId}, {"description", big}});
    require(metadata() == plain, "the refused entities.upsert keeps the asset's metadata");
    (void)write(*client, "entities.upsert", {{"kind", "prop"}, {"name", "Cube"}, {"descriptor", "d"}, {"imageAssetId", assetId}});
    const std::string marked = metadata();
    tooLarge("entities.update", {{"id", assetId}, {"description", big}});
    require(metadata() == marked, "the refused entities.update keeps the asset's metadata");

    const fs::path location = f.work / "made";
    fs::create_directories(location);
    const std::string projectId =
        rowOf(okValue(client->call("projects.create", {{"name", "Spot"}, {"location", location.string()}}).wait(), "projects.create")).at("id");
    // A name above the limit of projects.update, stored outside the daemon, makes the answer large.
    sql(f.database, "UPDATE projects SET name = '" + big + "' WHERE id = '" + projectId + "'");
    const std::string kind = sqlText(f.database, "SELECT kind FROM projects WHERE id = '" + projectId + "'");
    tooLarge("projects.update", {{"id", projectId}, {"patch", {{"kind", kind + "-changed"}}}});
    require(sqlText(f.database, "SELECT kind FROM projects WHERE id = '" + projectId + "'") == kind, "the refused projects.update keeps the kind");
    close(client);
    finish(f);
}

// ---- the golden cases --------------------------------------------------------

// The ids, the folder and the home of one seeded database.
struct Seeded {
    std::map<std::string, std::string> marks;
    std::string root;
    std::string home;
};

void replaceAll(std::string& text, const std::string& from, const std::string& to) {
    if (from.empty()) return;
    for (std::size_t at = text.find(from); at != std::string::npos; at = text.find(from, at + to.size())) text.replace(at, from.size(), to);
}

// The rules of `masked` of make-row-writes-fixtures.mjs: the ids of this run as their marks, every other
// generated id as "@hex", every time as "@time", every path under the folder of the run as "@root".
Json masked(const Json& value, const Seeded& seeded) {
    std::string text = value.dump();
    // JSON escapes Windows backslashes as "\\"; normalize rooted paths to forward slashes for cross-platform golden match.
    std::string escapedRoot = seeded.root;
    replaceAll(escapedRoot, "\\", "\\\\");
    replaceAll(text, escapedRoot, "@root");
    replaceAll(text, seeded.root, "@root");
    replaceAll(text, "@root\\\\", "@root/");
    for (std::size_t at = text.find("@root/"); at != std::string::npos; at = text.find("@root/", at + 6)) {
        const std::size_t end = text.find('"', at);
        if (end == std::string::npos) break;
        std::string segment = text.substr(at, end - at);
        replaceAll(segment, "\\\\", "/");
        text.replace(at, end - at, segment);
    }
    std::vector<std::pair<std::string, std::string>> byLength(seeded.marks.begin(), seeded.marks.end());
    std::stable_sort(byLength.begin(), byLength.end(), [](const auto& a, const auto& b) { return a.second.size() > b.second.size(); });
    for (const auto& [mark, id] : byLength) replaceAll(text, id, mark);
    // std::regex has no lookbehind: a longer run of hex digits is kept whole by the alternation.
    {
        static const std::regex hex("[0-9a-f]+");
        std::string out;
        auto last = text.cbegin();
        for (std::sregex_iterator it(text.cbegin(), text.cend(), hex), end; it != end; ++it) {
            out.append(last, (*it)[0].first);
            out += it->length() == 32 ? std::string("@hex") : it->str();
            last = (*it)[0].second;
        }
        out.append(last, text.cend());
        text = std::move(out);
    }
    text = std::regex_replace(text, std::regex(R"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)"), "@time");
    text = std::regex_replace(text, std::regex(R"(-\d{8}-\d{6}(?=[/"\\]))"), "-@stamp");
    // The trash of the system, or the folder beside the projects where the system has none.
    replaceAll(text, "@root/home/.Trash/", "@trash/");
    replaceAll(text, "@root/home/.local/share/Trash/files/", "@trash/");
    text = std::regex_replace(text, std::regex(R"(@root/projects/\.trash/([^"/]+)-@stamp)"), "@trash/$1");
    replaceAll(text, R"("action":"moved_aside")", R"("action":"trashed")");
    return Json::parse(text);
}

// `resolve` of the script: "@{name.field}" is a field of a saved reply, "@mark" a seeded id, ":12" its short form.
std::string resolvedText(const std::string& value, const Seeded& seeded, const std::map<std::string, Json>& saved) {
    std::string out;
    static const std::regex reference(R"(@\{(\w+)\.(\w+)(?::(\d+))?\}|(@\w+)(?::(\d+))?)");
    auto last = value.cbegin();
    for (std::sregex_iterator it(value.cbegin(), value.cend(), reference), end; it != end; ++it) {
        const std::smatch& m = *it;
        out.append(last, m[0].first);
        last = m[0].second;
        std::string text;
        std::string cut;
        if (m[1].matched) {
            const auto reply = saved.find(m[1]);
            if (reply != saved.end() && reply->second.contains(m[2].str()) && reply->second[m[2].str()].is_string()) text = reply->second[m[2].str()];
            cut = m[3];
        } else {
            const auto mark = seeded.marks.find(m[4]);
            if (mark == seeded.marks.end()) {
                out += m[0];
                continue;
            }
            text = mark->second;
            cut = m[5];
        }
        out += cut.empty() ? text : text.substr(0, static_cast<std::size_t>(std::stoul(cut)));
    }
    out.append(last, value.cend());
    return out;
}

// The input keeps the key order of the file: a stored JSON column keeps the order its writer sent.
Ordered resolved(const Ordered& value, const Seeded& seeded, const std::map<std::string, Json>& saved) {
    if (value.is_string()) return resolvedText(value.get<std::string>(), seeded, saved);
    if (value.is_array()) {
        Ordered out = Ordered::array();
        for (const auto& item : value) out.push_back(resolved(item, seeded, saved));
        return out;
    }
    if (value.is_object()) {
        Ordered out = Ordered::object();
        for (const auto& [key, item] : value.items()) out[key] = resolved(item, seeded, saved);
        return out;
    }
    return value;
}

const std::map<std::string, std::vector<std::string>>& goldenTables() {
    static const std::map<std::string, std::vector<std::string>> tables{
        {"nodetool_threads", {"id", "user_id", "project_id", "workflow_id", "title", "kind"}},
        {"nodetool_messages", {"id", "user_id", "thread_id", "role", "name", "content", "tool_calls", "tool_call_id", "provider", "model",
                               "workflow_id", "cost", "agent_mode", "branch_id"}},
        {"nodetool_memories", {"user_id", "thread_id", "content"}},
        {"nodetool_workflows", {"id", "user_id", "project_id", "name", "tool_name", "package_name", "path", "tags", "description", "thumbnail",
                                "thumbnail_url", "access", "graph", "settings", "run_mode", "workspace_id", "html_app", "app_doc"}},
        {"nodetool_assets", {"id", "user_id", "project_id", "name", "content_type", "workspace_path", "metadata"}},
        {"projects", {"id", "user_id", "name", "kind", "workspace_id", "archived_at"}},
        {"nodetool_workspaces", {"user_id", "project_id", "name", "origin"}},
        {"timeline_sequences", {"id", "user_id", "project_id", "name"}},
        {"nodetool_jobs", {"id", "user_id", "project_id", "status"}},
        {"text_document_versions", {"id", "asset_id"}},
        {"nodetool_predictions", {"id", "project_id"}},
        {"nodetool_generation_attempts", {"id", "generation_id"}},
    };
    return tables;
}

// The rows of `rows` in one order on both sides: the script sorts by its own text of a row.
std::vector<std::string> sortedRows(const Json& rows) {
    std::vector<std::string> out;
    for (const auto& row : rows) out.push_back(row.dump());
    std::sort(out.begin(), out.end());
    return out;
}

std::string joined(const std::vector<std::string>& lines) {
    std::string out;
    for (const auto& line : lines) out += line + "\n";
    return out;
}

wire::ErrorCode codeOf(const std::string& module) {
    if (module == "Invalid") return wire::ErrorCode::Validation;
    if (module == "NotFound") return wire::ErrorCode::NotFound;
    if (module == "NotGranted") return wire::ErrorCode::GrantDenied;
    return wire::ErrorCode::Internal;
}

// Every step of fixtures/native-store/row-writes.json through the C++ store, then the stored rows.
void golden() {
    const fs::path dir = freshDir("rows-write-golden");
    const fs::path work = freshDir("rows-write-golden-work");
    const fs::path database = dir / "nodetool.sqlite3";
    const fs::path out = dir / "seed.json";
    require(runProcess({NODETOOL_DAEMON_NODE, NODETOOL_ROW_WRITES_SCRIPT, "--seed", database.string(), work.string()}, out) == 0,
            "the seed script failed");
    const Json seed = Json::parse(readFile(out));
    Seeded seeded;
    seeded.marks = seed.at("marks").get<std::map<std::string, std::string>>();
    seeded.root = seed.at("root");
    seeded.home = seed.at("home");
    // The trash of a removed project folder is under the home of the run, as it is for the script.
    setEnv("HOME", seeded.home);
    setEnv("PROJECTS_DIR", (fs::path(seeded.root) / "projects").string());
    unsetEnv("XDG_DATA_HOME");

    std::string error;
    server::store::Db db = server::store::openDb(database, false, &error);
    require(db != nullptr, "open: " + error);
    const Ordered file = Ordered::parse(readFile(NODETOOL_ROW_WRITES_FILE));
    std::size_t steps = 0;
    std::size_t refusals = 0;
    for (const auto& scenario : file.at("scenarios")) {
        std::map<std::string, Json> saved;
        std::size_t index = 0;
        for (const auto& step : scenario.at("steps")) {
            const std::string method = step.at("method");
            const std::string where = scenario.at("name").get<std::string>() + "#" + std::to_string(index++) + " " + method;
            const Ordered input = resolved(step.at("input"), seeded, saved);
            const server::RowWriteOutcome outcome =
                server::rowwrites::run(db.get(), database, {method, step.value("user", std::string("1")), input.dump()});
            const Json expect = Json::parse(step.at("expect").dump());
            ++steps;
            if (expect.contains("error")) {
                ++refusals;
                require(outcome.error.has_value(), where + ": the store answered, TypeScript refuses with " + expect.at("error").dump());
                const Json& refusal = expect.at("error");
                require(outcome.error->code == codeOf(refusal.at("code")),
                        where + ": the code of " + outcome.error->message + " is not " + refusal.at("code").dump());
                if (refusal.contains("message")) {
                    const Json message = masked(Json(outcome.error->message), seeded);
                    require(message == refusal.at("message"), where + ": the message " + message.dump() + " is not " + refusal.at("message").dump());
                }
                continue;
            }
            require(!outcome.error.has_value(), where + ": refused with " + (outcome.error ? outcome.error->message : std::string()));
            const Json reply = Json::parse(outcome.payload.empty() ? outcome.result : outcome.payload);
            if (step.contains("save")) saved[step.at("save").get<std::string>()] = reply;
            Json answered = masked(reply, seeded);
            if (method == "projects.update") {
                // nativeDiffers: the daemon answers the whole project row. The fields TypeScript answers are equal.
                Json fields = Json::object();
                for (const auto& [key, value] : expect.at("reply").items()) fields[key] = answered.contains(key) ? answered[key] : Json("missing");
                answered = std::move(fields);
            }
            Json expected = expect.at("reply");
            if (method == "workflows.create") {
                // nativeDiffers: the daemon answers the row after the project file is written.
                for (const char* key : {"file_path", "file_hash", "file_error"}) {
                    answered.erase(key);
                    expected.erase(key);
                }
            }
            require(answered == expected, where + ":\n  store      " + answered.dump() + "\n  TypeScript " + expected.dump());
        }
    }
    require(steps > 100 && refusals > 40, "the case ran the steps of the file, " + std::to_string(steps) + " with " + std::to_string(refusals) + " refusals");

    // The stored rows of every table the writes touch.
    const Json tables = Json::parse(file.at("tables").dump());
    for (const auto& [table, columns] : goldenTables()) {
        std::string list;
        for (const auto& column : columns) list += (list.empty() ? "" : ", ") + column;
        server::savesql::Statement query(db.get(), "SELECT " + list + " FROM " + table);
        Json rows = Json::array();
        while (query.row()) {
            Json row = Json::object();
            for (const auto& [column, cell] : query.all()) row[column] = server::store::cellJson(cell);
            rows.push_back(masked(row, seeded));
        }
        require(!query.failed(), "the read of " + table);
        const auto mine = sortedRows(rows);
        const auto theirs = sortedRows(tables.at(table));
        require(mine == theirs, table + " differs:\n store:\n" + joined(mine) + " TypeScript:\n" + joined(theirs));
    }
    {
        server::savesql::Statement query(db.get(), "SELECT id FROM projects WHERE deleted_at IS NOT NULL");
        Json ids = Json::array();
        while (query.row()) ids.push_back(masked(Json(server::savesql::textOf(query.all(), "id")), seeded));
        require(sortedRows(ids) == sortedRows(tables.at("deletedProjects")), "the tombstones differ: " + ids.dump());
    }
    // The folders: the one NodeTool made is in the trash, and a folder the user brought keeps its files.
    const fs::path root = seeded.root;
    require(!fs::exists(root / "project-created") && fs::exists(root / "project-adopted" / "notes.txt") &&
            !fs::exists(root / "project-adopted" / ".nodetool") && fs::exists(root / "project-unmarked" / "notes.txt") &&
            fs::exists(root / "project-a" / ".nodetool" / "project.json"), "the folders of the removed projects");
    // D1 (nativeDiffers): no reference set of a removed workflow or project is left.
    {
        server::savesql::Statement orphans(db.get(), "SELECT count(*) AS n FROM nodetool_document_ref_sets WHERE document_type = 'workflow' AND "
                                                     "document_id NOT IN (SELECT id FROM nodetool_workflows)");
        require(orphans.row() && server::savesql::integerOf(orphans.all(), "n") == 0, "no reference set outlives its workflow");
    }
    std::cout << "golden: " << steps << " steps, " << refusals << " refusals" << std::endl;
    db.reset();
    std::error_code ec;
    fs::remove_all(dir, ec);
    fs::remove_all(work, ec);
}

// projects.remove names every row it deletes: no row is left to a cascade of a foreign key,
// which runs only on a connection with `PRAGMA foreign_keys` on.
void projectRemoveWithoutForeignKeys() {
    const fs::path dir = freshDir("rows-write-no-fk");
    const fs::path work = freshDir("rows-write-no-fk-work");
    const fs::path database = dir / "nodetool.sqlite3";
    const fs::path out = dir / "seed.json";
    require(runProcess({NODETOOL_DAEMON_NODE, NODETOOL_ROW_WRITES_SCRIPT, "--seed", database.string(), work.string()}, out) == 0,
            "the seed script failed");
    const Json seed = Json::parse(readFile(out));
    setEnv("HOME", seed.at("home").get<std::string>());
    unsetEnv("XDG_DATA_HOME");
    std::string error;
    server::store::Db db = server::store::openDb(database, false, &error);
    require(db != nullptr, "open: " + error);
    require(server::savesql::exec(db.get(), "PRAGMA foreign_keys = OFF"), "the pragma");
    const auto count = [&](const std::string& sql) {
        server::savesql::Statement query(db.get(), "SELECT count(*) AS n FROM " + sql);
        require(query.row(), "the count of " + sql);
        return server::savesql::integerOf(query.all(), "n");
    };
    const std::string project = seed.at("marks").at("@created");
    const std::string asset = seed.at("marks").at("@createdAsset");
    require(count("text_document_versions WHERE asset_id = '" + asset + "'") == 1 &&
            count("nodetool_generation_attempts WHERE generation_id = 'generation-goes'") == 1, "the seed has the rows of the project");
    const auto outcome = server::rowwrites::run(db.get(), database, {"projects.remove", "1", Json{{"id", project}}.dump()});
    require(!outcome.error.has_value(), "projects.remove: " + (outcome.error ? outcome.error->message : std::string()));
    require(count("nodetool_assets WHERE id = '" + asset + "'") == 0, "the asset of the project is gone");
    require(count("text_document_versions WHERE asset_id = '" + asset + "'") == 0, "no text version of a removed asset is left");
    require(count("nodetool_generation_attempts WHERE generation_id = 'generation-goes'") == 0, "no attempt of a removed generation is left");
    require(count("text_document_versions") == 1 && count("nodetool_generation_attempts") == 1, "the rows of the other projects stay");
    db.reset();
    std::error_code ec;
    fs::remove_all(dir, ec);
    fs::remove_all(work, ec);
}

// ---- the project writes through the daemon -------------------------------------

Json resultOf(const Reply& reply) { return reply.result; }

void projects() {
    const Fixture f = makeFixture("rows-write-projects");
    // The daemon inherits the home, so a trashed folder stays under the folders of the case.
    const fs::path home = f.work / "home";
    fs::create_directories(home / ".Trash");
    setEnv("HOME", home.string());
    setEnv("PROJECTS_DIR", (f.work / "projects").string());
    unsetEnv("XDG_DATA_HOME");
    auto client = connect(f.database);
    auto other = connect(f.database, "2");
    const fs::path location = f.work / "made";
    fs::create_directories(location);
    const Json made = rowOf(okValue(client->call("projects.create", {{"name", "Made here"}, {"location", location.string()}}).wait(), "projects.create"));
    const std::string id = made.at("id");
    const fs::path folder = sqlText(f.database, "SELECT w.path FROM nodetool_workspaces w JOIN projects p ON p.workspace_id = w.id WHERE p.id = '" + id + "'");
    require(fs::exists(folder / ".nodetool" / "created.json"), "the project has the folder NodeTool made");

    Watch watch;
    watch.attach(*client, "project", id);
    require(watch.waitCount(1), "the watcher got its first Resync");
    const std::size_t before = watch.events->size();
    const Json renamed = rowOf(okValue(client->call("projects.update", {{"id", id}, {"patch", {{"name", "Renamed"}, {"kind", "spot"}}}}).wait(),
                                       "projects.update"));
    require(renamed.at("name") == "Renamed" && renamed.at("kind") == "spot" && renamed.at("id") == id, "projects.update answers the row: " + renamed.dump());
    require(waitFor([&] { watch.receiver->drain(); return watch.events->size() > before; }), "the project write reached the change feed");
    require(watch.events->back().id == id && watch.events->back().projectId == id && watch.events->back().writerInstance == client->instanceId(),
            "the event names the project and the writing instance: " + watch.dump());
    const Json read = rowOf(okValue(getRow(*client, "project", id), "rows.get project"));
    require(read.at("name") == "Renamed", "a read answers the renamed project: " + read.dump());

    require(refused(client->call("projects.update", {{"id", id}, {"patch", Json::object()}}).wait(), Errc::Invalid), "an empty patch is refused");
    require(refused(client->call("projects.update", {{"id", id}, {"patch", {{"kind", "personal"}}}}).wait(), Errc::NotFound),
            "no project takes the Personal kind");
    require(refused(other->call("projects.update", {{"id", id}, {"patch", {{"name", "Theirs"}}}}).wait(), Errc::NotFound),
            "another user cannot rename the project");
    require(refused(other->call("projects.remove", {{"id", id}}).wait(), Errc::NotFound), "another user cannot remove the project");
    // A thread in the Personal project makes its row.
    (void)write(*client, "threads.create", {{"title", "Mine"}, {"project_id", "personal:1"}});
    require(refused(client->call("projects.remove", {{"id", "personal:1"}}).wait(), Errc::Invalid), "Personal cannot be removed");
    require(refused(client->call("projects.remove", {{"id", hex32()}}).wait(), Errc::NotFound), "a missing project is not_found");

    // The rows of the project go with it, and the rows of another project stay.
    const Json thread = rowOf(write(*client, "threads.create", {{"title", "Goes"}, {"project_id", id}}));
    const std::string threadId = thread.at("id");
    (void)write(*client, "messages.create", {{"thread_id", threadId}, {"role", "user"}, {"content", "goes"}});
    const Json kept = rowOf(write(*client, "threads.create", {{"title", "Stays"}}));
    const Json removed = resultOf(okValue(client->call("projects.remove", {{"id", id}}).wait(), "projects.remove"));
    require(removed.at("ok") == true && (removed.at("folder").at("action") == "trashed" || removed.at("folder").at("action") == "moved_aside"),
            "projects.remove answers what became of the folder: " + removed.dump());
    const fs::path trashed = removed.at("folder").at("path").get<std::string>();
    require(!fs::exists(folder) && fs::exists(trashed / ".nodetool" / "created.json") && trashed.string().starts_with(f.work.string()),
            "the folder NodeTool made is in the trash of the case: " + trashed.string());
    require(sqlText(f.database, "SELECT count(*) FROM nodetool_threads WHERE id = '" + threadId + "'") == "0" &&
            sqlText(f.database, "SELECT count(*) FROM nodetool_messages WHERE thread_id = '" + threadId + "'") == "0" &&
            sqlText(f.database, "SELECT count(*) FROM nodetool_workspaces WHERE project_id = '" + id + "'") == "0",
            "the rows of the project are gone");
    require(sqlText(f.database, "SELECT count(*) FROM projects WHERE id = '" + id + "' AND deleted_at IS NOT NULL") == "1",
            "the project row stays as a tombstone");
    require(!missing(*client, "thread", kept.at("id")), "a thread of another project stays");
    require(refused(tryWrite(*client, "threads.create", {{"title", "Late"}, {"project_id", id}}), Errc::NotFound),
            "a removed project takes no new row");
    watch.subscription = {};
    close(other);
    close(client);
    finish(f);
}

// A project list on a new data folder answers the owner's Personal project, as
// projects.list of the server does (Project.ensurePersonal). No later list,
// in this daemon or the next one, makes a second one.
void personalProjectOnList() {
    const fs::path dir = freshDir("rows-write-personal");
    const fs::path database = dir / "nodetool.sqlite3";
    const auto listProjects = [](Client& client) {
        const Reply reply = okValue(client.call("rows.list", {{"kind", "project"}, {"query", Json::object()}}).wait(), "rows.list project");
        return Json::parse(text(reply.payload));
    };
    std::string createdAt;
    {
        auto client = connect(database);
        Watch watch;
        watch.attach(*client, "project", "");
        require(watch.waitCount(1), "the watcher got its first Resync");
        const std::size_t before = watch.events->size();
        require(sqlText(database, "SELECT count(*) FROM projects") == "0", "the new database has no project");

        const Json first = listProjects(*client);
        require(first.is_array() && first.size() == 1, "the first list answers one project: " + first.dump());
        const Json& row = first[0];
        require(row.at("id") == "personal:1" && row.at("user_id") == "1" && row.at("name") == "Personal" && row.at("kind") == "personal",
                "the project is the Personal project of Project.ensurePersonal: " + row.dump());
        require(row.at("archived_at").is_null() && row.at("deleted_at").is_null() && row.at("thread_id").is_null() &&
                    row.at("workspace_id").is_null() && row.at("created_at").is_string() && row.at("created_at") == row.at("updated_at"),
                "the row has the fields Project.insertNew writes: " + row.dump());
        createdAt = row.at("created_at").get<std::string>();
        require(watch.waitCount(before + 1), "the new row reached the change feed");
        const auto& event = watch.events->back();
        require(event.kind == "project" && event.id == "personal:1" && event.projectId == "personal:1" && event.change == wire::Change::Created &&
                    event.writerInstance == client->instanceId(),
                "the event names the Personal project and the listing instance: " + watch.dump());

        require(listProjects(*client) == first, "a second list answers the same project");
        require(watch.settle() == before + 1, "a second list gives no event: " + watch.dump());
        watch.subscription = {};
        close(client);
    }
    stopDaemon(database);
    {
        // The next daemon finds the row, and its first list makes no second one.
        auto client = connect(database);
        const Json again = listProjects(*client);
        require(again.size() == 1 && again[0].at("id") == "personal:1" && again[0].at("created_at") == createdAt,
                "the next daemon answers the same Personal project: " + again.dump());
        close(client);
    }
    stopDaemon(database);
    require(sqlText(database, "SELECT count(*) FROM projects WHERE user_id = '1'") == "1", "the owner has one project row");
    std::error_code ec;
    fs::remove_all(dir, ec);
}

// The daemon writes, document-services reads under node.
void interop() {
    const Fixture f = makeFixture("rows-write-interop");
    const fs::path home = f.work / "home";
    fs::create_directories(home / ".Trash");
    setEnv("HOME", home.string());
    setEnv("PROJECTS_DIR", (f.work / "projects").string());
    unsetEnv("XDG_DATA_HOME");
    const std::string assetId = f.users.at("1").at("assetId").get<std::string>();
    std::string threadId;
    std::string workflowId;
    std::string projectId;
    std::string removedId;
    {
        auto client = connect(f.database);
        threadId = rowOf(write(*client, "threads.create", {{"title", "From the daemon"}})).at("id");
        (void)write(*client, "messages.create", {{"thread_id", threadId}, {"role", "user"}, {"content", {{"b", 1}, {"a", "text"}}}});
        (void)write(*client, "messages.create", {{"thread_id", threadId}, {"role", "assistant"}, {"content", "answer"},
                                                 {"tool_calls", Json::array({{{"id", "c1"}}})}});
        workflowId = rowOf(write(*client, "workflows.create",
                                 {{"name", "From the daemon"}, {"graph", {{"nodes", Json::array()}, {"edges", Json::array()}}}})).at("id");
        (void)write(*client, "entities.upsert", {{"kind", "prop"}, {"name", "Cube"}, {"descriptor", "a cube"}, {"imageAssetId", assetId},
                                                 {"tags", {"x"}}, {"source", {{"key", "sku"}}}});
        const fs::path location = f.work / "made";
        fs::create_directories(location);
        projectId = rowOf(okValue(client->call("projects.create", {{"name", "Kept"}, {"location", location.string()}}).wait(), "create")).at("id");
        (void)okValue(client->call("projects.update", {{"id", projectId}, {"patch", {{"name", "Renamed by the daemon"}}}}).wait(), "update");
        removedId = rowOf(okValue(client->call("projects.create", {{"name", "Gone"}, {"location", location.string()}}).wait(), "create")).at("id");
        (void)write(*client, "threads.create", {{"title", "Goes"}, {"project_id", removedId}});
        (void)okValue(client->call("projects.remove", {{"id", removedId}}).wait(), "remove");
        close(client);
    }
    stopDaemon(f.database);
    const fs::path out = f.dir / "interop.json";
    const Json request = {{"userId", "1"}, {"threadId", threadId}, {"workflowId", workflowId}, {"entityId", assetId},
                          {"projectId", projectId}, {"removedProjectId", removedId}};
    require(runProcess({NODETOOL_DAEMON_NODE, NODETOOL_ROW_WRITES_SCRIPT, "--interop", f.database.string(), request.dump()}, out) == 0,
            "the interop script failed");
    const Json read = Json::parse(readFile(out));
    require(read.at("ok") == true, "document-services reads the rows of the daemon: " + read.dump());
    require(read.at("thread").at("title") == "From the daemon" && read.at("thread").at("project_id") == "personal:1",
            "the thread: " + read.at("thread").dump());
    require(read.at("messages").size() == 2, "both messages: " + read.at("messages").dump());
    bool object = false;
    bool answer = false;
    for (const auto& message : read.at("messages")) {
        object = object || (message.at("content").is_object() && message.at("content").at("a") == "text");
        answer = answer || message.at("content") == "answer";
    }
    require(object && answer, "the content of the messages: " + read.at("messages").dump());
    require(read.at("workflow") == "From the daemon", "the workflow: " + read.dump());
    require(read.at("entity").at("name") == "Cube" && read.at("entity").at("source").at("key") == "sku" && read.at("listed") == true,
            "the entity: " + read.at("entity").dump());
    require(read.at("project") == "Renamed by the daemon" && read.at("removedProject") == false && read.at("removedThreads") == 0,
            "the projects: " + read.dump());
    finish(f);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {
        {"threads-and-messages", threadsAndMessages},
        {"workflows", workflows},
        {"entities", entities},
        {"reply-bound", replyBound},
        {"golden", golden},
        {"project-remove-without-foreign-keys", projectRemoveWithoutForeignKeys},
        {"projects", projects},
        {"personal-project-on-list", personalProjectOnList},
        {"interop", interop},
    });
} catch (...) {
    return EXIT_FAILURE;
}
