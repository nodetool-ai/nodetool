#pragma once

#include "nodetool/daemon/client.h"

#include <nodetool/core/lane.h>
#include <nodetool/documents/documents.h>

#include <nlohmann/json.hpp>

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>

namespace nodetool::daemon {

// Lightweight callable view of a daemon Client (or Client::State) so Client::moduleCall()
// can dispatch generic settings ops without holding a shared_ptr<Client> cycle.
struct RawClientAdapter {
    std::function<Op<Reply>(std::string, nlohmann::json, Bytes, CallOptions)> call;
    std::function<bool(std::string_view)> supports;
    std::function<std::shared_ptr<Lane>()> workLane;
    std::function<void(std::function<void(std::function<void()>)>)> enqueueMessageCreate;
    // Empty argument returns the client's monotonic created_at floor; a non-empty ISO-8601 UTC
    // timestamp advances the floor if greater and returns the resulting floor.
    std::function<std::string(std::string_view)> messageCreatedAtFloor;
    std::string userId;
    std::string instanceId;
};

// Creates a lifetime-safe RawClientAdapter backed by `weak_ptr<Client::State>`.
RawClientAdapter makeRawAdapter(const Client& client);

// Fetches a single row by full ID via `rows.get`, or resolves an exact 12-character
// lowercase hex prefix uniquely via `rows.list` (returning `null` payload on 0 matches
// and `Errc::Invalid` on ambiguity, matching Resource ID Principles).
Op<Reply> getRowGeneric(const RawClientAdapter& adapter, std::string kind, std::string id, nlohmann::json columns,
                        CallOptions options = {});

// Shared T6 generic-store operations over `rows.get`, `rows.list`, and `rows.write`
// (with legacy RPC fallback when `store.generic.v1` / `rows.replace_refs.v1` is absent
// or on unsent reconnect downgrade). All free functions are stateless and thread-safe.

// Returns true when `client` advertises the generic capabilities needed to serve
// `method` via `callGenericOrLegacy()` without legacy store handlers.
bool supportsGenericMethod(const Client& client, std::string_view method) noexcept;

// Shapes a raw SQLite row JSON from `rows.get` (with explicit `columns`) into the
// canonical `documents.load` / `rows.loadDocument` response JSON for `kind`.
Result<nlohmann::ordered_json> shapeLoadedDocumentRow(documents::DocumentKind kind, std::string_view userId,
                                              const nlohmann::json& row);

// Loads a document envelope via generic `rows.get` + shaping when `store.generic.v1`
// is advertised; falls back to legacy `documents.load` otherwise.
Op<documents::DocumentEnvelope> loadDocumentGenericOrLegacy(const std::shared_ptr<Client>& client,
                                                            documents::DocumentKind kind, std::string id,
                                                            Priority priority = Priority::Interactive);

// Creates a document via generic `rows.write` (`put` + `replaceRefs` + initial project
// file staging) when `store.generic.v1` + `rows.replace_refs.v1` are advertised;
// falls back to legacy `documents.create` otherwise.
Op<documents::DocumentEnvelope> createDocumentGenericOrLegacy(const std::shared_ptr<Client>& client,
                                                              const std::shared_ptr<Lane>& work,
                                                              documents::DocumentKind kind, std::string projectId,
                                                              Bytes input);

// Removes a document via generic `rows.write` (`delete` with descriptor cascades +
// verified project file removal on `work`) when `store.generic.v1` is advertised;
// falls back to legacy `documents.remove` otherwise.
Op<void> removeDocumentGenericOrLegacy(const std::shared_ptr<Client>& client, const std::shared_ptr<Lane>& work,
                                       documents::DocumentKind kind, std::string id);

// Handles `settings.list`, `settings.get`, `settings.update`, `settings.delete`,
// `settings.toolRules`, and `settings.setToolRule` over generic `setting` rows
// (`rows.list` / `rows.write`) when `store.generic.v1` is advertised (and for
// `settings.list`, when `settings.v1` is absent). Returns nullopt if `method` is
// not handled generically.
std::optional<Op<Bytes>> tryCallSettingsGeneric(const RawClientAdapter& adapter, std::string_view method,
                                                std::string_view inputJson, Priority priority);
std::optional<Op<Bytes>> tryCallSettingsGeneric(const std::shared_ptr<Client>& client, std::string_view method,
                                                std::string_view inputJson, Priority priority);

// Handles `threads.create`, `threads.update`, `threads.remove`, `threads.delete`, and
// `messages.create` over generic rows when `store.generic.v1` is advertised. Returns
// nullopt if `method` is not handled generically.
std::optional<Op<Bytes>> tryCallChatGeneric(const RawClientAdapter& adapter, std::string_view method,
                                            const std::string& inputJson, Priority priority);

// Dispatches a T6 method (`documents.create`/`remove`/`rename`, `projects.create`/
// `update`/`remove`/`assignDocument`, `workflows.create`/`remove`, `assets.updateMetadata`/
// `createFolder`/`delete`, `settings.*`) over generic `rows.*` when `store.generic.v1`
// (+ `rows.replace_refs.v1` where needed) is advertised, falling back cleanly to legacy
// `client->call(method, ...)` when absent or on unsent downgrade.
Op<Reply> callGenericOrLegacy(const std::shared_ptr<Client>& client, const std::shared_ptr<Lane>& work,
                              std::string method, nlohmann::json params, Bytes payload = {},
                              CallOptions options = {});

} // namespace nodetool::daemon
