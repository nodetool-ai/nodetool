#include "settings_store.h"

#include "save_json.h"
#include "settings_catalog.generated.h"

#include "nodetool/daemon/transport.h"

#include <algorithm>
#include <array>
#include <cstdint>
#include <exception>
#include <map>
#include <utility>

namespace nodetool::daemon::server {
namespace {

using savejson::Ordered;
using settingsstore::Context;
using settingsstore::kToolRulesKey;
using store::Refusal;
using wire::ErrorCode;

constexpr std::string_view kList = "settings.list";
constexpr std::string_view kUpdate = "settings.update";
constexpr std::string_view kToolRules = "settings.toolRules";
constexpr std::string_view kSetToolRule = "settings.setToolRule";
constexpr std::string_view kGet = "settings.get";
constexpr std::string_view kDelete = "settings.delete";
constexpr std::array kMethods{kList, kUpdate, kToolRules, kSetToolRule, kGet, kDelete};

// The description setToolRule writes on the rules row.
constexpr std::string_view kToolRulesDescription = "Tools that run in chat without asking";
// Rule keys are tool names, or `tool:target` (MAX_RULE_KEY_LENGTH), in UTF-16 units.
constexpr std::size_t kMaxRuleKeyLength = 256;
constexpr std::string_view kByteOrderMark = "\xEF\xBB\xBF";

// The refusal of an input the module's schema rejects. The QuickJS guest
// named the procedure after its module, `documents` (runCall of service-module).
Refusal invalidInput(const SettingsRequest& request) {
    return store::refuse(ErrorCode::Validation, "The input of documents." + request.method + " is invalid");
}

// The UTF-16 units of valid UTF-8, as JavaScript holds a string.
std::u16string utf16(std::string_view text) {
    std::u16string out;
    out.reserve(text.size());
    for (std::size_t i = 0; i < text.size();) {
        const auto lead = static_cast<unsigned char>(text[i]);
        const std::size_t length = lead < 0x80 ? 1 : lead < 0xE0 ? 2 : lead < 0xF0 ? 3 : 4;
        char32_t point = length == 1 ? lead : length == 2 ? (lead & 0x1FU) : length == 3 ? (lead & 0x0FU) : (lead & 0x07U);
        for (std::size_t k = 1; k < length && i + k < text.size(); ++k) point = (point << 6U) | (static_cast<unsigned char>(text[i + k]) & 0x3FU);
        i += length;
        if (point < 0x10000) {
            out.push_back(static_cast<char16_t>(point));
        } else {
            point -= 0x10000;
            out.push_back(static_cast<char16_t>(0xD800 + (point >> 10U)));
            out.push_back(static_cast<char16_t>(0xDC00 + (point & 0x3FFU)));
        }
    }
    return out;
}

// Array.prototype.sort with no compare function: by UTF-16 units.
void sortAsJavaScript(std::vector<std::string>& keys) {
    std::stable_sort(keys.begin(), keys.end(), [](const std::string& a, const std::string& b) { return utf16(a) < utf16(b); });
}

// A canonical array index ("0", "17"): JavaScript lists these keys of an object first, in numeric order.
bool arrayIndex(std::string_view key, std::uint64_t& index) {
    if (key.empty() || key.size() > 10 || (key.size() > 1 && key.front() == '0')) return false;
    index = 0;
    for (const char c : key) {
        if (c < '0' || c > '9') return false;
        index = index * 10 + static_cast<std::uint64_t>(c - '0');
    }
    return index < 4294967295ULL;
}

// Object.keys of a parsed object, in the order JavaScript gives them.
std::vector<std::string> keysOf(const Ordered& object) {
    std::vector<std::pair<std::uint64_t, std::string>> indexed;
    std::vector<std::string> named;
    for (const auto& [key, value] : object.items()) {
        std::uint64_t index = 0;
        if (arrayIndex(key, index)) indexed.emplace_back(index, key);
        else named.push_back(key);
    }
    std::stable_sort(indexed.begin(), indexed.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
    std::vector<std::string> out;
    out.reserve(indexed.size() + named.size());
    for (auto& [index, key] : indexed) out.push_back(std::move(key));
    for (auto& key : named) out.push_back(std::move(key));
    return out;
}

// String(value ?? "") of JavaScript, for a JSON value. An array joins its
// items with "," and a null item gives "", as Array.prototype.join does.
// NOLINTNEXTLINE(misc-no-recursion): the depth is the depth of the request, which the parser bounds
std::string stringOf(const Ordered& value) {
    switch (value.type()) {
    case Ordered::value_t::string: return value.get<std::string>();
    case Ordered::value_t::boolean: return value.get<bool>() ? "true" : "false";
    case Ordered::value_t::number_integer:
    case Ordered::value_t::number_unsigned:
    case Ordered::value_t::number_float: return savejson::stringify(value);
    case Ordered::value_t::array: {
        std::string out;
        bool first = true;
        for (const auto& item : value) {
            if (!first) out.push_back(',');
            first = false;
            out += stringOf(item);
        }
        return out;
    }
    case Ordered::value_t::object: return "[object Object]";
    default: return {};
    }
}

// The request payload as JSON.parse reads it, with the key order of the text.
Ordered inputOf(const SettingsRequest& request) {
    Ordered input = Ordered::parse(request.input, nullptr, false);
    if (input.is_discarded()) throw invalidInput(request);
    return input;
}

// The stored value of one setting of `userId`, or nullopt when no row exists.
std::optional<savesql::Cell> storedValue(sqlite3* db, const std::string& userId, std::string_view key) {
    store::Statement query(db, "SELECT value FROM nodetool_settings WHERE user_id = ? AND key = ? LIMIT 1");
    query.text(userId).text(std::string(key));
    if (query.row()) return query.column(0);
    store::requireOk(db, query, "the read of a setting");
    return std::nullopt;
}

// parseRuleKeys of the module: the strings of the stored JSON array, deduplicated
// in their stored order. A value that is not an array of rule keys has none.
std::vector<std::string> ruleKeys(sqlite3* db, const std::string& userId) {
    const auto stored = storedValue(db, userId, kToolRulesKey);
    const auto* text = stored ? std::get_if<std::string>(&*stored) : nullptr;
    // JSON.parse reads no byte order mark, which nlohmann would skip.
    if (text == nullptr || text->empty() || text->starts_with(kByteOrderMark)) return {};
    const auto parsed = nlohmann::json::parse(*text, nullptr, false);
    if (parsed.is_discarded() || !parsed.is_array()) return {};
    std::vector<std::string> keys;
    for (const auto& item : parsed) {
        if (!item.is_string()) continue;
        const auto& key = item.get_ref<const std::string&>();
        const std::size_t length = utf16(key).size();
        if (length == 0 || length > kMaxRuleKeyLength) continue;
        if (std::find(keys.begin(), keys.end(), key) == keys.end()) keys.push_back(key);
    }
    return keys;
}

// Setting.upsert: a new row gets an id and both times. A stored row keeps its
// id and created_at, and keeps its description unless `description` is set
// (a NULL one becomes "", as the model saves it).
void upsert(sqlite3* db, const std::string& userId, const std::string& key, const std::string& value,
            const std::optional<std::string_view> description) {
    const std::string sql =
        "INSERT INTO nodetool_settings (id, user_id, key, value, description, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6) "
        "ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, description = " +
        std::string(description ? "excluded.description" : "COALESCE(nodetool_settings.description, '')");
    store::Statement statement(db, sql);
    statement.text(transport::randomHex32()).text(userId).text(key).text(value).text(std::string(description.value_or(""))).text(store::nowIso());
    (void)statement.done();
    store::requireOk(db, statement, "the write of setting " + key);
}

wire::ChangeEvent settingEvent(const std::string& userId, std::string key, wire::Change change = wire::Change::Updated) {
    wire::ChangeEvent event;
    event.kind = "setting";
    event.id = std::move(key);
    event.change = change;
    event.ownerId = userId;
    return event;
}

Ordered rulesAnswer(const std::vector<std::string>& keys) {
    Ordered list = Ordered::array();
    for (const auto& key : keys) list.push_back(key);
    return Ordered{{"alwaysAllow", std::move(list)}};
}

// One row of settings.list, in the key order of its schema (listOutput).
Ordered listed(const settingscatalog::Definition& def, Ordered value) {
    Ordered row = Ordered::object();
    row["package_name"] = std::string(def.packageName);
    row["env_var"] = std::string(def.envVar);
    row["group"] = std::string(def.group);
    row["description"] = std::string(def.description);
    if (def.hasEnum && !def.isSecret) {
        Ordered values = Ordered::array();
        for (const auto value : def.enumValues) values.push_back(std::string(value));
        row["enum"] = std::move(values);
    } else {
        row["enum"] = nullptr;
    }
    row["value"] = std::move(value);
    row["is_secret"] = def.isSecret;
    return row;
}

SettingsOutcome list(sqlite3* db, const SettingsRequest& request) {
    if (!inputOf(request).is_object()) throw invalidInput(request);
    std::map<std::string, Ordered, std::less<>> stored;
    store::Statement query(db, "SELECT key, value FROM nodetool_settings WHERE user_id = ?");
    query.text(request.userId);
    while (query.row()) {
        const auto key = query.column(0);
        if (const auto* name = std::get_if<std::string>(&key)) stored[*name] = Ordered(store::cellJson(query.column(1)));
    }
    store::requireOk(db, query, "the read of the settings");
    Ordered rows = Ordered::array();
    // The settings with a value, then the secrets. A secret is never read here (D6).
    for (const auto& def : settingscatalog::kCatalog) {
        if (def.isSecret) continue;
        const auto it = stored.find(def.envVar);
        rows.push_back(listed(def, it == stored.end() || it->second.is_null() ? Ordered(nullptr) : it->second));
    }
    for (const auto& def : settingscatalog::kCatalog) {
        if (def.isSecret) rows.push_back(listed(def, nullptr));
    }
    SettingsOutcome out;
    out.payload = savejson::stringify(Ordered{{"settings", std::move(rows)}});
    return out;
}

// The refusal of a write that names a host-configured key (refusedHostSettingKeys): every such key, in input order.
void refuseHostKeys(const Context& context, const std::vector<std::string>& keys) {
    std::vector<std::string> hidden;
    for (const auto& key : keys) {
        if (std::find(context.hostKeys.begin(), context.hostKeys.end(), key) != context.hostKeys.end()) hidden.push_back(key);
    }
    if (hidden.empty()) return;
    std::string names;
    for (const auto& key : hidden) names += (names.empty() ? "" : ", ") + key;
    throw store::refuse(ErrorCode::Unauthorized, "These settings configure the server host and cannot be changed on this deployment: " + names,
                        {{"key", hidden.front()}});
}

SettingsOutcome update(sqlite3* db, const Context& context, const SettingsRequest& request) {
    const Ordered input = inputOf(request);
    if (!input.is_object() || !input.contains("settings") || !input["settings"].is_object()) throw invalidInput(request);
    const Ordered& settings = input["settings"];
    const std::vector<std::string> keys = keysOf(settings);
    refuseHostKeys(context, keys);
    savesql::Transaction transaction(db);
    if (!transaction.open()) throw store::refuse(ErrorCode::Internal, std::string("settings.update did not begin: ") + sqlite3_errmsg(db));
    for (const auto& key : keys) upsert(db, request.userId, key, stringOf(settings[key]), std::nullopt);
    if (!transaction.commit()) throw store::refuse(ErrorCode::Internal, std::string("settings.update did not commit: ") + sqlite3_errmsg(db));
    SettingsOutcome out;
    out.payload = R"({"message":"Settings updated successfully"})";
    // One event for each key, in the order the write lane published them.
    std::vector<std::string> sorted = keys;
    std::sort(sorted.begin(), sorted.end());
    for (auto& key : sorted) out.events.push_back(settingEvent(request.userId, std::move(key)));
    return out;
}

// The `keys` of a get or delete request: an array of strings (settingsKeysInput). Duplicates stay.
std::vector<std::string> requestKeys(const SettingsRequest& request) {
    const Ordered input = inputOf(request);
    if (!input.is_object() || !input.contains("keys") || !input["keys"].is_array()) throw invalidInput(request);
    std::vector<std::string> keys;
    for (const auto& key : input["keys"]) {
        if (!key.is_string()) throw invalidInput(request);
        keys.push_back(key.get<std::string>());
    }
    return keys;
}

// The values of named keys, catalog or not, so an app reads back the keys it wrote (daemon.md 5.2).
// A secret key of the catalog answers null even when a row holds it (D6). A key with no row answers null:
// the daemon has no environment fallback. The answer object has the key order of Object.fromEntries.
SettingsOutcome get(sqlite3* db, const SettingsRequest& request) {
    const std::vector<std::string> keys = requestKeys(request);
    Ordered values = Ordered::object();
    for (const auto& key : keys) {
        const auto secret = std::find_if(settingscatalog::kCatalog.begin(), settingscatalog::kCatalog.end(),
                                         [&key](const auto& def) { return def.isSecret && def.envVar == key; });
        if (secret != settingscatalog::kCatalog.end()) {
            values[key] = nullptr;
            continue;
        }
        const auto stored = storedValue(db, request.userId, key);
        values[key] = stored ? Ordered(store::cellJson(*stored)) : Ordered(nullptr);
    }
    Ordered settings = Ordered::object();
    for (const auto& key : keysOf(values)) settings[key] = values[key];
    SettingsOutcome out;
    out.payload = savejson::stringify(Ordered{{"settings", std::move(settings)}});
    return out;
}

// Deletes the rows of named keys in one transaction. A key with no row is no error.
SettingsOutcome remove(sqlite3* db, const Context& context, const SettingsRequest& request) {
    const std::vector<std::string> keys = requestKeys(request);
    refuseHostKeys(context, keys);
    std::vector<std::string> distinct;
    for (const auto& key : keys) if (std::find(distinct.begin(), distinct.end(), key) == distinct.end()) distinct.push_back(key);
    savesql::Transaction transaction(db);
    if (!transaction.open()) throw store::refuse(ErrorCode::Internal, std::string("settings.delete did not begin: ") + sqlite3_errmsg(db));
    for (const auto& key : distinct) {
        store::Statement statement(db, "DELETE FROM nodetool_settings WHERE user_id = ? AND key = ?");
        statement.text(request.userId).text(key);
        (void)statement.done();
        store::requireOk(db, statement, "the delete of setting " + key);
    }
    if (!transaction.commit()) throw store::refuse(ErrorCode::Internal, std::string("settings.delete did not commit: ") + sqlite3_errmsg(db));
    SettingsOutcome out;
    out.payload = R"({"message":"Settings deleted successfully"})";
    // One event for each key, in byte order, as settings.update publishes them.
    std::sort(distinct.begin(), distinct.end());
    for (auto& key : distinct) out.events.push_back(settingEvent(request.userId, std::move(key), wire::Change::Deleted));
    return out;
}

SettingsOutcome toolRules(sqlite3* db, const SettingsRequest& request) {
    if (!inputOf(request).is_object()) throw invalidInput(request);
    std::vector<std::string> keys = ruleKeys(db, request.userId);
    sortAsJavaScript(keys);
    SettingsOutcome out;
    out.payload = savejson::stringify(rulesAnswer(keys));
    return out;
}

// Sets one rule. Writing "ask" for a key that has no rule writes nothing.
SettingsOutcome setToolRule(sqlite3* db, const SettingsRequest& request) {
    const Ordered input = inputOf(request);
    if (!input.is_object()) throw invalidInput(request);
    const auto name = input.find("name");
    const auto rule = input.find("rule");
    if (name == input.end() || !name->is_string() || rule == input.end() || !rule->is_string()) throw invalidInput(request);
    const std::size_t length = utf16(name->get_ref<const std::string&>()).size();
    const std::string& ruleName = rule->get_ref<const std::string&>();
    if (length < 1 || length > kMaxRuleKeyLength || (ruleName != "always_allow" && ruleName != "ask")) throw invalidInput(request);
    const std::string& key = name->get_ref<const std::string&>();

    savesql::Transaction transaction(db);
    if (!transaction.open()) throw store::refuse(ErrorCode::Internal, std::string("settings.setToolRule did not begin: ") + sqlite3_errmsg(db));
    std::vector<std::string> keys = ruleKeys(db, request.userId);
    const auto found = std::find(keys.begin(), keys.end(), key);
    const bool had = found != keys.end();
    if (ruleName == "always_allow" && !had) keys.push_back(key);
    if (ruleName == "ask" && had) keys.erase(found);
    sortAsJavaScript(keys);
    const Ordered answer = rulesAnswer(keys);
    if (had != (ruleName == "always_allow")) {
        upsert(db, request.userId, std::string(kToolRulesKey), savejson::stringify(answer.at("alwaysAllow")), kToolRulesDescription);
    }
    if (!transaction.commit()) throw store::refuse(ErrorCode::Internal, std::string("settings.setToolRule did not commit: ") + sqlite3_errmsg(db));
    SettingsOutcome out;
    out.payload = savejson::stringify(answer);
    // The write lane published this event for every call, a call that wrote nothing included.
    out.events.push_back(settingEvent(request.userId, std::string(kToolRulesKey)));
    return out;
}

SettingsOutcome dispatch(sqlite3* db, const Context& context, const SettingsRequest& request) {
    if (request.method == kList) return list(db, request);
    if (request.method == kUpdate) return update(db, context, request);
    if (request.method == kToolRules) return toolRules(db, request);
    if (request.method == kSetToolRule) return setToolRule(db, request);
    if (request.method == kGet) return get(db, request);
    if (request.method == kDelete) return remove(db, context, request);
    throw store::refuse(ErrorCode::Unsupported, "unknown method " + request.method, {{"capability", nullptr}});
}

SettingsOutcome refused(wire::WireError error) {
    SettingsOutcome out;
    out.error = std::move(error);
    return out;
}

} // namespace

namespace settingsstore {

bool serves(std::string_view method) noexcept { return std::find(kMethods.begin(), kMethods.end(), method) != kMethods.end(); }

SettingsOutcome run(sqlite3* db, const Context& context, const SettingsRequest& request) {
    // No exception leaves the operation: the caller always gets one outcome.
    try {
        return dispatch(db, context, request);
    } catch (const Refusal& refusal) {
        return refused(refusal.error);
    } catch (const std::exception& error) {
        return refused(wire::WireError::make(ErrorCode::Internal, request.method + " failed: " + error.what()));
    } catch (...) {
        return refused(wire::WireError::make(ErrorCode::Internal, request.method + " failed"));
    }
}

} // namespace settingsstore

Result<std::unique_ptr<SettingsStore>> SettingsStore::open(Options options) {
    std::string error;
    auto db = store::openDb(options.database, false, &error);
    if (!db) return Error{Errc::Internal, "the settings store did not open the database: " + error, {}};
    // A reader of another process can hold the database for a moment.
    (void)sqlite3_busy_timeout(db.get(), 30000);
    (void)savesql::exec(db.get(), "PRAGMA journal_mode = WAL");
    (void)savesql::exec(db.get(), "PRAGMA synchronous = NORMAL");
    auto worker = std::make_unique<store::Worker>(std::move(db));
    return std::make_unique<SettingsStore>(std::move(options), std::move(worker));
}

SettingsStore::SettingsStore(Options options, std::unique_ptr<store::Worker> worker)
    : m_options(std::move(options)), m_worker(std::move(worker)) {}

void SettingsStore::submit(SettingsRequest request, std::function<void(SettingsOutcome)> done) {
    // The job holds values, never this object (rule 12).
    m_worker->post([request = std::move(request), done = std::move(done), context = Context{m_options.hostKeys}](sqlite3* db) {
        done(settingsstore::run(db, context, request));
    });
}

ShutdownStatus SettingsStore::shutdown(std::chrono::steady_clock::time_point deadline) { return m_worker->shutdown(deadline); }

} // namespace nodetool::daemon::server
