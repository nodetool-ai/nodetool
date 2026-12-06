#pragma once

#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/errors.h"
#include "nodetool/daemon/wire/messages.h"

#include <nlohmann/json.hpp>

#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

// The grants of daemon.md section 5: the grant set of a session, the rule of
// every method, and the checks the dispatcher runs before a request enters
// the scheduler. No state and no IO, apart from readManifest.
namespace nodetool::daemon::server {

// The projects one request may touch (5.4). An immutable value: a request
// keeps the Scope it was accepted with.
struct Scope {
    std::string ownerId;
    bool all = true;
    std::vector<std::string> projects;  // used when `all` is false

    bool covers(std::string_view projectId) const noexcept;
    // The `scope` input of an operation: {"projects": "*"} or {"projects": [ids]}.
    nlohmann::json toJson() const;
    bool operator==(const Scope&) const = default;
};

// The effective grants of one session (5.1). An immutable value. A trusted
// session holds every grant. A mini session holds what `capabilities.data` of
// its manifest turns on.
class GrantSet {
public:
    enum class Projects : std::uint8_t { All, Session, List };

    static GrantSet trusted();
    // From the text of an app's manifest.json. Errc::Invalid for a manifest
    // that does not parse or names an unknown kind. A manifest without
    // `capabilities.data` grants nothing.
    static Result<GrantSet> fromManifest(std::string_view manifestText);

    bool isTrusted() const noexcept { return m_trusted; }
    Projects projectsMode() const noexcept { return m_projectsMode; }
    // `sessionProject`: hello.projectId or the last session.setProject. Empty: none.
    Scope scope(std::string ownerId, std::string_view sessionProject) const;
    // welcome.grants and the result of session.setProject and session.updateManifest.
    nlohmann::json toJson(std::string_view sessionProject) const;

    bool readsDocument(std::string_view kind) const noexcept;
    bool writesDocument(std::string_view kind) const noexcept;
    // documents.read for a document kind, rows.read for any other kind.
    bool readsKind(std::string_view kind) const noexcept;
    bool writesRow(std::string_view kind) const noexcept;
    bool writesAsset(std::string_view part) const noexcept;
    bool readsAnySetting() const noexcept { return m_trusted || !m_settingsRead.empty(); }
    bool readsSetting(std::string_view key) const noexcept;
    bool writesSetting(std::string_view key) const noexcept;
    bool readsAnySecret() const noexcept { return m_trusted || !m_secretsRead.empty(); }
    bool readsSecret(std::string_view name) const noexcept;
    bool writesSecret(std::string_view name) const noexcept;
    // Whether session.setProject may name `projectId`.
    bool allowsSessionProject(std::string_view projectId) const noexcept;

private:
    bool m_trusted = false;
    Projects m_projectsMode = Projects::List;
    std::vector<std::string> m_projects;
    std::vector<std::string> m_readDocuments;
    std::vector<std::string> m_writeDocuments;
    std::vector<std::string> m_readRows;
    std::vector<std::string> m_writeRows;
    std::vector<std::string> m_assetsWrite;
    std::vector<std::string> m_settingsRead;   // exact keys, or a prefix that ends in '*'
    std::vector<std::string> m_settingsWrite;
    std::vector<std::string> m_secretsRead;    // exact names
    std::vector<std::string> m_secretsWrite;
};

// The two classes of 5.4.
enum class MethodClass : std::uint8_t {
    UserScoped,     // no project rule: the verb, key and name grants are the whole check
    ProjectScoped,  // the project rule of its ScopeRule applies
};

// How the dispatcher decides the verb, kind, key and name grant of a method.
enum class GrantRule : std::uint8_t {
    None,              // every session
    TrustedOnly,
    MiniOnly,
    DocumentsRead,     // documents.read on params.kind
    DocumentsWrite,    // documents.write on params.kind
    KindRead,          // documents.read or rows.read on params.kind
    RowsRead,          // rows.read on the kind in `arg`
    RowsWrite,         // rows.write on the kind in `arg`
    AssetsWrite,       // assets.write on one of the parts in `arg`, split at '|'
    AssignDocument,    // documents.write on params.type, or rows.write entity
    SettingsReadAny,   // any settings.read. The reply is filtered to the granted keys.
    SettingsRead,      // settings.read on the key in `arg`
    SettingsWriteKeys, // settings.write on every key of payload.settings
    SettingsReadKeys,  // settings.read on every key of payload.keys
    SettingsDeleteKeys, // settings.write on every key of payload.keys
    SettingsWrite,     // settings.write on the key in `arg`
    SecretsReadAny,    // any secrets.read. The reply is filtered to the granted names.
    SecretsRead,       // secrets.read on params.name
    SecretsWrite,      // secrets.write on params.name
    SubscribeKinds,    // a read grant on every kind of params.kinds
    SessionProject,    // params.projectId inside the `projects` grant
};

// How a project-scoped method holds the project grant.
enum class ScopeRule : std::uint8_t {
    None,            // user-scoped methods only
    OperationInput,  // the operation takes the `scope` input and checks the row it loads
    Dispatcher,      // the dispatcher checks the filter, and every event before it is queued
    NotYet,          // the operation takes no scope yet: grant_denied unless every project is in scope
};

struct MethodRule {
    std::string_view method;
    MethodClass cls = MethodClass::ProjectScoped;
    GrantRule grant = GrantRule::TrustedOnly;
    std::string_view arg;
    ScopeRule scope = ScopeRule::NotYet;
};

// Every method of the catalogue (section 7), with `daemon.stop`.
std::span<const MethodRule> methodRules() noexcept;
// Null for a method with no rule. The dispatcher refuses such a method.
const MethodRule* findMethodRule(std::string_view method) noexcept;

// The dispatcher's check of one request (5.4, first row). Nullopt: accepted.
// `payload` is the request payload, which only the three settings key rules read.
std::optional<wire::WireError> authorize(const GrantSet& grants, const Scope& scope, const MethodRule& rule,
                                         const nlohmann::json& params, std::string_view payload);

// Whether a session may get `event` (5.4, last row). A mark is not an event.
// An event that names no project reaches a session with every project in
// scope, and any session as a kind-wide resync. A `message` event carries the
// project of its thread, which the operation that makes it sets.
bool coversEvent(const GrantSet& grants, const Scope& scope, const wire::ChangeEvent& event) noexcept;
// Whether a session may hold a subscription with this filter.
bool coversSubscription(const GrantSet& grants, const Scope& scope, const wire::SubscribeParams& filter) noexcept;

// Removes what the session may not read from the reply of a method whose rule
// is SettingsReadAny (payload {settings: [{env_var}]}) or SecretsReadAny
// (result {secrets: [{name}]}). Other replies stay as they are.
void filterReply(const GrantSet& grants, const MethodRule& rule, nlohmann::json& result, std::string& payload);

// The audit of section 12, row S4. `catalogue` is every method name that the
// plan or the dispatcher's source names. Returns one line for each method
// with no rule, each rule with no grant rule for its class, and each
// project-scoped rule with no scope rule. Empty: the audit passes.
std::vector<std::string> auditMethods(std::span<const std::string> catalogue, std::span<const MethodRule> rules);

// The manifest of a mini session: its text and the lowercase hex SHA-256 of its bytes.
struct ManifestFile {
    std::string text;
    std::string sha256;
};
// Errc::NotFound when the file cannot be read.
Result<ManifestFile> readManifest(const std::string& path);

} // namespace nodetool::daemon::server
