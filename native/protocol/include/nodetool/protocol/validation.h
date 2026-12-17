#pragma once

#include <nlohmann/json.hpp>

#include <cstddef>
#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace nodetool::protocol {

// Wire value modeling JS values in JSON validation: std::nullopt represents JS
// `undefined` (absent property or omitted element), while nlohmann::json(nullptr)
// represents JS `null`. Pure value type, thread-safe to copy/move across threads.
using JsValue = std::optional<nlohmann::json>;

// One segment of a Zod issue path: an object property key or array index.
using PathSegment = std::variant<std::string, std::int64_t>;

struct ValidationIssue;

// Unfinalized issue collected during schema validation before message formatting.
// Value type, owning thread only while accumulating into a local vector.
struct RawIssue {
    std::string code;
    std::vector<PathSegment> path;
    std::optional<std::string> message;
    std::optional<std::string> expected;
    std::optional<std::string> received;
    std::optional<std::string> origin;
    std::optional<std::string> format;
    std::optional<std::string> pattern;
    std::optional<std::string> note;
    std::optional<std::string> discriminator;
    std::optional<double> minimum;
    std::optional<double> maximum;
    std::optional<bool> inclusive;
    std::optional<bool> exact;
    std::optional<bool> continueFlag;
    std::optional<nlohmann::json> values;
    std::optional<nlohmann::json> options;
    std::optional<std::vector<std::string>> keys;
    std::optional<std::vector<std::vector<ValidationIssue>>> unionErrors;
    std::optional<std::vector<ValidationIssue>> keyIssues;
    JsValue input;
    std::function<std::optional<std::string>(const RawIssue&)> customMessage;
};

// Finalized Zod 4-compatible validation issue. Pure value type.
struct ValidationIssue {
    std::string code;
    std::vector<PathSegment> path;
    std::string message;
    std::optional<std::string> expected;
    std::optional<std::string> received;
    std::optional<std::string> origin;
    std::optional<std::string> format;
    std::optional<std::string> pattern;
    std::optional<std::string> note;
    std::optional<std::string> discriminator;
    std::optional<double> minimum;
    std::optional<double> maximum;
    std::optional<bool> inclusive;
    std::optional<bool> exact;
    std::optional<nlohmann::json> values;
    std::optional<nlohmann::json> options;
    std::optional<std::vector<std::string>> keys;
    std::optional<std::vector<std::vector<ValidationIssue>>> unionErrors;
    std::optional<std::vector<ValidationIssue>> keyIssues;

    nlohmann::json toJson() const;
};

// Result of validating/normalizing one JSON input against a compiled schema.
// On success, `data` holds the normalized output (defaults applied, unknown keys
// stripped, string overwrites applied). On failure, `issues` matches Zod 4 issues.
struct ValidationResult {
    bool success = false;
    JsValue data;
    std::vector<ValidationIssue> issues;

    // Formats `issues` as a JSON array matching ZodError::issues.
    nlohmann::json issuesJson() const;
};

// Context handed to C++ schema-rule superRefine callbacks (mirrors RuleContext).
struct RefinementContext {
    std::vector<RawIssue>& issues;
    const JsValue& value;

    void addIssue(std::string message) const;
    void addIssue(RawIssue issue) const;
};

// Formats a Zod path as `clips[3].lut` (matches strict-schema.ts formatPath).
std::string formatIssuePath(const std::vector<PathSegment>& path);

// Returns sorted dotted paths of unrecognized keys when every issue is caused by
// unknown keys on a strict schema (including union branches whose only issues are
// unknown keys), or std::nullopt otherwise. Mirrors strict-schema.ts unknownFieldPaths.
std::optional<std::vector<std::string>> unknownFieldPaths(const std::vector<ValidationIssue>& issues);

namespace detail {

// JS `String.prototype.length` (UTF-16 code units) for a UTF-8 string.
std::size_t utf16Length(std::string_view utf8) noexcept;

// Extracts a finite double from a JSON number, or std::nullopt for non-numbers/NaN/Inf.
std::optional<double> finiteNumber(const JsValue& v) noexcept;

// True when `v` is a finite JSON number representing an exact integer.
bool isJsInteger(const JsValue& v) noexcept;

// True when `v` is an exact integer within JS safe integer range [-(2^53-1), 2^53-1].
bool isJsSafeInteger(const JsValue& v) noexcept;

// Exact JS `Number` coercion for numeric string keys (matching /^-?\d+(?:\.\d+)?$/).
bool isNumericRecordKey(std::string_view key) noexcept;

// Fast-path + ECMAScript regex match for Zod string_format regex checks.
bool matchRegex(std::string_view pattern, std::string_view input);

// String overwrite transforms matching generate-schema-checks.ts OVERWRITES.
std::string trimJsString(std::string_view s);
std::string toLowerAscii(std::string_view s);
std::string toUpperAscii(std::string_view s);

// Zod 4 runtime helpers mirroring packages/protocol/src/schema-checks/runtime.ts.
std::string parsedType(const JsValue& data);
std::string lengthOrigin(const JsValue& input);
bool aborted(const std::vector<RawIssue>& issues, std::size_t from) noexcept;
bool explicitlyAborted(const std::vector<RawIssue>& issues, std::size_t from) noexcept;
void prefix(std::vector<RawIssue>& issues, std::size_t from, const PathSegment& key);
ValidationIssue finalizeIssue(const RawIssue& issue);
JsValue intersect(std::vector<RawIssue>& issues, const JsValue& left, const std::vector<RawIssue>& leftIssues,
                  const JsValue& right, const std::vector<RawIssue>& rightIssues, const JsValue& input);

// Helper that wraps a generated parser function into ValidationResult.
ValidationResult runSchemaCheck(const JsValue& input,
                                const std::function<JsValue(JsValue, std::vector<RawIssue>&)>& fn);

} // namespace detail
} // namespace nodetool::protocol
