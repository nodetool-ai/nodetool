#pragma once

#include <nlohmann/json.hpp>

#include <cstddef>
#include <string>
#include <string_view>

// JSON text as JavaScript writes it, shared by nodetool-daemon and every
// document core target (static C++20, N-API, WASM).
// Free functions with no mutable state: safe on any thread.
namespace nodetool::document_cores::savejson {

// Keeps the key order of the text it was parsed from.
using Ordered = nlohmann::ordered_json;

// Maximum nesting depth permitted by parseStrict() and checkDepth() so
// serialization and DOM traversal remain safe on the 256 KiB WASM stack.
constexpr std::size_t kMaxJsonDepth = 128;

// Returns true iff `s` is strictly valid RFC 3629 UTF-8 (rejects overlong
// encodings, UTF-16 surrogate halves U+D800..U+DFFF, and code points > U+10FFFF).
bool isValidUtf8(std::string_view s) noexcept;

// Returns `s` with every invalid UTF-8 byte sequence replaced by U+FFFD.
std::string sanitizeUtf8(std::string_view s);

// Iteratively checks that container nesting depth in `value` does not exceed
// `maxDepth`. Scalars have depth 0; `[]` and `{}` have depth 1.
bool checkDepth(const Ordered& value, std::size_t maxDepth = kMaxJsonDepth) noexcept;

// Strictly parses length-delimited JSON `input`: rejects embedded raw NUL bytes,
// invalid UTF-8, nesting depth > `maxDepth`, integer tokens overflowing signed
// or unsigned 64-bit range, syntax errors, and trailing tokens.
// Valid escaped `\u0000` inside JSON strings is preserved.
bool parseStrict(
    std::string_view input,
    Ordered& out,
    std::string& errorMessage,
    std::size_t maxDepth = kMaxJsonDepth) noexcept;

// Iterative order-independent object equality preserving array order and
// RFC 8259 numeric equality across int/uint/float representations.
bool jsonSemanticEqual(const Ordered& a, const Ordered& b) noexcept;

// Locale-independent ECMA-262 Number::toString of a finite IEEE-754 double.
// Returns "0" for +0.0 and -0.0, and "null" for NaN and +/-Infinity.
std::string jsNumber(double value);

// Exact JSON serialization: preserves signed and unsigned 64-bit integers as
// exact decimal literals while keeping ECMA-262 key ordering, escaping,
// indentation, and finite IEEE-754 double formatting. `indent` is clamped to
// [0, 10]; 0 gives the compact form.
std::string stringifyExact(const Ordered& value, int indent = 0);

// Explicit ECMA-262 JSON.stringify(value, null, indent) compatibility mode:
// rounds integers outside [-2^53+1, 2^53-1] through IEEE-754 double like JS.
std::string stringifyJsCompat(const Ordered& value, int indent = 0);

// Compatibility alias for stringifyJsCompat(). Persistence, delta, revision,
// and precision-sensitive equality paths must use stringifyExact().
std::string stringify(const Ordered& value, int indent = 0);

// `value` with the key order of `preferred` wherever both hold equal JSON.
// Validators may return sorted keys; a document keeps the order its writer sent.
Ordered inOrderOf(const nlohmann::json& value, const Ordered& preferred);

} // namespace nodetool::document_cores::savejson
