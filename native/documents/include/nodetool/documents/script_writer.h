#pragma once

#include <nodetool/core/result.h>

#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::documents {

// Computes a safe filename stem matching save_files.cpp::fileStem (Windows reserved
// names, refused characters, whitespace collapsing, 100-codepoint limit, fallback).
// Stateless and thread-safe.
std::string scriptFileStem(std::string_view name, std::string_view untitled = "Untitled script");

// Allocates a safe relative project path `Scripts/<stem>[-N].script.json` that does
// not collide (case-insensitively) with `takenFileNamesLower` (filenames in `Scripts/`)
// or `recordedPathsLower` (relative paths recorded by other scripts in the project).
// Stateless and thread-safe.
Result<std::string> allocateScriptFilePath(std::string_view name,
                                           const std::set<std::string>& takenFileNamesLower,
                                           const std::set<std::string>& recordedPathsLower);

// Formats a `.script.json` project file matching save_kinds.cpp::fileText.
// Stateless and thread-safe.
Result<std::string> formatScriptProjectFile(std::string_view id, std::string_view documentJson);

struct ParsedScriptFile {
    std::string id;            // empty when omitted from the file envelope
    std::string documentJson;  // validated JSON object text
};

// Parses and validates a `.script.json` project file against the envelope contract
// (`format == "nodetool.script"`, `version == 1`, matching optional `id`) and
// `nodetool::protocol::scripts::validate_scriptDocument`.
// Stateless and thread-safe.
Result<ParsedScriptFile> parseAndValidateScriptProjectFile(std::string_view fileText,
                                                           std::string_view expectedId);

struct ScriptMergeResult {
    bool merged = false;
    std::string documentJson;             // populated when merged == true
    std::vector<std::string> conflicts;   // conflicting field paths when merged == false
};

// Three-way merges `diskDocumentJson` (validated external file edit) and
// `incomingDocumentJson` (optional client document edit; nullopt for metadata-only
// saves) relative to `baseDocumentJson` (the stored SQLite document).
// - Formatting-only differences (disk == base semantically) resolve cleanly.
// - Metadata-only saves (incoming absent or == base) adopt the valid disk document.
// - Disjoint object fields and ID-keyed arrays (`cast`, `sections`, `lines`, `takes`)
//   merge cleanly and are re-validated with `validate_scriptDocument`.
// - Overlapping conflicting edits report `merged = false` with conflicting field paths.
// Stateless and thread-safe.
Result<ScriptMergeResult> mergeScriptDocuments(std::string_view baseDocumentJson,
                                               std::string_view diskDocumentJson,
                                               std::optional<std::string_view> incomingDocumentJson);

} // namespace nodetool::documents
