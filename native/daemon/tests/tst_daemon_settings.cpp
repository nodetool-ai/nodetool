// settings.v1 in the daemon (daemon.md 7.3): every golden case that
// settings-module.ts answers, run on the C++ store, and the methods on the
// wire: the events of a write, the refusal of a host key, a payload that is not JSON.
#include "daemon_test.h"

#include "save_json.h"
#include "settings_store.h"
#include "store_common.h"

#include <algorithm>
#include <memory>
#include <regex>
#include <set>

namespace {

using namespace dt;
namespace server = nodetool::daemon::server;
using server::SettingsOutcome;
using server::SettingsRequest;
using Ordered = server::savejson::Ordered;
using wire::ErrorCode;

constexpr const char* kRulesKey = "tool_permissions.always_allow";

// The wire code of a guest code, as the daemon mapped the write lane's refusals.
ErrorCode codeOf(const std::string& code) {
    if (code == "Invalid") return ErrorCode::Validation;
    if (code == "Unauthorized") return ErrorCode::Unauthorized;
    if (code == "NotFound") return ErrorCode::NotFound;
    require(code == "Internal", "a guest code the suite does not map: " + code);
    return ErrorCode::Internal;
}

std::string why(const SettingsOutcome& outcome) {
    return outcome.error ? std::string(wire::toString(outcome.error->code)) + ": " + outcome.error->message : "ok " + outcome.payload;
}

// The stored rows of a case, in place of every row of the table.
void storeRows(sqlite3* db, const Ordered& stored) {
    require(server::savesql::exec(db, "DELETE FROM nodetool_settings"), "clear nodetool_settings");
    for (const auto& row : stored) {
        server::store::Statement insert(db,
            "INSERT INTO nodetool_settings (id, user_id, key, value, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
        for (const char* column : {"id", "user_id", "key", "value", "description", "created_at", "updated_at"}) {
            const auto& value = row.at(column);
            if (value.is_null()) insert.cell(nullptr);
            else insert.text(value.get<std::string>());
        }
        require(insert.done(), "insert a stored row: " + std::string(sqlite3_errmsg(db)));
    }
}

// The rows after a case, as the golden file shows them. Every row has a 32-hex id.
Json endRows(sqlite3* db, const Ordered& stored, const std::string& storedAt) {
    static const std::regex kId("[0-9a-f]{32}");
    Json out = Json::array();
    server::store::Statement query(db, "SELECT * FROM nodetool_settings ORDER BY user_id, key");
    while (query.row()) {
        const auto row = query.all();
        const std::string user = server::savesql::textOf(row, "user_id");
        const std::string key = server::savesql::textOf(row, "key");
        const std::string id = server::savesql::textOf(row, "id");
        require(std::regex_match(id, kId), "the row of " + key + " has the id " + id);
        bool kept = false;
        for (const auto& before : stored) {
            if (before.at("user_id") == user && before.at("key") == key) {
                kept = before.at("id") == id && before.at("created_at") == server::savesql::textOf(row, "created_at");
            }
        }
        const auto description = server::savesql::optionalText(row, "description");
        out.push_back({{"user_id", user}, {"key", key}, {"value", server::savesql::textOf(row, "value")},
                       {"description", description ? Json(*description) : Json(nullptr)}, {"kept", kept},
                       {"touched", server::savesql::textOf(row, "updated_at") != storedAt}});
    }
    require(!query.failed(), "read the rows: " + std::string(sqlite3_errmsg(db)));
    return out;
}

// The events a write of the request publishes: one for each key of an update
// or a delete, in byte order, and one for every setToolRule.
std::vector<std::string> expectedEvents(const SettingsRequest& request) {
    std::vector<std::string> ids;
    if (request.method == "settings.setToolRule") ids.emplace_back(kRulesKey);
    if (request.method == "settings.update") {
        // Json sorts its keys by bytes, as the store orders the events.
        const Json input = Json::parse(request.input);
        for (const auto& [key, value] : input.at("settings").items()) ids.push_back(key);
    }
    if (request.method == "settings.delete") {
        // A key named twice is one event.
        std::set<std::string> keys;
        const Json input = Json::parse(request.input);
        for (const auto& key : input.at("keys")) keys.insert(key.get<std::string>());
        ids.assign(keys.begin(), keys.end());
    }
    return ids;
}

void checkStep(const SettingsOutcome& outcome, const Ordered& expect, const SettingsRequest& request, const std::string& where) {
    if (expect.contains("error")) {
        const auto& error = expect.at("error");
        if (!outcome.error) {
            require(false, where + ": expected a refusal, got " + why(outcome));
            return;
        }
        const wire::WireError& refusal = *outcome.error;
        require(refusal.code == codeOf(error.at("code").get<std::string>()), where + ": the code " + why(outcome));
        require(refusal.message == error.at("message").get<std::string>(), where + ": the message " + why(outcome));
        const Json data = error.contains("data") ? Json(error.at("data")) : Json(nullptr);
        require(refusal.data == data, where + ": the data " + refusal.data.dump());
        require(outcome.events.empty(), where + ": a refusal publishes nothing");
        return;
    }
    require(!outcome.error.has_value(), where + ": refused: " + why(outcome));
    // The reply is the text JSON.stringify writes, byte for byte.
    const std::string body = server::savejson::stringify(expect.at("body"));
    require(outcome.payload == body, where + ": the body differs: " + outcome.payload.substr(0, 400) + " | " + body.substr(0, 400));
    std::vector<std::string> ids;
    const wire::Change change = request.method == "settings.delete" ? wire::Change::Deleted : wire::Change::Updated;
    for (const auto& event : outcome.events) {
        require(event.kind == "setting" && event.change == change && event.ownerId == request.userId &&
                    !event.projectId && !event.revision,
                where + ": the event of " + event.id);
        ids.push_back(event.id);
    }
    require(ids == expectedEvents(request), where + ": the events");
}

// Every step of every golden case on the C++ store, then the rows it left.
void golden() {
    const Fixture f = makeFixture("settings-golden", 0);
    const Ordered fixture = Ordered::parse(readFile(NODETOOL_SETTINGS_FILE));
    const std::string storedAt = fixture.at("storedAt").get<std::string>();
    std::string error;
    auto db = server::store::openDb(f.database, false, &error);
    require(db != nullptr, "open: " + error);
    std::size_t steps = 0;
    std::size_t differing = 0;
    for (const auto& item : fixture.at("cases")) {
        const std::string name = item.at("name").get<std::string>();
        const bool differs = item.contains("nativeDiffers");
        if (differs) {
            require(item.at("nativeDiffers").is_string() && item.contains("native"), name + ": a native expectation names its reason");
            ++differing;
        }
        storeRows(db.get(), item.at("stored"));
        std::size_t index = 0;
        for (const auto& step : item.at("steps")) {
            server::settingsstore::Context context;
            if (step.contains("hostKeys")) {
                for (const auto& key : step.at("hostKeys")) context.hostKeys.push_back(key.get<std::string>());
            }
            const SettingsRequest request{step.at("method").get<std::string>(), step.at("userId").get<std::string>(),
                                          step.at("input").get<std::string>()};
            const SettingsOutcome outcome = server::settingsstore::run(db.get(), context, request);
            const Ordered& expect = differs && index < item.at("native").size() ? item.at("native").at(index) : step.at("expect");
            checkStep(outcome, expect, request, name + " [step " + std::to_string(index) + "]");
            ++index;
            ++steps;
        }
        const Json rows = endRows(db.get(), item.at("stored"), storedAt);
        require(rows == Json(item.at("rows")), name + ": the rows differ: " + rows.dump());
    }
    require(steps > 40, "the golden file has " + std::to_string(steps) + " steps");
    require(differing == 1, "one case differs on purpose, not " + std::to_string(differing));
    db.reset();
    std::error_code ec;
    fs::remove_all(f.dir, ec);
    fs::remove_all(f.work, ec);
}

// Restores one variable of this process at the end of a case.
class EnvVar {
public:
    EnvVar(const char* name, const std::string& value) : m_name(name) {
        if (const char* old = std::getenv(name)) m_old = old;
        setEnv(name, value);
    }
    EnvVar(const EnvVar&) = delete;
    EnvVar& operator=(const EnvVar&) = delete;
    ~EnvVar() {
        // A destructor does not throw: a variable that stays is the next case's failure.
        try {
            if (m_old) setEnv(m_name, *m_old);
            else unsetEnv(m_name);
        } catch (const std::exception&) {  // NOLINT(bugprone-empty-catch): see above
        }
    }

private:
    const char* m_name;
    std::optional<std::string> m_old;
};

Reply settingsCall(Client& client, const std::string& method, const std::string& payload) {
    return okValue(client.call(method, Json::object(), bytes(payload)).wait(), method);
}

// The methods through the daemon: the C++ store serves settings.v1 (Q24).
void wireMethods() {
    const Fixture f = makeFixture("settings-wire", 0);
    // The daemon reads the host keys of a test build at its start.
    const EnvVar hostKeys("NODETOOL_DAEMON_TEST_HOST_KEYS", "BLENDER_PATH");
    auto client = connect(f.database);
    require(client->supports("settings.v1"), "the daemon serves settings.v1");
    Watch font;
    font.attach(*client, "setting", "FONT_PATH");
    Watch rules;
    rules.attach(*client, "setting", kRulesKey);

    const Reply updated = settingsCall(*client, "settings.update", R"({"settings":{"FONT_PATH":"/wire/fonts","theme":"dark"}})");
    require(text(updated.payload) == R"({"message":"Settings updated successfully"})", "the update reply: " + text(updated.payload));
    // The feed can open with a resync, so the cases look for the event of the change.
    const auto changeOf = [](Watch& watch, wire::Change change) {
        std::optional<wire::ChangeEvent> found;
        (void)waitFor([&] {
            watch.receiver->drain();
            for (const auto& e : *watch.events) if (e.change == change) found = e;
            return found.has_value();
        }, milliseconds(15000));
        return found;
    };
    const auto updatedOf = [&changeOf](Watch& watch) { return changeOf(watch, wire::Change::Updated); };
    const auto event = updatedOf(font);
    require(event && event->writerInstance == client->instanceId() && event->ownerId == "1",
            "settings.update publishes the key with its writer: " + font.dump());
    require(sqlText(f.database, "SELECT value FROM nodetool_settings WHERE user_id = '1' AND key = 'FONT_PATH'") == "/wire/fonts",
            "the row is written");

    const Json listed = Json::parse(text(settingsCall(*client, "settings.list", "{}").payload));
    bool found = false;
    for (const auto& row : listed.at("settings")) {
        if (row.at("env_var") == "FONT_PATH") found = row.at("value") == "/wire/fonts";
        if (row.at("is_secret").get<bool>()) require(row.at("value").is_null(), "a secret lists null (D6)");
    }
    require(found, "settings.list shows the update");

    // A host key refuses the whole update, with the key as data (4.5).
    auto refused = client->call("settings.update", Json::object(), bytes(R"({"settings":{"theme":"light","BLENDER_PATH":"/b"}})")).wait();
    require(!refused && refused.error().code == Errc::Unauthorized, "a host key is unauthorized");
    require(refused.error().subject.find("BLENDER_PATH") != std::string::npos, "the refusal names the key: " + refused.error().subject);
    require(sqlText(f.database, "SELECT value FROM nodetool_settings WHERE user_id = '1' AND key = 'theme'") == "dark",
            "a refused update writes nothing");

    auto broken = client->call("settings.update", Json::object(), bytes(R"({"settings":)")).wait();
    require(!broken && broken.error().code == Errc::Invalid, "a payload that is not JSON is invalid");

    const Reply set = settingsCall(*client, "settings.setToolRule", R"({"name":"run_workflow","rule":"always_allow"})");
    require(text(set.payload) == R"({"alwaysAllow":["run_workflow"]})", "the rule reply: " + text(set.payload));
    require(updatedOf(rules).has_value(), "settings.setToolRule publishes the rules row: " + rules.dump());
    require(text(settingsCall(*client, "settings.toolRules", "{}").payload) == R"({"alwaysAllow":["run_workflow"]})", "toolRules");

    // settings.get reads named keys, catalog or not. A secret key answers null (D6).
    (void)settingsCall(*client, "settings.update", R"({"settings":{"app.x.theme":"dark"}})");
    const Reply got = settingsCall(*client, "settings.get", R"({"keys":["app.x.theme","FONT_PATH","OPENAI_API_KEY","missing"]})");
    require(text(got.payload) == R"({"settings":{"app.x.theme":"dark","FONT_PATH":"/wire/fonts","OPENAI_API_KEY":null,"missing":null}})",
            "the get reply: " + text(got.payload));
    // settings.delete removes the rows and publishes one `deleted` event for each key.
    const Reply removed = settingsCall(*client, "settings.delete", R"({"keys":["FONT_PATH","missing"]})");
    require(text(removed.payload) == R"({"message":"Settings deleted successfully"})", "the delete reply: " + text(removed.payload));
    const auto deleted = changeOf(font, wire::Change::Deleted);
    require(deleted && deleted->writerInstance == client->instanceId() && deleted->ownerId == "1",
            "settings.delete publishes the key with its writer: " + font.dump());
    require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_settings WHERE user_id = '1' AND key = 'FONT_PATH'") == "0", "the row is deleted");
    auto hostDelete = client->call("settings.delete", Json::object(), bytes(R"({"keys":["BLENDER_PATH"]})")).wait();
    require(!hostDelete && hostDelete.error().code == Errc::Unauthorized, "a delete of a host key is unauthorized");

    // An empty payload is the empty input.
    auto empty = client->call("settings.update").wait();
    require(!empty && empty.error().code == Errc::Invalid, "settings.update with no payload is invalid");
    close(client);
    finish(f);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"golden", golden}, {"wire", wireMethods}});
} catch (...) {
    return EXIT_FAILURE;
}
