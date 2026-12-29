#pragma once

#include "common/save_json.h"

#include <cstddef>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// Pure Qt-free C++20 RFC 6902 JSON Patch + unified text diff applier/inverter
// shared by nodetool_extra_cores, nodetool-daemon Wave 2 native undo/redo,
// N-API, and WASM targets.
// Free functions with no mutable state: safe on any thread.
namespace nodetool::document_cores::patch {

struct JsonPatchOutcome {
    bool ok = false;
    bool changed = false;
    std::string errorCode;
    std::string errorMessage;
    std::optional<std::size_t> failedIndex;
    savejson::Ordered document;
    savejson::Ordered inversePatch;
};

struct TextPatchOutcome {
    bool ok = false;
    bool changed = false;
    std::string errorCode;
    std::string errorMessage;
    std::string text;
    std::string unifiedDiff;
    std::string inverseDiff;
};

// RFC 6901 JSON Pointer helpers.
std::string escapeJsonPointerToken(std::string_view token);
bool unescapeJsonPointerToken(std::string_view token, std::string& out);
bool parseJsonPointer(std::string_view pointer, std::vector<std::string>& outTokens);
std::string formatJsonPointer(const std::vector<std::string>& tokens);

// Applies an RFC 6902 JSON Patch array atomically to `doc` and produces the
// exact reverse RFC 6902 patch array in `inversePatch`.
JsonPatchOutcome applyJsonPatch(
    const savejson::Ordered& doc,
    const savejson::Ordered& patchOps);

// Computes a compact, deterministic RFC 6902 JSON Patch array transforming
// `before` into `after`.
savejson::Ordered computeJsonPatch(
    const savejson::Ordered& before,
    const savejson::Ordered& after);

// Parses and applies a stored `'patch'` JSON payload (either a raw RFC 6902
// JSON array or `{"format":"json_patch","ops":[...]}`).
JsonPatchOutcome applyStoredJsonPatchPayload(
    const savejson::Ordered& doc,
    std::string_view payload);

// Converts a JS UTF-16 code-unit offset in `utf8` into a UTF-8 byte offset.
// Returns std::nullopt if the offset is out of range or splits a surrogate pair.
std::optional<std::size_t> utf16OffsetToUtf8Byte(
    std::string_view utf8,
    std::size_t utf16Offset);

// Computes a compact POSIX/Git unified diff (`@@ -a,b +c,d @@`) from `before`
// to `after`, preserving trailing newline semantics via `\ No newline at end of file`.
// Returns an empty string when `before == after`.
std::string computeUnifiedDiff(
    std::string_view before,
    std::string_view after,
    int contextLines = 3);

// Strictly applies a unified diff to `before`, verifying context and deleted
// lines. Also returns `inverseDiff` which reverses the patch losslessly.
TextPatchOutcome applyUnifiedDiff(
    std::string_view before,
    std::string_view diffText);

// Losslessly inverts a unified diff (`applyUnifiedDiff(after, invert(d)) == before`).
// Returns std::nullopt if `diffText` is malformed.
std::optional<std::string> invertUnifiedDiff(std::string_view diffText);

// Applies a 0-based line splice (`startLine`..`startLine + deleteCount`) and
// returns the resulting text plus forward and inverse unified diffs.
TextPatchOutcome applyLineSplice(
    std::string_view before,
    std::size_t startLine,
    std::size_t deleteCount,
    const std::vector<std::string>& insertLines);

// Applies a UTF-16 code-unit range splice (matching JS `string.slice(start, end)`)
// and returns the resulting text plus forward and inverse unified diffs.
TextPatchOutcome applyUtf16RangeSplice(
    std::string_view before,
    std::size_t startUtf16,
    std::size_t endUtf16,
    std::string_view replacement);

// Parses and applies a stored `'patch'` text payload (either a raw unified diff
// or a JSON envelope `{"format":"unified_diff","diff":"..."}` /
// `{"format":"replace","text":"..."}`).
TextPatchOutcome applyStoredTextPatchPayload(
    std::string_view text,
    std::string_view payload);

} // namespace nodetool::document_cores::patch
