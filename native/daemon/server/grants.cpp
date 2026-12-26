#include "grants.h"

#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <array>
#include <fstream>
#include <sstream>
#include <utility>

namespace nodetool::daemon::server {
namespace {

using Json = nlohmann::json;
using wire::ErrorCode;
using wire::WireError;

constexpr std::array<std::string_view, 10> kDocumentKinds{
    "workflow", "script", "storyboard", "image_document", "timeline", "jsscript", "application", "game", "model3d", "text-document"};
// The row kinds of rows::Kind that are not document kinds (5.1).
constexpr std::array<std::string_view, 7> kRowKinds{"asset", "job", "thread", "message", "entity", "project", "setting"};
constexpr std::array<std::string_view, 5> kWriteRowKinds{"project", "thread", "message", "workflow", "entity"};
constexpr std::array<std::string_view, 3> kAssetParts{"import", "metadata", "bytes"};

std::string_view normalizeDocumentKind(std::string_view kind) noexcept {
    return kind == "sketch" ? std::string_view("image_document") : kind;
}

bool isAssetBackedDocumentKind(std::string_view kind) noexcept {
    return kind == "model3d" || kind == "text-document";
}

template<std::size_t N> bool oneOf(const std::array<std::string_view, N>& values, std::string_view value) noexcept {
    return std::find(values.begin(), values.end(), value) != values.end();
}

bool has(const std::vector<std::string>& values, std::string_view value) noexcept {
    return std::find(values.begin(), values.end(), value) != values.end();
}

// A key pattern is an exact key, or a prefix that ends in '*' (5.1).
bool matchesKey(const std::vector<std::string>& patterns, std::string_view key) noexcept {
    return std::any_of(patterns.begin(), patterns.end(), [key](const std::string& pattern) {
        if (!pattern.empty() && pattern.back() == '*') return key.starts_with(std::string_view(pattern.data(), pattern.size() - 1));
        return key == pattern;
    });
}

std::string stringOf(const Json& object, const char* key) {
    if (!object.is_object()) return {};
    const auto it = object.find(key);
    return it != object.end() && it->is_string() ? it->get<std::string>() : std::string();
}

// The string list at object[key]. Missing: empty. `allowed` empty: any string.
template<std::size_t N>
Result<std::vector<std::string>> listOf(const Json& object, const char* key, const std::string& where,
                                        const std::array<std::string_view, N>& allowed,
                                        bool normalizeDocKinds = false) {
    std::vector<std::string> out;
    if (!object.is_object()) return out;
    const auto it = object.find(key);
    if (it == object.end() || it->is_null()) return out;
    if (!it->is_array()) return Error{Errc::Invalid, where + "." + key + " must be an array of strings", {}};
    for (const auto& item : *it) {
        if (!item.is_string() || item.get_ref<const std::string&>().empty()) {
            return Error{Errc::Invalid, where + "." + key + " must be an array of strings", {}};
        }
        auto value = item.get<std::string>();
        if (normalizeDocKinds) {
            const std::string_view canonical = normalizeDocumentKind(value);
            if (canonical != value) value = std::string(canonical);
        }
        if (N != 0 && !oneOf(allowed, value)) return Error{Errc::Invalid, where + "." + key + " names the unknown value " + value, {}};
        if (!has(out, value)) out.push_back(std::move(value));
    }
    return out;
}

constexpr std::array<std::string_view, 0> kAnyString{};

// The object at object[key]. Missing: an empty object.
Result<Json> sectionOf(const Json& object, const char* key, const std::string& where) {
    const auto it = object.find(key);
    if (it == object.end() || it->is_null()) return Json::object();
    if (!it->is_object()) return Error{Errc::Invalid, where + "." + key + " must be an object", {}};
    return *it;
}

WireError denied(std::string message) { return WireError::make(ErrorCode::GrantDenied, std::move(message)); }

using enum MethodClass;
// Ordered as section 7. A method that is not in this table is refused.
constexpr std::array kRules{
    // 7.1 Documents (read-only legacy documents.load + live documents.live.v1 RPCs)
    MethodRule{"documents.load", ProjectScoped, GrantRule::DocumentsRead, {}, ScopeRule::OperationInput},
    MethodRule{"documents.getSnapshot", ProjectScoped, GrantRule::DocumentsRead, {}, ScopeRule::OperationInput},
    MethodRule{"documents.getDeltasSince", ProjectScoped, GrantRule::DocumentsRead, {}, ScopeRule::OperationInput},
    MethodRule{"documents.applyOp", ProjectScoped, GrantRule::DocumentsWrite, {}, ScopeRule::OperationInput},
    MethodRule{"documents.applyBatch", ProjectScoped, GrantRule::DocumentsWrite, {}, ScopeRule::OperationInput},
    MethodRule{"documents.commitPatch", ProjectScoped, GrantRule::DocumentsWrite, {}, ScopeRule::OperationInput},
    MethodRule{"documents.undo", ProjectScoped, GrantRule::DocumentsWrite, {}, ScopeRule::OperationInput},
    MethodRule{"documents.redo", ProjectScoped, GrantRule::DocumentsWrite, {}, ScopeRule::OperationInput},
    MethodRule{"documents.checkpoint", ProjectScoped, GrantRule::DocumentsWrite, {}, ScopeRule::OperationInput},
    MethodRule{"documents.uiHint", ProjectScoped, GrantRule::DocumentsRead, {}, ScopeRule::OperationInput},
    // 7.2 Rows
    MethodRule{"rows.get", ProjectScoped, GrantRule::KindRead, {}, ScopeRule::OperationInput},
    MethodRule{"rows.getMany", ProjectScoped, GrantRule::KindRead, {}, ScopeRule::OperationInput},
    MethodRule{"rows.list", ProjectScoped, GrantRule::KindRead, {}, ScopeRule::OperationInput},
    MethodRule{"rows.loadDocument", ProjectScoped, GrantRule::DocumentsRead, {}, ScopeRule::OperationInput},
    // The generic row writes of gap C14 and T2/T3.
    MethodRule{"rows.put", ProjectScoped, GrantRule::TrustedOnly, {}, ScopeRule::OperationInput},
    MethodRule{"rows.patch", ProjectScoped, GrantRule::TrustedOnly, {}, ScopeRule::OperationInput},
    MethodRule{"rows.batch", ProjectScoped, GrantRule::TrustedOnly, {}, ScopeRule::OperationInput},
    MethodRule{"rows.write", ProjectScoped, GrantRule::TrustedOnly, {}, ScopeRule::OperationInput},
    // 7.4 Secrets
    MethodRule{"secrets.list", UserScoped, GrantRule::SecretsReadAny, {}, ScopeRule::None},
    MethodRule{"secrets.get", UserScoped, GrantRule::SecretsRead, {}, ScopeRule::None},
    MethodRule{"secrets.set", UserScoped, GrantRule::SecretsWrite, {}, ScopeRule::None},
    MethodRule{"secrets.remove", UserScoped, GrantRule::SecretsWrite, {}, ScopeRule::None},
    MethodRule{"documents.draft.register", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"documents.draft.release", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    // 7.5 Assets
    MethodRule{"assets.updateMetadata", ProjectScoped, GrantRule::AssetsWrite, "metadata", ScopeRule::OperationInput},
    MethodRule{"assets.stage", ProjectScoped, GrantRule::AssetsWrite, "import|bytes", ScopeRule::OperationInput},
    MethodRule{"assets.import", ProjectScoped, GrantRule::AssetsWrite, "import", ScopeRule::OperationInput},
    MethodRule{"assets.replaceBytes", ProjectScoped, GrantRule::AssetsWrite, "bytes", ScopeRule::OperationInput},
    MethodRule{"assets.rescan", ProjectScoped, GrantRule::AssetsWrite, "bytes", ScopeRule::OperationInput},
    // The end of a handle that reached no import (G1): whoever may stage may discard.
    MethodRule{"assets.discard", ProjectScoped, GrantRule::AssetsWrite, "import|bytes", ScopeRule::OperationInput},
    // The Library writes of assets.manage.v1. A new folder adds to the project, as an import does.
    // A delete and a relink change which bytes an asset has.
    MethodRule{"assets.createFolder", ProjectScoped, GrantRule::AssetsWrite, "import", ScopeRule::OperationInput},
    MethodRule{"assets.delete", ProjectScoped, GrantRule::AssetsWrite, "bytes", ScopeRule::OperationInput},
    // Relinking resolves arbitrary host file paths, so only a trusted host may call it.
    MethodRule{"assets.relinkExternal", ProjectScoped, GrantRule::TrustedOnly, {}, ScopeRule::OperationInput},
    // The path of the file of an asset (G5). A path is for a host that reads the file itself.
    MethodRule{"assets.localPath", ProjectScoped, GrantRule::TrustedOnly, {}, ScopeRule::OperationInput},
    // Unified asset operations (assets.unified.v1): linking/collecting host files require a trusted session;
    // cross-project copy/move follow the import/bytes asset grants.
    MethodRule{"assets.createExternal", ProjectScoped, GrantRule::TrustedOnly, {}, ScopeRule::OperationInput},
    MethodRule{"assets.copyToProject", ProjectScoped, GrantRule::AssetsWrite, "import", ScopeRule::OperationInput},
    MethodRule{"assets.moveToProject", ProjectScoped, GrantRule::AssetsWrite, "bytes", ScopeRule::OperationInput},
    MethodRule{"assets.collectLinked", ProjectScoped, GrantRule::TrustedOnly, {}, ScopeRule::OperationInput},
    // 7.6 Projects (folder creation, disposal + file lookup kept in v2; project updates/deletes use rows.write / sql.tx.*)
    MethodRule{"projects.documentByFile", ProjectScoped, GrantRule::RowsRead, "project", ScopeRule::OperationInput},
    MethodRule{"projects.create", ProjectScoped, GrantRule::RowsWrite, "project", ScopeRule::OperationInput},
    MethodRule{"projects.disposeFolder", ProjectScoped, GrantRule::RowsWrite, "project", ScopeRule::OperationInput},
    // Triggers and triggered job control (triggers.v1)
    MethodRule{"triggers.listByWorkflow", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"triggers.running", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"triggers.start", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"triggers.stop", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"triggers.fire", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"jobs.triggersRunning", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"jobs.triggerStart", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"jobs.triggerStop", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"jobs.cancel", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    // 7.7 Change feed and session
    MethodRule{"changes.subscribe", ProjectScoped, GrantRule::SubscribeKinds, {}, ScopeRule::Dispatcher},
    MethodRule{"changes.unsubscribe", UserScoped, GrantRule::None, {}, ScopeRule::None},
    MethodRule{"session.setProject", UserScoped, GrantRule::SessionProject, {}, ScopeRule::None},
    MethodRule{"session.updateManifest", UserScoped, GrantRule::MiniOnly, {}, ScopeRule::None},
    MethodRule{"daemon.status", UserScoped, GrantRule::None, {}, ScopeRule::None},
    // The exit of 6.3 on request. An app with a manifest cannot stop the daemon.
    MethodRule{"daemon.stop", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    // Guarded SQL escape hatch (sql.v1, daemon-generic-store.md section 3.8).
    MethodRule{"sql.query", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"sql.exec", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"sql.batch", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"sql.tx.begin", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"sql.tx.savepoint", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"sql.tx.commit", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"sql.tx.rollback", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    // Guarded document_mutations store (mutations.v1, NEW1).
    MethodRule{"mutations.find", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"mutations.record", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"mutations.removeDocument", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
    MethodRule{"mutations.prune", UserScoped, GrantRule::TrustedOnly, {}, ScopeRule::None},
};

} // namespace

// ---- Scope -----------------------------------------------------------------

bool Scope::covers(std::string_view projectId) const noexcept { return all || has(projects, projectId); }

Json Scope::toJson() const {
    if (all) return {{"projects", "*"}};
    return {{"projects", projects}};
}

// ---- GrantSet --------------------------------------------------------------

GrantSet GrantSet::trusted() {
    GrantSet grants;
    grants.m_trusted = true;
    grants.m_projectsMode = Projects::All;
    return grants;
}

Result<GrantSet> GrantSet::fromManifest(std::string_view manifestText) {
    const Json manifest = Json::parse(manifestText, nullptr, false);
    if (!manifest.is_object()) return Error{Errc::Invalid, "the app manifest is not a JSON object", {}};
    GrantSet grants;  // Everything is off unless the manifest turns it on.
    auto capabilities = sectionOf(manifest, "capabilities", "manifest");
    if (!capabilities) return capabilities.error();
    auto data = sectionOf(capabilities.value(), "data", "capabilities");
    if (!data) return data.error();
    const std::string where = "capabilities.data";

    if (const auto it = data.value().find("projects"); it != data.value().end() && !it->is_null()) {
        if (it->is_string() && *it == "*") {
            grants.m_projectsMode = Projects::All;
        } else if (it->is_string() && *it == "session") {
            grants.m_projectsMode = Projects::Session;
        } else {
            auto list = listOf(data.value(), "projects", where, kAnyString);
            if (!list) return Error{Errc::Invalid, where + R"(.projects must be "*", "session" or an array of project ids)", {}};
            grants.m_projects = std::move(list).value();
        }
    }
    struct Field {
        const char* section;
        const char* verb;
        std::vector<std::string>* out;
        int allowed;  // 0 any, 1 document kinds, 2 row kinds, 3 write row kinds, 4 asset parts
    };
    const std::array<Field, 9> fields{{{"documents", "read", &grants.m_readDocuments, 1},
                                       {"documents", "write", &grants.m_writeDocuments, 1},
                                       {"rows", "read", &grants.m_readRows, 2},
                                       {"rows", "write", &grants.m_writeRows, 3},
                                       {"assets", "write", &grants.m_assetsWrite, 4},
                                       {"settings", "read", &grants.m_settingsRead, 0},
                                       {"settings", "write", &grants.m_settingsWrite, 0},
                                       {"secrets", "read", &grants.m_secretsRead, 0},
                                       {"secrets", "write", &grants.m_secretsWrite, 0}}};
    for (const Field& field : fields) {
        auto section = sectionOf(data.value(), field.section, where);
        if (!section) return section.error();
        const std::string at = where + "." + field.section;
        Result<std::vector<std::string>> list = std::vector<std::string>{};
        switch (field.allowed) {
        case 1: list = listOf(section.value(), field.verb, at, kDocumentKinds, true); break;
        case 2: list = listOf(section.value(), field.verb, at, kRowKinds); break;
        case 3: list = listOf(section.value(), field.verb, at, kWriteRowKinds); break;
        case 4: list = listOf(section.value(), field.verb, at, kAssetParts); break;
        default: list = listOf(section.value(), field.verb, at, kAnyString); break;
        }
        if (!list) return list.error();
        *field.out = std::move(list).value();
    }
    // Secret names take no pattern (5.1).
    for (const auto* names : {&grants.m_secretsRead, &grants.m_secretsWrite}) {
        for (const auto& name : *names) {
            if (name.find('*') != std::string::npos) return Error{Errc::Invalid, where + ".secrets takes exact names, not " + name, {}};
        }
    }
    return grants;
}

Scope GrantSet::scope(std::string ownerId, std::string_view sessionProject) const {
    Scope scope;
    scope.ownerId = std::move(ownerId);
    scope.all = m_projectsMode == Projects::All;
    if (m_projectsMode == Projects::List) scope.projects = m_projects;
    else if (m_projectsMode == Projects::Session && !sessionProject.empty()) scope.projects.emplace_back(sessionProject);
    return scope;
}

Json GrantSet::toJson(std::string_view sessionProject) const {
    if (m_trusted) return {{"trusted", true}};
    return {{"trusted", false},
            {"projects", scope({}, sessionProject).toJson().at("projects")},
            {"documents", {{"read", m_readDocuments}, {"write", m_writeDocuments}}},
            {"rows", {{"read", m_readRows}, {"write", m_writeRows}}},
            {"assets", {{"write", m_assetsWrite}}},
            {"settings", {{"read", m_settingsRead}, {"write", m_settingsWrite}}},
            {"secrets", {{"read", m_secretsRead}, {"write", m_secretsWrite}}}};
}

bool GrantSet::readsDocument(std::string_view kind) const noexcept {
    const std::string_view canonical = normalizeDocumentKind(kind);
    return oneOf(kDocumentKinds, canonical) && (m_trusted || has(m_readDocuments, canonical));
}
bool GrantSet::writesDocument(std::string_view kind) const noexcept {
    const std::string_view canonical = normalizeDocumentKind(kind);
    return oneOf(kDocumentKinds, canonical) && (m_trusted || has(m_writeDocuments, canonical));
}
bool GrantSet::readsKind(std::string_view kind) const noexcept {
    const std::string_view canonical = normalizeDocumentKind(kind);
    // A row read of a document kind returns the whole document, so only documents.read opens it.
    if (oneOf(kDocumentKinds, canonical)) return readsDocument(canonical);
    return m_trusted || has(m_readRows, kind);
}
bool GrantSet::writesRow(std::string_view kind) const noexcept { return m_trusted || has(m_writeRows, kind); }
bool GrantSet::writesAsset(std::string_view part) const noexcept { return m_trusted || has(m_assetsWrite, part); }
bool GrantSet::readsSetting(std::string_view key) const noexcept { return m_trusted || matchesKey(m_settingsRead, key); }
bool GrantSet::writesSetting(std::string_view key) const noexcept { return m_trusted || matchesKey(m_settingsWrite, key); }
bool GrantSet::readsSecret(std::string_view name) const noexcept { return m_trusted || has(m_secretsRead, name); }
bool GrantSet::writesSecret(std::string_view name) const noexcept { return m_trusted || has(m_secretsWrite, name); }
bool GrantSet::allowsSessionProject(std::string_view projectId) const noexcept {
    // Per docs/plans/native-apps/daemon.md (5.1, 5.3, 5.5), the local mini-app host owns the
    // daemon socket and sends session.setProject when the user switches projects under
    // "projects": "session"; only an explicit project allowlist restricts projectId here.
    return m_projectsMode != Projects::List || projectId.empty() || has(m_projects, projectId);
}

// ---- rules -----------------------------------------------------------------

std::span<const MethodRule> methodRules() noexcept { return kRules; }

const MethodRule* findMethodRule(std::string_view method) noexcept {
    const auto it = std::find_if(kRules.begin(), kRules.end(), [method](const MethodRule& rule) { return rule.method == method; });
    return it == kRules.end() ? nullptr : &*it;
}

std::optional<WireError> authorize(const GrantSet& grants, const Scope& scope, const MethodRule& rule, const Json& params,
                                   std::string_view payload) {
    const std::string method(rule.method);
    if (rule.grant == GrantRule::MiniOnly) {
        if (grants.isTrusted()) return denied(method + " is for sessions with an app manifest");
        return std::nullopt;
    }
    if (grants.isTrusted()) return std::nullopt;
    const std::string kind = stringOf(params, "kind");
    bool granted = false;
    std::string what;
    switch (rule.grant) {
    case GrantRule::None: granted = true; break;
    case GrantRule::TrustedOnly: what = "a trusted session"; break;
    case GrantRule::MiniOnly: granted = true; break;
    case GrantRule::DocumentsRead: {
        const std::string canonical(normalizeDocumentKind(kind));
        granted = grants.readsDocument(canonical);
        what = "documents.read on " + canonical;
        break;
    }
    case GrantRule::DocumentsWrite: {
        const std::string canonical(normalizeDocumentKind(kind));
        if (isAssetBackedDocumentKind(canonical)) {
            granted = grants.writesDocument(canonical) && grants.writesAsset("bytes");
            what = "documents.write on " + canonical + " and assets.write on bytes";
        } else {
            granted = grants.writesDocument(canonical);
            what = "documents.write on " + canonical;
        }
        break;
    }
    case GrantRule::KindRead: {
        const std::string canonical(normalizeDocumentKind(kind));
        granted = grants.readsKind(canonical);
        what = (oneOf(kDocumentKinds, canonical) ? "documents.read on " : "rows.read on ") + canonical;
        break;
    }
    case GrantRule::RowsRead:
        granted = grants.readsKind(rule.arg);
        what = "rows.read on " + std::string(rule.arg);
        break;
    case GrantRule::RowsWrite:
        granted = grants.writesRow(rule.arg);
        what = "rows.write on " + std::string(rule.arg);
        break;
    case GrantRule::AssetsWrite: {
        std::string_view rest = rule.arg;
        while (!rest.empty() && !granted) {
            const auto bar = rest.find('|');
            granted = grants.writesAsset(rest.substr(0, bar));
            rest = bar == std::string_view::npos ? std::string_view() : rest.substr(bar + 1);
        }
        what = "assets.write on " + std::string(rule.arg);
        // Copying an arbitrary host file path via `source` is only for trusted sessions.
        if (granted && (method == "assets.import" || method == "assets.replaceBytes") && params.is_object()) {
            const auto it = params.find("source");
            if (it != params.end() && !it->is_null() && (!it->is_string() || !it->get_ref<const std::string&>().empty())) {
                granted = false;
                what = "a trusted session to read a host source file";
            }
        }
        break;
    }
    case GrantRule::AssignDocument: {
        const std::string type = stringOf(params, "type");
        granted = type == "entity" ? grants.writesRow("entity") : grants.writesDocument(type);
        what = type == "entity" ? std::string("rows.write on entity") : "documents.write on " + type;
        break;
    }
    case GrantRule::SettingsReadAny:
        granted = grants.readsAnySetting();
        what = "settings.read";
        break;
    case GrantRule::SettingsRead:
        granted = grants.readsSetting(rule.arg);
        what = "settings.read on " + std::string(rule.arg);
        break;
    case GrantRule::SettingsWrite:
        granted = grants.writesSetting(rule.arg);
        what = "settings.write on " + std::string(rule.arg);
        break;
    case GrantRule::SettingsWriteKeys: {
        // The body is parsed once here for the key grants (7.3). A body with
        // no settings object names no key the grants can cover.
        const Json body = Json::parse(payload, nullptr, false);
        const auto settings = body.is_object() ? body.find("settings") : body.end();
        granted = body.is_object() && settings != body.end() && settings->is_object() && !settings->empty();
        what = "settings.write on the keys of the request";
        if (granted) {
            for (const auto& [key, value] : settings->items()) {
                if (grants.writesSetting(key)) continue;
                granted = false;
                what = "settings.write on " + key;
                break;
            }
        }
        break;
    }
    case GrantRule::SettingsReadKeys:
    case GrantRule::SettingsDeleteKeys: {
        // As SettingsWriteKeys, over the array payload.keys. An empty array names no key the grants can cover.
        const bool reads = rule.grant == GrantRule::SettingsReadKeys;
        const std::string verb = reads ? "settings.read" : "settings.write";
        const Json body = Json::parse(payload, nullptr, false);
        const auto keys = body.is_object() ? body.find("keys") : body.end();
        granted = body.is_object() && keys != body.end() && keys->is_array() && !keys->empty();
        what = verb + " on the keys of the request";
        for (std::size_t i = 0; granted && i < keys->size(); ++i) {
            const Json& key = (*keys)[i];
            granted = key.is_string() && (reads ? grants.readsSetting(key.get_ref<const std::string&>()) : grants.writesSetting(key.get_ref<const std::string&>()));
            if (!granted && key.is_string()) what = verb + " on " + key.get<std::string>();
        }
        break;
    }
    case GrantRule::SecretsReadAny:
        granted = grants.readsAnySecret();
        what = "secrets.read";
        break;
    case GrantRule::SecretsRead:
        granted = grants.readsSecret(stringOf(params, "name"));
        what = "secrets.read on " + stringOf(params, "name");
        break;
    case GrantRule::SecretsWrite:
        granted = grants.writesSecret(stringOf(params, "name"));
        what = "secrets.write on " + stringOf(params, "name");
        break;
    case GrantRule::SubscribeKinds: {
        auto filter = wire::parseSubscribeParams(params);
        // A filter of another shape is the dispatcher's validation error.
        if (!filter || filter.value().kinds.empty()) return std::nullopt;
        granted = true;
        for (const auto& name : filter.value().kinds) {
            if (grants.readsKind(name)) continue;
            granted = false;
            const std::string canonical(normalizeDocumentKind(name));
            what = (oneOf(kDocumentKinds, canonical) ? "documents.read on " : "rows.read on ") + canonical;
            break;
        }
        const std::optional<std::string> project = filter.value().projectId;
        if (granted && project.has_value() && !scope.covers(*project)) {
            granted = false;
            what = "project " + *project + " in the projects grant";
        }
        break;
    }
    case GrantRule::SessionProject:
        granted = grants.allowsSessionProject(stringOf(params, "projectId"));
        what = "project " + stringOf(params, "projectId") + " in the projects grant";
        break;
    }
    if (!granted) return denied("the app manifest does not grant " + method + ": it needs " + what);
    // A project-scoped operation that does not take `scope` yet (5.4).
    if (rule.cls == MethodClass::ProjectScoped && rule.scope == ScopeRule::NotYet && !scope.all) {
        return denied(method + " does not take a project scope yet: it needs \"projects\": \"*\"");
    }
    return std::nullopt;
}

bool coversEvent(const GrantSet& grants, const Scope& scope, const wire::ChangeEvent& event) noexcept {
    if (grants.isTrusted()) return true;
    if (!grants.readsKind(event.kind)) return false;
    if (scope.all) return true;
    // A kind-wide resync names no row and no project: the client reads again, under its scope.
    if (event.change == wire::Change::Resync && event.id.empty()) return true;
    return event.projectId.has_value() && scope.covers(*event.projectId);
}

bool coversSubscription(const GrantSet& grants, const Scope& scope, const wire::SubscribeParams& filter) noexcept {
    if (grants.isTrusted()) return true;
    for (const auto& kind : filter.kinds) {
        if (!grants.readsKind(kind)) return false;
    }
    return !filter.projectId || scope.covers(*filter.projectId);
}

void filterReply(const GrantSet& grants, const MethodRule& rule, Json& result, std::string& payload) {
    if (grants.isTrusted()) return;
    const auto keep = [](Json& list, const char* field, const auto& allowed) {
        if (!list.is_array()) return;
        Json kept = Json::array();
        for (auto& item : list) {
            if (allowed(stringOf(item, field))) kept.push_back(std::move(item));
        }
        list = std::move(kept);
    };
    if (rule.grant == GrantRule::SettingsReadAny) {
        Json body = Json::parse(payload, nullptr, false);
        if (!body.is_object() || !body.contains("settings")) {
            payload = R"({"settings":[]})";  // An unknown shape shows nothing.
            return;
        }
        keep(body["settings"], "env_var", [&grants](const std::string& key) { return grants.readsSetting(key); });
        payload = body.dump();
    } else if (rule.grant == GrantRule::SecretsReadAny) {
        if (!result.is_object() || !result.contains("secrets")) {
            result = {{"secrets", Json::array()}};
            return;
        }
        keep(result["secrets"], "name", [&grants](const std::string& name) { return grants.readsSecret(name); });
    }
}

std::vector<std::string> auditMethods(std::span<const std::string> catalogue, std::span<const MethodRule> rules) {
    std::vector<std::string> problems;
    const auto find = [rules](std::string_view method) {
        return std::find_if(rules.begin(), rules.end(), [method](const MethodRule& rule) { return rule.method == method; });
    };
    for (const auto& method : catalogue) {
        if (find(method) == rules.end()) problems.push_back(method + " has no grant rule and no class");
    }
    for (auto it = rules.begin(); it != rules.end(); ++it) {
        const std::string method(it->method);
        if (std::any_of(rules.begin(), it, [&](const MethodRule& other) { return other.method == it->method; })) {
            problems.push_back(method + " has two rules");
        }
        if (it->cls == MethodClass::ProjectScoped && it->scope == ScopeRule::None) {
            problems.push_back(method + " is project-scoped and has no scope rule");
        }
        if (it->cls == MethodClass::UserScoped && it->scope != ScopeRule::None) {
            problems.push_back(method + " is user-scoped and has a scope rule");
        }
        // A project-scoped method open to every session would have no kind or verb check.
        if (it->cls == MethodClass::ProjectScoped && it->grant == GrantRule::None) {
            problems.push_back(method + " is project-scoped and has no grant rule");
        }
        const bool needsArg = it->grant == GrantRule::RowsWrite || it->grant == GrantRule::AssetsWrite ||
                              it->grant == GrantRule::SettingsRead || it->grant == GrantRule::SettingsWrite;
        if (needsArg && it->arg.empty()) problems.push_back(method + " has a grant rule with no kind or key");
    }
    return problems;
}

Result<ManifestFile> readManifest(const std::string& path) {
    // The path is UTF-8 text of hello.app.manifestPath.
    std::ifstream in(wire::pathFromUtf8(path), std::ios::binary);
    if (!in) return Error{Errc::NotFound, "cannot read the app manifest " + path, {}};
    std::stringstream text;
    text << in.rdbuf();
    ManifestFile file;
    file.text = text.str();
    file.sha256 = wire::sha256Hex(file.text);
    return file;
}

} // namespace nodetool::daemon::server
