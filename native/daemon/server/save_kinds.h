#pragma once

#include "save_json.h"
#include "save_sql.h"

#include "nodetool/daemon/wire/errors.h"

#include <nlohmann/json.hpp>

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <variant>
#include <vector>

// What the native save path knows about each document kind (Q25,
// daemon-native-store.md): its table, its structural check, the columns a save
// writes, the timeline merge and the body of its project file. It replaces
// document-kinds.ts and save-rules.ts of document-services for the daemon.
// Values and free functions with no state: each is safe on any thread.
namespace nodetool::daemon::server::savekinds {

using Json = nlohmann::json;
using savejson::Ordered;
using savesql::Cell;
using savesql::Row;

// A document write makes a snapshot when the newest autosave is this old.
constexpr std::int64_t kAutosaveVersionIntervalMs = 5 * 60 * 1000;
// Autosave snapshots kept per document.
constexpr std::int64_t kMaxAutosaveVersions = 20;
// The schema version this daemon writes, for workflow and timeline.
constexpr std::int64_t kDocumentSchemaVersion = 1;
// The label of a version kept before another writer's save (D3).
constexpr std::string_view kKeptRevisionLabel = "Kept before a save from another editor";

enum class Kind : std::uint8_t { Workflow, Timeline, Sketch, Storyboard, Script, JsScript, Application };

// One document kind. Static data.
struct KindInfo {
    Kind kind;
    std::string_view name;      // the save kind, also `document_type` and the mutation kind: "sketch"
    std::string_view wireName;  // the kind of the wire and of events: "image_document"
    std::string_view table;
    std::string_view notFound;
    std::string_view conflict;
    bool revisionColumn;  // the table counts saves in `revision`
    bool versioned;       // the row records `schema_version` and `last_writer_instance`
    // The project file. An empty `directory`: the daemon writes no file of this kind.
    std::string_view directory;
    std::string_view suffix;
    std::string_view format;
    std::string_view untitled;
};

// By the wire kind or the save kind. Null: no such kind.
const KindInfo* findKind(std::string_view name) noexcept;

// A refused save, with the wire error the client gets.
struct Refusal {
    wire::WireError error;
};
Refusal refuse(wire::ErrorCode code, std::string message, Json data = nullptr);

// The identity fields of a save, as the kind's schema reads them.
struct SaveIds {
    std::string id;
    std::string baseUpdatedAt;
    std::string mutationId;
    std::string editingInstance;
};

// The checked body of one save (phase 1). A value.
struct Body {
    Json data;     // as the validator normalized it. A workflow body is as sent.
    Ordered sent;  // as sent, for the key order of a stored document
    // The ops of a timeline save, which its `updated` event carries (G2). Not stored.
    std::optional<Json> ops;
};

// Phase 1, step 1: the structural check of `nodetool_protocol`. A failure in
// which every issue is an unknown key carries `{unknownFields}`.
std::variant<Body, Refusal> checkBody(const KindInfo& kind, const SaveIds& ids, std::string_view payload);

// The version row a workflow save asks for.
struct VersionAsk {
    std::string saveType;
    std::optional<std::string> description;
    std::int64_t maxAutosaves = 0;
};

// The write of one save, decided from the stored row (phase 2, steps 5 and 6).
struct Plan {
    std::vector<std::pair<std::string, Cell>> set;
    // The save writes the document content.
    bool content = false;
    // The save keeps the stored revision as a version (D3).
    bool keepRevision = false;
    std::optional<VersionAsk> version;
};

// The project a workflow save moves the document to, when the body names one.
std::optional<std::string> moveTarget(const KindInfo& kind, const Body& body);

// `writer` is the editing instance bound to the account (writerOf).
std::variant<Plan, Refusal> planSave(const KindInfo& kind, const Row& stored, const Body& body, const std::string& writer);

// The stored document merged with the fields an editor's save sent
// (mergedTimelineDocument). `templateId` and `source` stay the stored ones.
Ordered mergedTimelineDocument(const Ordered& stored, const Json& sent, const Ordered& sentOrder);
// The end of the last clip (timelineDocumentDurationMs).
double timelineDurationMs(const Ordered& document);

// The body of the project file of `row`: the keys after `format`, `version`
// and `id`. Nullopt: the row holds text that is not JSON.
std::optional<Ordered> fileBody(const KindInfo& kind, const Row& row);
// The text of the project file of `row` (documentFileText).
std::optional<std::string> fileText(const KindInfo& kind, const Row& row);
// The row as the content of its edited project file makes it, or the reason
// the content is refused. `body` is the file without `format`, `version` and
// `id`. The checks are the structure checks of the protocol validators: the
// agent checks of the server (node registry, code analysis) do not run here.
std::variant<Row, std::string> rowOfFileEdit(const KindInfo& kind, const Row& row, const Ordered& body);

} // namespace nodetool::daemon::server::savekinds
