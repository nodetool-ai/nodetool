#pragma once

#include <nodetool/core/result.h>
#include <nodetool/documents/documents.h>

#include <cstdint>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::documents {

// Static metadata for each document kind persisted as a JSON project file over `rows.write`.
// Stateless POD; safe to read from any thread.
struct DocumentFileSpec {
    DocumentKind kind;
    std::string_view wireName;         // descriptor kind / ChangeEvent kind (e.g. "timeline")
    std::string_view table;            // SQLite table name (e.g. "timeline_sequences")
    std::string_view directory;        // project subfolder (e.g. "Timelines")
    std::string_view suffix;           // filename suffix (e.g. ".timeline.json")
    std::string_view format;           // envelope "format" value (e.g. "nodetool.timeline")
    std::string_view untitled;         // fallback stem when name sanitizes empty
    std::string_view notFoundMessage;  // error message when row is absent
    std::string_view refDocumentType;  // `replaceRefs` document_type value
    std::string_view contentType;      // MIME type when staging project file
    bool hasRevisionColumn;            // table has integer `revision` column incremented on save
    bool hasSchemaVersion;             // table has `schema_version` column with non-downgrade guard
    bool hasWriter;                    // table has `last_writer_instance` column
};

// Returns the generic-store spec for `kind`, or nullptr when the kind cannot be
// written natively (e.g. `ImageDocument` when built without the OpenRaster codec).
// Stateless and thread-safe.
const DocumentFileSpec* documentFileSpec(DocumentKind kind) noexcept;

// Computes a safe filename stem matching save_files.cpp::fileStem (Windows reserved
// names, refused characters, whitespace collapsing, 100-codepoint limit, fallback).
// Stateless and thread-safe.
std::string documentFileStem(std::string_view name, std::string_view untitled);

// Allocates a safe relative project path `<Dir>/<stem>[-N]<suffix>` for `kind` that does
// not collide (case-insensitively) with `takenFileNamesLower` (filenames in `<Dir>/`)
// or `recordedPathsLower` (relative paths recorded by other documents of `kind` in the project).
// Stateless and thread-safe.
Result<std::string> allocateDocumentFilePath(DocumentKind kind,
                                             std::string_view name,
                                             const std::set<std::string>& takenFileNamesLower,
                                             const std::set<std::string>& recordedPathsLower);

// Fields carried in a document kind's JSON project file (mirroring save_kinds.cpp::fileBody).
// Plain value type with no JSON header dependency; safe to pass across threads.
struct ProjectFileData {
    std::string id;
    std::string documentJson;                 // Script, Storyboard, JsScript, Application, Timeline
    std::optional<std::string> description;   // Application, Workflow
    std::optional<std::int64_t> fps;          // Timeline
    std::optional<std::int64_t> width;        // Timeline
    std::optional<std::int64_t> height;       // Timeline, ImageDocument
    std::optional<std::int64_t> durationMs;   // Timeline
    std::optional<std::string> backgroundColor;  // ImageDocument
    std::optional<std::string> workflowId;       // ImageDocument (nullable)
    std::string graphJson;                    // Workflow (JSON object text)
    std::string tagsJson;                     // Workflow (JSON array text; defaults to "[]")
    std::optional<std::string> runMode;       // Workflow (nullable)
    std::optional<std::string> settingsJson;  // Workflow (JSON object text or nullopt)
};

// Optional client edits supplied on a save request, used during 3-way merge on `file_changed`.
struct DocumentIncomingEdits {
    std::optional<std::string> documentJson;
    std::optional<std::string> description;
    std::optional<std::int64_t> fps;
    std::optional<std::int64_t> width;
    std::optional<std::int64_t> height;
    std::optional<std::int64_t> durationMs;
    std::optional<std::string> backgroundColor;
    std::optional<std::string> graphJson;
    std::optional<std::string> tagsJson;
    bool hasRunMode = false;
    std::optional<std::string> runMode;
    bool hasSettings = false;
    std::optional<std::string> settingsJson;
};

// Formats a JSON project file matching save_kinds.cpp::fileText for `kind`.
// Stateless and thread-safe.
Result<std::string> formatDocumentProjectFile(DocumentKind kind, const ProjectFileData& data);

// Parses and validates a JSON project file for `kind` against its envelope contract
// (`format`, `version == 1`, optional matching `id`) and the kind's `nodetool_protocol` validator.
// Stateless and thread-safe.
Result<ProjectFileData> parseAndValidateDocumentProjectFile(DocumentKind kind,
                                                            std::string_view fileText,
                                                            std::string_view expectedId);

struct DocumentMergeResult {
    bool merged = false;
    ProjectFileData data;
    std::vector<std::string> conflicts;
};

// Three-way merges `disk` (validated external file edit) and `incoming` (optional client edits)
// relative to `base` (the stored SQLite row).
// - Formatting-only differences (disk == base semantically, R2) resolve cleanly.
// - Metadata-only saves adopt validated external content edits.
// - Disjoint object fields and ID-keyed arrays merge cleanly and are re-validated with `nodetool_protocol`.
// - Overlapping conflicting edits report `merged = false` with conflicting field paths.
// Stateless and thread-safe.
Result<DocumentMergeResult> mergeDocumentProjectFile(DocumentKind kind,
                                                     const ProjectFileData& base,
                                                     const ProjectFileData& disk,
                                                     const DocumentIncomingEdits& incoming);

// Merges an incoming timeline `document` patch onto `storedDocJson` matching
// save_kinds.cpp::mergedTimelineDocument (preserving `templateId` and `source`;
// null fields keep stored values except `camera2d: null` clears camera2d).
// Optionally computes `timelineDurationMs` into `outDurationMs`.
// Stateless and thread-safe.
Result<std::string> mergeTimelineDocumentForSave(std::string_view storedDocJson,
                                                 std::string_view sentDocJson,
                                                 std::int64_t* outDurationMs = nullptr);

// Validates a timeline save `ops` JSON value matching save_kinds.cpp::opsOf.
// Returns nullopt for null, empty array, or payloads exceeding 256 KiB.
// Stateless and thread-safe.
Result<std::optional<std::string>> validateTimelineOpsJson(std::string_view opsJson);

// Enforces save_kinds.cpp:384-391: an ordinary Application update cannot drop `"recipe"`
// metadata present in `storedDocJson`.
// Stateless and thread-safe.
Result<void> checkApplicationRecipePreserved(std::string_view storedDocJson,
                                             std::string_view incomingDocJson);

} // namespace nodetool::documents
