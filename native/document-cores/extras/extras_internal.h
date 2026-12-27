#pragma once

#include "common/id_seed.h"
#include "common/patch_engine.h"
#include "common/save_json.h"
#include "extras/extras_core.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <limits>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace nodetool::document_cores::extras::detail {

using savejson::Ordered;

struct OpError {
    std::string code;
    std::string message;
};

struct SingleOpResult {
    bool ok = false;
    bool changed = false;
    OpError error;
    Ordered idMap = Ordered::object();
};

inline bool isLowerHexString(std::string_view s, std::size_t expectedLen) noexcept {
    if (s.size() != expectedLen) {
        return false;
    }
    for (char ch : s) {
        const bool digit = (ch >= '0' && ch <= '9');
        const bool hex = (ch >= 'a' && ch <= 'f');
        if (!digit && !hex) {
            return false;
        }
    }
    return true;
}

inline bool isValidSketchBlobRef(std::string_view ref) noexcept {
    constexpr std::string_view kPrefix = "ntlayer:";
    if (!ref.starts_with(kPrefix)) {
        return false;
    }
    return isLowerHexString(ref.substr(kPrefix.size()), 64U);
}

inline bool isInlineDataUrl(std::string_view text) noexcept {
    std::size_t start = 0;
    while (start < text.size() &&
           (text[start] == ' ' || text[start] == '\t' || text[start] == '\r' || text[start] == '\n')) {
        ++start;
    }
    const std::string_view trimmed = text.substr(start);
    if (trimmed.size() < 5U) {
        return false;
    }
    return (std::tolower(static_cast<unsigned char>(trimmed[0])) == 'd') &&
           (std::tolower(static_cast<unsigned char>(trimmed[1])) == 'a') &&
           (std::tolower(static_cast<unsigned char>(trimmed[2])) == 't') &&
           (std::tolower(static_cast<unsigned char>(trimmed[3])) == 'a') &&
           (trimmed[4] == ':');
}

inline bool isFiniteJsonNumber(const Ordered& v) noexcept {
    if (!v.is_number()) {
        return false;
    }
    const double d = v.get<double>();
    return std::isfinite(d);
}

// Shared representable index upper bound across 64-bit native and 32-bit WASM
// so oversized offsets (such as 4294967296) fail identically on every target.
constexpr std::uint64_t kMaxExtraIndex =
    static_cast<std::uint64_t>(std::numeric_limits<std::uint32_t>::max());

inline bool isNonNegativeIntJson(const Ordered& v, std::size_t& out) noexcept {
    constexpr std::uint64_t kLimit =
        (static_cast<std::uint64_t>(std::numeric_limits<std::size_t>::max()) < kMaxExtraIndex)
            ? static_cast<std::uint64_t>(std::numeric_limits<std::size_t>::max())
            : kMaxExtraIndex;
    if (v.is_number_unsigned()) {
        const auto raw = v.get<std::uint64_t>();
        if (raw > kLimit) {
            return false;
        }
        out = static_cast<std::size_t>(raw);
        return true;
    }
    if (v.is_number_integer()) {
        const auto raw = v.get<std::int64_t>();
        if (raw < 0 || static_cast<std::uint64_t>(raw) > kLimit) {
            return false;
        }
        out = static_cast<std::size_t>(raw);
        return true;
    }
    if (v.is_number_float()) {
        const double d = v.get<double>();
        if (!std::isfinite(d) || d < 0.0 || std::floor(d) != d ||
            d > static_cast<double>(kLimit)) {
            return false;
        }
        out = static_cast<std::size_t>(d);
        return true;
    }
    return false;
}

inline Ordered makeNoOpDelta(ExtraDocumentKind kind) {
    Ordered delta = Ordered::object();
    delta["kind"] = std::string(extraDocumentKindName(kind));
    return delta;
}

// Reorders `arr` deterministically using an ordered list of keys and a lookup map
// (never iterating unordered_map). Rejects non-string or duplicate entries in
// `orderArr`. Unspecified rows are appended in their original document order.
template <typename KeyFn>
inline bool reorderArrayDeterministically(
    Ordered& arr,
    const Ordered& orderArr,
    KeyFn&& keyOf,
    OpError& err,
    std::string_view label) {
    if (!orderArr.is_array()) {
        err = OpError{"invalid_delta", std::string(label) + " order must be an array"};
        return false;
    }
    std::vector<std::string> origOrder;
    origOrder.reserve(arr.size());
    std::unordered_map<std::string, Ordered> byId;
    byId.reserve(arr.size());
    std::unordered_set<std::string> seenOrig;
    Ordered unkeyed = Ordered::array();
    for (auto& item : arr) {
        std::string key = keyOf(item);
        if (key.empty() || !seenOrig.insert(key).second) {
            unkeyed.push_back(std::move(item));
            continue;
        }
        origOrder.push_back(key);
        byId.emplace(std::move(key), std::move(item));
    }

    std::unordered_set<std::string> seenOrder;
    Ordered reordered = Ordered::array();
    for (const auto& idVal : orderArr) {
        if (!idVal.is_string()) {
            err = OpError{"invalid_delta", std::string(label) + " order entries must be strings"};
            return false;
        }
        const std::string id = idVal.get<std::string>();
        if (!seenOrder.insert(id).second) {
            err = OpError{"invalid_delta", std::string(label) + " order contains duplicate id: " + id};
            return false;
        }
        auto it = byId.find(id);
        if (it != byId.end()) {
            reordered.push_back(std::move(it->second));
            byId.erase(it);
        }
    }

    for (const auto& id : origOrder) {
        auto it = byId.find(id);
        if (it != byId.end()) {
            reordered.push_back(std::move(it->second));
            byId.erase(it);
        }
    }
    for (auto& item : unkeyed) {
        reordered.push_back(std::move(item));
    }
    arr = std::move(reordered);
    return true;
}

inline bool isReservedJsKey(std::string_view key) noexcept {
    return key == "__proto__" || key == "constructor" || key == "prototype";
}

// Resolves `inputId` against `candidates` using Resource ID Principles:
// exact match first; otherwise exact 12-char lowercase hex prefix matching
// uniquely against 32-char lowercase hex candidate IDs.
inline std::optional<std::size_t> resolveIdIndex(
    const std::vector<std::string>& candidates,
    std::string_view inputId,
    OpError& err,
    std::string_view entityLabel) {
    for (std::size_t i = 0; i < candidates.size(); ++i) {
        if (candidates[i] == inputId) {
            return i;
        }
    }
    if (isLowerHexString(inputId, 12U)) {
        std::optional<std::size_t> match;
        for (std::size_t i = 0; i < candidates.size(); ++i) {
            if (isLowerHexString(candidates[i], 32U) && candidates[i].starts_with(inputId)) {
                if (match.has_value()) {
                    err = OpError{"ambiguous_id", std::string(entityLabel) + " prefix is ambiguous: " + std::string(inputId)};
                    return std::nullopt;
                }
                match = i;
            }
        }
        if (match.has_value()) {
            return match;
        }
    }
    err = OpError{"not_found", std::string(entityLabel) + " not found: " + std::string(inputId)};
    return std::nullopt;
}

inline Ordered deepMergeObjects(const Ordered& base, const Ordered& patch) {
    if (!base.is_object() || !patch.is_object()) {
        return patch;
    }
    Ordered out = base;
    for (const auto& [key, val] : patch.items()) {
        if (val.is_object() && out.contains(key) && out[key].is_object()) {
            out[key] = deepMergeObjects(out[key], val);
        } else {
            out[key] = val;
        }
    }
    return out;
}

// ── Per-kind reducer interfaces ─────────────────────────────────────────────

// 1. Sketch (image_document)
Ordered makeDefaultSketchDocument();
bool initSketchDocument(const Ordered& parsed, Ordered& outDoc, bool& outWrapped, OpError& err);
SingleOpResult executeSketchOp(Ordered& doc, bool wrapped, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex);
Ordered computeSketchDelta(const Ordered& before, const Ordered& after, bool wrapped);
bool applySketchDelta(Ordered& doc, bool wrapped, const Ordered& delta, OpError& err);

// 2. Application
Ordered makeDefaultApplicationDocument();
bool initApplicationDocument(const Ordered& parsed, Ordered& outDoc, bool& outWrapped, OpError& err);
SingleOpResult executeApplicationOp(Ordered& doc, bool wrapped, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex);
Ordered computeApplicationDelta(const Ordered& before, const Ordered& after, bool wrapped);
bool applyApplicationDelta(Ordered& doc, bool wrapped, const Ordered& delta, OpError& err);

// 3. JsScript
Ordered makeDefaultJsScriptDocument();
bool initJsScriptDocument(const Ordered& parsed, Ordered& outDoc, bool& outWrapped, OpError& err);
SingleOpResult executeJsScriptOp(Ordered& doc, bool wrapped, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex);
Ordered computeJsScriptDelta(const Ordered& before, const Ordered& after, bool wrapped);
bool applyJsScriptDelta(Ordered& doc, bool wrapped, const Ordered& delta, OpError& err);

// 4. Game
Ordered makeDefaultGameDocument();
bool initGameDocument(const Ordered& parsed, Ordered& outDoc, bool& outWrapped, OpError& err);
SingleOpResult executeGameOp(Ordered& doc, bool wrapped, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex);
Ordered computeGameDelta(const Ordered& before, const Ordered& after, bool wrapped);
bool applyGameDelta(Ordered& doc, bool wrapped, const Ordered& delta, OpError& err);

// 5. Model3d
Ordered makeDefaultModel3dDocument();
bool initModel3dDocument(const Ordered& parsed, Ordered& outDoc, bool& outWrapped, OpError& err);
SingleOpResult executeModel3dOp(Ordered& doc, bool wrapped, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex);
Ordered computeModel3dDelta(const Ordered& before, const Ordered& after, bool wrapped);
bool applyModel3dDelta(Ordered& doc, bool wrapped, const Ordered& delta, OpError& err);

// 6. TextDocument
Ordered makeDefaultTextDocument();
bool initTextDocument(const Ordered& parsed, Ordered& outDoc, bool& outWrapped, OpError& err);
SingleOpResult executeTextDocumentOp(Ordered& doc, bool wrapped, const Ordered& op, std::string_view idSeed, std::uint64_t batchOpIndex);
Ordered computeTextDocumentDelta(const Ordered& before, const Ordered& after, bool wrapped);
bool applyTextDocumentDelta(Ordered& doc, bool wrapped, const Ordered& delta, OpError& err);

} // namespace nodetool::document_cores::extras::detail
