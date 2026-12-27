#include "common/patch_engine.h"

#include <algorithm>
#include <charconv>
#include <cstdint>
#include <iterator>
#include <limits>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::document_cores::patch {

namespace {

using savejson::Ordered;

constexpr std::string_view kNoNewlineMarker = "\\ No newline at end of file";
constexpr int kMaxMyersDistance = 1024;

bool parseArrayIndex(std::string_view token, std::size_t& outIndex) {
    if (token.empty()) {
        return false;
    }
    if (token.size() > 1U && token[0] == '0') {
        return false;
    }
    for (char ch : token) {
        if (ch < '0' || ch > '9') {
            return false;
        }
    }
    std::size_t parsed = 0;
    const auto [ptr, ec] = std::from_chars(token.data(), token.data() + token.size(), parsed);
    if (ec != std::errc{} || ptr != token.data() + token.size()) {
        return false;
    }
    outIndex = parsed;
    return true;
}

Ordered* resolveParent(
    Ordered& root,
    const std::vector<std::string>& tokens,
    std::string& errorMessage) {
    Ordered* cur = &root;
    for (std::size_t i = 0; i + 1U < tokens.size(); ++i) {
        const std::string& tok = tokens[i];
        if (cur->is_object()) {
            auto it = cur->find(tok);
            if (it == cur->end()) {
                errorMessage = "JSON pointer parent key not found: " + tok;
                return nullptr;
            }
            cur = &(*it);
        } else if (cur->is_array()) {
            std::size_t idx = 0;
            if (!parseArrayIndex(tok, idx) || idx >= cur->size()) {
                errorMessage = "JSON pointer parent array index out of bounds: " + tok;
                return nullptr;
            }
            cur = &((*cur)[idx]);
        } else {
            errorMessage = "JSON pointer traverses non-container at token: " + tok;
            return nullptr;
        }
    }
    return cur;
}

const Ordered* resolveConstTarget(
    const Ordered& root,
    const std::vector<std::string>& tokens,
    std::string& errorMessage) {
    const Ordered* cur = &root;
    for (const std::string& tok : tokens) {
        if (cur->is_object()) {
            auto it = cur->find(tok);
            if (it == cur->end()) {
                errorMessage = "JSON pointer key not found: " + tok;
                return nullptr;
            }
            cur = &(*it);
        } else if (cur->is_array()) {
            std::size_t idx = 0;
            if (!parseArrayIndex(tok, idx) || idx >= cur->size()) {
                errorMessage = "JSON pointer array index out of bounds: " + tok;
                return nullptr;
            }
            cur = &((*cur)[idx]);
        } else {
            errorMessage = "JSON pointer traverses non-container at token: " + tok;
            return nullptr;
        }
    }
    return cur;
}

Ordered makePatchOp(
    std::string_view opName,
    std::string_view path,
    std::optional<Ordered> value = std::nullopt) {
    Ordered op = Ordered::object();
    op["op"] = std::string(opName);
    op["path"] = std::string(path);
    if (value.has_value()) {
        op["value"] = std::move(*value);
    }
    return op;
}

bool applyAdd(
    Ordered& doc,
    std::string_view path,
    const std::vector<std::string>& tokens,
    const Ordered& value,
    std::vector<Ordered>& inverseOps,
    std::string& errorMessage) {
    if (tokens.empty()) {
        Ordered oldRoot = doc;
        doc = value;
        inverseOps.push_back(makePatchOp("replace", "", std::move(oldRoot)));
        return true;
    }
    Ordered* parent = resolveParent(doc, tokens, errorMessage);
    if (parent == nullptr) {
        return false;
    }
    const std::string& leaf = tokens.back();
    if (parent->is_object()) {
        auto it = parent->find(leaf);
        if (it != parent->end()) {
            Ordered oldVal = *it;
            *it = value;
            inverseOps.push_back(makePatchOp("replace", path, std::move(oldVal)));
        } else {
            (*parent)[leaf] = value;
            inverseOps.push_back(makePatchOp("remove", path));
        }
        return true;
    }
    if (parent->is_array()) {
        std::size_t insertIdx = 0;
        if (leaf == "-") {
            insertIdx = parent->size();
            parent->push_back(value);
        } else {
            if (!parseArrayIndex(leaf, insertIdx) || insertIdx > parent->size()) {
                errorMessage = "JSON patch add array index out of bounds: " + leaf;
                return false;
            }
            parent->insert(parent->begin() + static_cast<std::ptrdiff_t>(insertIdx), value);
        }
        std::vector<std::string> invTokens = tokens;
        invTokens.back() = std::to_string(insertIdx);
        inverseOps.push_back(makePatchOp("remove", formatJsonPointer(invTokens)));
        return true;
    }
    errorMessage = "JSON patch add parent is not an object or array";
    return false;
}

bool applyRemove(
    Ordered& doc,
    std::string_view path,
    const std::vector<std::string>& tokens,
    Ordered& removedOut,
    std::vector<Ordered>& inverseOps,
    std::string& errorMessage) {
    if (tokens.empty()) {
        errorMessage = "Cannot remove root document";
        return false;
    }
    Ordered* parent = resolveParent(doc, tokens, errorMessage);
    if (parent == nullptr) {
        return false;
    }
    const std::string& leaf = tokens.back();
    if (parent->is_object()) {
        auto it = parent->find(leaf);
        if (it == parent->end()) {
            errorMessage = "JSON patch remove key not found: " + leaf;
            return false;
        }
        const bool isLast = (std::next(it) == parent->end());
        removedOut = *it;
        if (isLast) {
            Ordered invVal = *it;
            parent->erase(it);
            inverseOps.push_back(makePatchOp("add", path, std::move(invVal)));
        } else {
            // Re-adding a non-last object key appends it at the end, so restore
            // the original serialized key order by replacing the parent object.
            Ordered oldParent = *parent;
            std::vector<std::string> parentTokens(tokens.begin(), tokens.end() - 1);
            parent->erase(it);
            inverseOps.push_back(makePatchOp("replace", formatJsonPointer(parentTokens), std::move(oldParent)));
        }
        return true;
    }
    if (parent->is_array()) {
        std::size_t idx = 0;
        if (!parseArrayIndex(leaf, idx) || idx >= parent->size()) {
            errorMessage = "JSON patch remove array index out of bounds: " + leaf;
            return false;
        }
        auto it = parent->begin() + static_cast<std::ptrdiff_t>(idx);
        removedOut = *it;
        Ordered invVal = *it;
        parent->erase(it);
        inverseOps.push_back(makePatchOp("add", path, std::move(invVal)));
        return true;
    }
    errorMessage = "JSON patch remove parent is not an object or array";
    return false;
}

bool applyReplace(
    Ordered& doc,
    std::string_view path,
    const std::vector<std::string>& tokens,
    const Ordered& value,
    std::vector<Ordered>& inverseOps,
    std::string& errorMessage) {
    if (tokens.empty()) {
        Ordered oldRoot = doc;
        doc = value;
        inverseOps.push_back(makePatchOp("replace", "", std::move(oldRoot)));
        return true;
    }
    Ordered* parent = resolveParent(doc, tokens, errorMessage);
    if (parent == nullptr) {
        return false;
    }
    const std::string& leaf = tokens.back();
    if (parent->is_object()) {
        auto it = parent->find(leaf);
        if (it == parent->end()) {
            errorMessage = "JSON patch replace key not found: " + leaf;
            return false;
        }
        Ordered oldVal = *it;
        *it = value;
        inverseOps.push_back(makePatchOp("replace", path, std::move(oldVal)));
        return true;
    }
    if (parent->is_array()) {
        std::size_t idx = 0;
        if (!parseArrayIndex(leaf, idx) || idx >= parent->size()) {
            errorMessage = "JSON patch replace array index out of bounds: " + leaf;
            return false;
        }
        Ordered oldVal = (*parent)[idx];
        (*parent)[idx] = value;
        inverseOps.push_back(makePatchOp("replace", path, std::move(oldVal)));
        return true;
    }
    errorMessage = "JSON patch replace parent is not an object or array";
    return false;
}

bool isProperPrefixTokens(
    const std::vector<std::string>& prefix,
    const std::vector<std::string>& candidate) {
    if (prefix.size() >= candidate.size()) {
        return false;
    }
    for (std::size_t i = 0; i < prefix.size(); ++i) {
        if (prefix[i] != candidate[i]) {
            return false;
        }
    }
    return true;
}

void diffJsonRecursive(
    const Ordered& before,
    const Ordered& after,
    std::vector<std::string>& pathTokens,
    Ordered& ops) {
    if (before == after) {
        return;
    }
    if (before.is_object() && after.is_object()) {
        // Check whether removing absent keys and appending new keys in `after`
        // order yields the exact serialized key order of `after`.
        std::vector<std::string_view> simulatedOrder;
        simulatedOrder.reserve(after.size());
        for (const auto& [key, val] : before.items()) {
            (void)val;
            if (after.contains(key)) {
                simulatedOrder.push_back(key);
            }
        }
        for (const auto& [key, val] : after.items()) {
            (void)val;
            if (!before.contains(key)) {
                simulatedOrder.push_back(key);
            }
        }
        bool orderMatches = (simulatedOrder.size() == after.size());
        if (orderMatches) {
            std::size_t idx = 0;
            for (const auto& [key, val] : after.items()) {
                (void)val;
                if (simulatedOrder[idx] != key) {
                    orderMatches = false;
                    break;
                }
                ++idx;
            }
        }
        if (!orderMatches) {
            ops.push_back(makePatchOp("replace", formatJsonPointer(pathTokens), after));
            return;
        }

        // 1. Remove keys absent in `after`.
        for (const auto& [key, val] : before.items()) {
            (void)val;
            if (!after.contains(key)) {
                pathTokens.push_back(key);
                ops.push_back(makePatchOp("remove", formatJsonPointer(pathTokens)));
                pathTokens.pop_back();
            }
        }
        // 2. Recurse on shared keys and add new keys in `after` order.
        for (const auto& [key, afterVal] : after.items()) {
            pathTokens.push_back(key);
            auto it = before.find(key);
            if (it == before.end()) {
                ops.push_back(makePatchOp("add", formatJsonPointer(pathTokens), afterVal));
            } else if (*it != afterVal) {
                diffJsonRecursive(*it, afterVal, pathTokens, ops);
            }
            pathTokens.pop_back();
        }
        return;
    }
    if (before.is_array() && after.is_array()) {
        const std::size_t n = before.size();
        const std::size_t m = after.size();
        std::size_t prefix = 0;
        while (prefix < n && prefix < m && before[prefix] == after[prefix]) {
            ++prefix;
        }
        std::size_t suffix = 0;
        while (suffix < (n - prefix) && suffix < (m - prefix) &&
               before[n - 1U - suffix] == after[m - 1U - suffix]) {
            ++suffix;
        }
        const std::size_t beforeMid = n - prefix - suffix;
        const std::size_t afterMid = m - prefix - suffix;
        const std::size_t overlap = std::min(beforeMid, afterMid);

        for (std::size_t i = 0; i < overlap; ++i) {
            const std::size_t idx = prefix + i;
            pathTokens.push_back(std::to_string(idx));
            diffJsonRecursive(before[idx], after[idx], pathTokens, ops);
            pathTokens.pop_back();
        }
        if (beforeMid > afterMid) {
            // Remove surplus items from the end of the middle slice downward so
            // earlier indices remain valid.
            for (std::size_t i = beforeMid; i > afterMid; --i) {
                const std::size_t idx = prefix + i - 1U;
                pathTokens.push_back(std::to_string(idx));
                ops.push_back(makePatchOp("remove", formatJsonPointer(pathTokens)));
                pathTokens.pop_back();
            }
        } else if (afterMid > beforeMid) {
            for (std::size_t i = beforeMid; i < afterMid; ++i) {
                const std::size_t idx = prefix + i;
                pathTokens.push_back(std::to_string(idx));
                ops.push_back(makePatchOp("add", formatJsonPointer(pathTokens), after[idx]));
                pathTokens.pop_back();
            }
        }
        return;
    }

    ops.push_back(makePatchOp("replace", formatJsonPointer(pathTokens), after));
}

// ── Text / Unified Diff Engine ──────────────────────────────────────────────

struct TextLine {
    std::string text;
    bool hasNewline = true;

    bool operator==(const TextLine& other) const noexcept {
        return hasNewline == other.hasNewline && text == other.text;
    }
};

std::vector<TextLine> splitTextLines(std::string_view input) {
    std::vector<TextLine> lines;
    if (input.empty()) {
        return lines;
    }
    std::size_t pos = 0;
    while (pos < input.size()) {
        const std::size_t nl = input.find('\n', pos);
        if (nl == std::string_view::npos) {
            lines.push_back(TextLine{std::string(input.substr(pos)), false});
            break;
        }
        lines.push_back(TextLine{std::string(input.substr(pos, nl - pos)), true});
        pos = nl + 1U;
    }
    return lines;
}

std::string joinTextLines(const std::vector<TextLine>& lines) {
    std::size_t total = 0;
    for (const auto& line : lines) {
        total += line.text.size() + (line.hasNewline ? 1U : 0U);
    }
    std::string out;
    out.reserve(total);
    for (const auto& line : lines) {
        out.append(line.text);
        if (line.hasNewline) {
            out.push_back('\n');
        }
    }
    return out;
}

enum class EditOp : std::uint8_t {
    Equal = 0,
    Delete = 1,
    Insert = 2,
};

struct EditStep {
    EditOp op = EditOp::Equal;
    std::size_t oldIndex = 0;
    std::size_t newIndex = 0;
};

std::vector<EditStep> computeLineDiffSteps(
    const std::vector<TextLine>& a,
    const std::vector<TextLine>& b) {
    const std::size_t n = a.size();
    const std::size_t m = b.size();

    // Trim common prefix & suffix to keep Myers search tiny on real edits.
    std::size_t prefix = 0;
    while (prefix < n && prefix < m && a[prefix] == b[prefix]) {
        ++prefix;
    }
    std::size_t suffix = 0;
    while (suffix < (n - prefix) && suffix < (m - prefix) &&
           a[n - 1U - suffix] == b[m - 1U - suffix]) {
        ++suffix;
    }

    const std::size_t aLen = n - prefix - suffix;
    const std::size_t bLen = m - prefix - suffix;

    std::vector<EditStep> steps;
    steps.reserve(n + m);
    for (std::size_t i = 0; i < prefix; ++i) {
        steps.push_back(EditStep{EditOp::Equal, i, i});
    }

    if (aLen == 0U && bLen == 0U) {
        for (std::size_t i = 0; i < suffix; ++i) {
            steps.push_back(EditStep{EditOp::Equal, n - suffix + i, m - suffix + i});
        }
        return steps;
    }

    const int maxD = std::min(static_cast<int>(aLen + bLen), kMaxMyersDistance);
    const int offset = maxD;
    const std::size_t vSize = static_cast<std::size_t>(2 * maxD + 1);
    std::vector<int> v(vSize, 0);
    std::vector<std::vector<int>> trace;
    trace.reserve(static_cast<std::size_t>(maxD) + 1U);

    int foundD = -1;
    for (int d = 0; d <= maxD; ++d) {
        trace.push_back(v);
        for (int k = -d; k <= d; k += 2) {
            int x = 0;
            if (k == -d || (k != d && v[static_cast<std::size_t>(k - 1 + offset)] <
                                          v[static_cast<std::size_t>(k + 1 + offset)])) {
                x = v[static_cast<std::size_t>(k + 1 + offset)];
            } else {
                x = v[static_cast<std::size_t>(k - 1 + offset)] + 1;
            }
            int y = x - k;
            while (x < static_cast<int>(aLen) && y < static_cast<int>(bLen) &&
                   a[prefix + static_cast<std::size_t>(x)] ==
                       b[prefix + static_cast<std::size_t>(y)]) {
                ++x;
                ++y;
            }
            v[static_cast<std::size_t>(k + offset)] = x;
            if (x >= static_cast<int>(aLen) && y >= static_cast<int>(bLen)) {
                foundD = d;
                break;
            }
        }
        if (foundD >= 0) {
            break;
        }
    }

    if (foundD < 0) {
        // Fallback for very large diffs: emit one contiguous delete + insert block.
        for (std::size_t i = 0; i < aLen; ++i) {
            steps.push_back(EditStep{EditOp::Delete, prefix + i, prefix});
        }
        for (std::size_t j = 0; j < bLen; ++j) {
            steps.push_back(EditStep{EditOp::Insert, prefix + aLen, prefix + j});
        }
    } else {
        std::vector<EditStep> mid;
        int x = static_cast<int>(aLen);
        int y = static_cast<int>(bLen);
        for (int d = foundD; d > 0; --d) {
            const std::vector<int>& prevV = trace[static_cast<std::size_t>(d)];
            const int k = x - y;
            int prevK = 0;
            if (k == -d || (k != d && prevV[static_cast<std::size_t>(k - 1 + offset)] <
                                          prevV[static_cast<std::size_t>(k + 1 + offset)])) {
                prevK = k + 1;
            } else {
                prevK = k - 1;
            }
            const int prevX = prevV[static_cast<std::size_t>(prevK + offset)];
            const int prevY = prevX - prevK;

            while (x > prevX && y > prevY) {
                --x;
                --y;
                mid.push_back(EditStep{
                    EditOp::Equal,
                    prefix + static_cast<std::size_t>(x),
                    prefix + static_cast<std::size_t>(y)});
            }
            if (x == prevX) {
                --y;
                mid.push_back(EditStep{
                    EditOp::Insert,
                    prefix + static_cast<std::size_t>(x),
                    prefix + static_cast<std::size_t>(y)});
            } else {
                --x;
                mid.push_back(EditStep{
                    EditOp::Delete,
                    prefix + static_cast<std::size_t>(x),
                    prefix + static_cast<std::size_t>(y)});
            }
        }
        while (x > 0 && y > 0) {
            --x;
            --y;
            mid.push_back(EditStep{
                EditOp::Equal,
                prefix + static_cast<std::size_t>(x),
                prefix + static_cast<std::size_t>(y)});
        }
        std::reverse(mid.begin(), mid.end());
        steps.insert(steps.end(), mid.begin(), mid.end());
    }

    for (std::size_t i = 0; i < suffix; ++i) {
        steps.push_back(EditStep{EditOp::Equal, n - suffix + i, m - suffix + i});
    }
    return steps;
}

bool parseHunkHeader(
    std::string_view line,
    std::size_t& oldStart,
    std::size_t& oldCount,
    std::size_t& newStart,
    std::size_t& newCount) {
    if (!line.starts_with("@@ -")) {
        return false;
    }
    const std::size_t endMarker = line.find(" @@", 4U);
    if (endMarker == std::string_view::npos) {
        return false;
    }
    const std::string_view body = line.substr(4U, endMarker - 4U);
    const std::size_t plusPos = body.find(" +");
    if (plusPos == std::string_view::npos) {
        return false;
    }
    const std::string_view oldPart = body.substr(0U, plusPos);
    const std::string_view newPart = body.substr(plusPos + 2U);

    auto parseRange = [](std::string_view part, std::size_t& start, std::size_t& count) -> bool {
        const std::size_t comma = part.find(',');
        if (comma == std::string_view::npos) {
            if (!parseArrayIndex(part, start)) {
                return false;
            }
            count = 1U;
            return true;
        }
        return parseArrayIndex(part.substr(0U, comma), start) &&
               parseArrayIndex(part.substr(comma + 1U), count);
    };

    return parseRange(oldPart, oldStart, oldCount) &&
           parseRange(newPart, newStart, newCount);
}

struct RawDiffLine {
    char tag = ' '; // ' ', '-', '+'
    std::string text;
    bool hasNewline = true;
};

struct ParsedHunk {
    std::size_t oldStart = 0;
    std::size_t oldCount = 0;
    std::size_t newStart = 0;
    std::size_t newCount = 0;
    std::vector<RawDiffLine> lines;
};

bool normalizeHunkStart(std::size_t start, std::size_t count, std::size_t& outIdx) noexcept {
    if (count == 0U) {
        outIdx = start;
        return true;
    }
    if (start == 0U) {
        return false;
    }
    outIdx = start - 1U;
    return true;
}

bool parseUnifiedDiffText(
    std::string_view diffText,
    std::vector<ParsedHunk>& outHunks,
    std::string& errorMessage) {
    outHunks.clear();
    if (diffText.empty()) {
        return true;
    }

    std::vector<std::string_view> rawLines;
    std::size_t pos = 0;
    while (pos < diffText.size()) {
        const std::size_t nl = diffText.find('\n', pos);
        if (nl == std::string_view::npos) {
            rawLines.push_back(diffText.substr(pos));
            break;
        }
        rawLines.push_back(diffText.substr(pos, nl - pos));
        pos = nl + 1U;
    }

    std::size_t idx = 0;
    // Skip optional `---` / `+++` file headers.
    while (idx < rawLines.size() &&
           (rawLines[idx].starts_with("--- ") || rawLines[idx].starts_with("+++ "))) {
        ++idx;
    }

    bool seenNoNewlineOld = false;
    bool seenNoNewlineNew = false;
    std::size_t prevOldEnd = 0;
    std::size_t prevNewEnd = 0;
    bool hasPrevHunk = false;

    while (idx < rawLines.size()) {
        if (rawLines[idx].empty() && idx + 1U == rawLines.size()) {
            break;
        }
        ParsedHunk hunk;
        if (!parseHunkHeader(rawLines[idx], hunk.oldStart, hunk.oldCount, hunk.newStart, hunk.newCount)) {
            errorMessage = "Malformed unified diff hunk header";
            return false;
        }
        std::size_t oldIdx = 0;
        std::size_t newIdx = 0;
        if (!normalizeHunkStart(hunk.oldStart, hunk.oldCount, oldIdx) ||
            !normalizeHunkStart(hunk.newStart, hunk.newCount, newIdx)) {
            errorMessage = "Invalid unified diff hunk coordinates";
            return false;
        }
        if (!hasPrevHunk) {
            if (oldIdx != newIdx) {
                errorMessage = "Inconsistent unified diff destination coordinates";
                return false;
            }
        } else {
            if (oldIdx < prevOldEnd || newIdx < prevNewEnd ||
                (oldIdx - prevOldEnd) != (newIdx - prevNewEnd)) {
                errorMessage = "Inconsistent unified diff destination coordinates";
                return false;
            }
        }
        constexpr std::size_t kMaxSize = std::numeric_limits<std::size_t>::max();
        if (oldIdx > kMaxSize - hunk.oldCount || newIdx > kMaxSize - hunk.newCount) {
            errorMessage = "Unified diff hunk coordinate overflow";
            return false;
        }
        prevOldEnd = oldIdx + hunk.oldCount;
        prevNewEnd = newIdx + hunk.newCount;
        hasPrevHunk = true;
        ++idx;

        std::size_t seenOld = 0;
        std::size_t seenNew = 0;
        while (idx < rawLines.size()) {
            const std::string_view line = rawLines[idx];
            if (line.starts_with("@@ -")) {
                break;
            }
            if (line == kNoNewlineMarker) {
                if (hunk.lines.empty()) {
                    errorMessage = "Unexpected no-newline marker at start of hunk";
                    return false;
                }
                RawDiffLine& prev = hunk.lines.back();
                if (!prev.hasNewline) {
                    errorMessage = "Duplicate no-newline marker in unified diff hunk";
                    return false;
                }
                prev.hasNewline = false;
                if (prev.tag == ' ' || prev.tag == '-') {
                    seenNoNewlineOld = true;
                }
                if (prev.tag == ' ' || prev.tag == '+') {
                    seenNoNewlineNew = true;
                }
                ++idx;
                continue;
            }
            if (line.empty()) {
                errorMessage = "Unexpected empty line inside unified diff hunk";
                return false;
            }
            const char tag = line[0];
            if (tag != ' ' && tag != '-' && tag != '+') {
                errorMessage = "Invalid unified diff line prefix";
                return false;
            }
            if ((tag == ' ' || tag == '-') && seenNoNewlineOld) {
                errorMessage = "Unified diff has old-side line after no-newline marker";
                return false;
            }
            if ((tag == ' ' || tag == '+') && seenNoNewlineNew) {
                errorMessage = "Unified diff has new-side line after no-newline marker";
                return false;
            }
            hunk.lines.push_back(RawDiffLine{tag, std::string(line.substr(1U)), true});
            if (tag == ' ' || tag == '-') {
                ++seenOld;
            }
            if (tag == ' ' || tag == '+') {
                ++seenNew;
            }
            ++idx;
        }

        if (seenOld != hunk.oldCount || seenNew != hunk.newCount) {
            errorMessage = "Unified diff hunk line count mismatch";
            return false;
        }
        outHunks.push_back(std::move(hunk));
    }

    return true;
}

} // namespace

std::string escapeJsonPointerToken(std::string_view token) {
    std::string out;
    out.reserve(token.size());
    for (char ch : token) {
        if (ch == '~') {
            out.append("~0");
        } else if (ch == '/') {
            out.append("~1");
        } else {
            out.push_back(ch);
        }
    }
    return out;
}

bool unescapeJsonPointerToken(std::string_view token, std::string& out) {
    out.clear();
    out.reserve(token.size());
    for (std::size_t i = 0; i < token.size(); ++i) {
        if (token[i] == '~') {
            if (i + 1U >= token.size()) {
                return false;
            }
            if (token[i + 1U] == '0') {
                out.push_back('~');
            } else if (token[i + 1U] == '1') {
                out.push_back('/');
            } else {
                return false;
            }
            ++i;
        } else {
            out.push_back(token[i]);
        }
    }
    return true;
}

bool parseJsonPointer(std::string_view pointer, std::vector<std::string>& outTokens) {
    outTokens.clear();
    if (pointer.empty()) {
        return true;
    }
    if (pointer[0] != '/') {
        return false;
    }
    std::size_t pos = 1U;
    while (true) {
        const std::size_t slash = pointer.find('/', pos);
        const std::string_view raw = (slash == std::string_view::npos)
                                         ? pointer.substr(pos)
                                         : pointer.substr(pos, slash - pos);
        std::string unescaped;
        if (!unescapeJsonPointerToken(raw, unescaped)) {
            return false;
        }
        outTokens.push_back(std::move(unescaped));
        if (slash == std::string_view::npos) {
            break;
        }
        pos = slash + 1U;
    }
    return true;
}

std::string formatJsonPointer(const std::vector<std::string>& tokens) {
    if (tokens.empty()) {
        return {};
    }
    std::string out;
    for (const std::string& tok : tokens) {
        out.push_back('/');
        out.append(escapeJsonPointerToken(tok));
    }
    return out;
}

JsonPatchOutcome applyJsonPatch(
    const Ordered& doc,
    const Ordered& patchOps) {
    JsonPatchOutcome out;
    if (!patchOps.is_array()) {
        out.errorCode = "invalid_patch";
        out.errorMessage = "RFC 6902 JSON patch must be a JSON array";
        return out;
    }

    Ordered working = doc;
    std::vector<Ordered> inverseOps;
    inverseOps.reserve(patchOps.size());

    for (std::size_t i = 0; i < patchOps.size(); ++i) {
        const Ordered& opObj = patchOps[i];
        if (!opObj.is_object() || !opObj.contains("op") || !opObj["op"].is_string() ||
            !opObj.contains("path") || !opObj["path"].is_string()) {
            out.errorCode = "invalid_patch_op";
            out.errorMessage = "JSON patch op must be an object with string 'op' and 'path'";
            out.failedIndex = i;
            return out;
        }
        const std::string opName = opObj["op"].get<std::string>();
        const std::string path = opObj["path"].get<std::string>();
        std::vector<std::string> tokens;
        if (!parseJsonPointer(path, tokens)) {
            out.errorCode = "invalid_pointer";
            out.errorMessage = "Invalid RFC 6901 JSON pointer: " + path;
            out.failedIndex = i;
            return out;
        }

        std::string err;
        if (opName == "add") {
            if (!opObj.contains("value")) {
                out.errorCode = "invalid_patch_op";
                out.errorMessage = "JSON patch 'add' requires 'value'";
                out.failedIndex = i;
                return out;
            }
            if (!applyAdd(working, path, tokens, opObj["value"], inverseOps, err)) {
                out.errorCode = "patch_apply_failed";
                out.errorMessage = std::move(err);
                out.failedIndex = i;
                return out;
            }
        } else if (opName == "remove") {
            Ordered removed;
            if (!applyRemove(working, path, tokens, removed, inverseOps, err)) {
                out.errorCode = "patch_apply_failed";
                out.errorMessage = std::move(err);
                out.failedIndex = i;
                return out;
            }
        } else if (opName == "replace") {
            if (!opObj.contains("value")) {
                out.errorCode = "invalid_patch_op";
                out.errorMessage = "JSON patch 'replace' requires 'value'";
                out.failedIndex = i;
                return out;
            }
            if (!applyReplace(working, path, tokens, opObj["value"], inverseOps, err)) {
                out.errorCode = "patch_apply_failed";
                out.errorMessage = std::move(err);
                out.failedIndex = i;
                return out;
            }
        } else if (opName == "move") {
            if (!opObj.contains("from") || !opObj["from"].is_string()) {
                out.errorCode = "invalid_patch_op";
                out.errorMessage = "JSON patch 'move' requires string 'from'";
                out.failedIndex = i;
                return out;
            }
            const std::string fromPath = opObj["from"].get<std::string>();
            std::vector<std::string> fromTokens;
            if (!parseJsonPointer(fromPath, fromTokens)) {
                out.errorCode = "invalid_pointer";
                out.errorMessage = "Invalid RFC 6901 'from' pointer: " + fromPath;
                out.failedIndex = i;
                return out;
            }
            if (isProperPrefixTokens(fromTokens, tokens)) {
                out.errorCode = "invalid_patch_op";
                out.errorMessage = "Cannot move a location into a proper child of itself";
                out.failedIndex = i;
                return out;
            }
            if (fromPath == path) {
                // Validate that the source exists even for self-move.
                if (resolveConstTarget(working, fromTokens, err) == nullptr) {
                    out.errorCode = "patch_apply_failed";
                    out.errorMessage = std::move(err);
                    out.failedIndex = i;
                    return out;
                }
                continue;
            }
            Ordered movedVal;
            if (!applyRemove(working, fromPath, fromTokens, movedVal, inverseOps, err) ||
                !applyAdd(working, path, tokens, movedVal, inverseOps, err)) {
                out.errorCode = "patch_apply_failed";
                out.errorMessage = std::move(err);
                out.failedIndex = i;
                return out;
            }
        } else if (opName == "copy") {
            if (!opObj.contains("from") || !opObj["from"].is_string()) {
                out.errorCode = "invalid_patch_op";
                out.errorMessage = "JSON patch 'copy' requires string 'from'";
                out.failedIndex = i;
                return out;
            }
            const std::string fromPath = opObj["from"].get<std::string>();
            std::vector<std::string> fromTokens;
            if (!parseJsonPointer(fromPath, fromTokens)) {
                out.errorCode = "invalid_pointer";
                out.errorMessage = "Invalid RFC 6901 'from' pointer: " + fromPath;
                out.failedIndex = i;
                return out;
            }
            const Ordered* src = resolveConstTarget(working, fromTokens, err);
            if (src == nullptr) {
                out.errorCode = "patch_apply_failed";
                out.errorMessage = std::move(err);
                out.failedIndex = i;
                return out;
            }
            const Ordered copiedVal = *src;
            if (!applyAdd(working, path, tokens, copiedVal, inverseOps, err)) {
                out.errorCode = "patch_apply_failed";
                out.errorMessage = std::move(err);
                out.failedIndex = i;
                return out;
            }
        } else if (opName == "test") {
            if (!opObj.contains("value")) {
                out.errorCode = "invalid_patch_op";
                out.errorMessage = "JSON patch 'test' requires 'value'";
                out.failedIndex = i;
                return out;
            }
            const Ordered* target = resolveConstTarget(working, tokens, err);
            if (target == nullptr) {
                out.errorCode = "test_failed";
                out.errorMessage = std::move(err);
                out.failedIndex = i;
                return out;
            }
            if (!savejson::jsonSemanticEqual(*target, opObj["value"])) {
                out.errorCode = "test_failed";
                out.errorMessage = "JSON patch 'test' value mismatch at " + path;
                out.failedIndex = i;
                return out;
            }
        } else {
            out.errorCode = "invalid_patch_op";
            out.errorMessage = "Unsupported RFC 6902 op: " + opName;
            out.failedIndex = i;
            return out;
        }

        if (!savejson::checkDepth(working, savejson::kMaxJsonDepth)) {
            out.errorCode = "max_depth_exceeded";
            out.errorMessage = "JSON patch result exceeds maximum nesting depth";
            out.failedIndex = i;
            return out;
        }
    }

    std::reverse(inverseOps.begin(), inverseOps.end());
    Ordered inverseArray = Ordered::array();
    for (auto& inv : inverseOps) {
        inverseArray.push_back(std::move(inv));
    }

    out.ok = true;
    out.changed = (working != doc);
    out.document = std::move(working);
    out.inversePatch = std::move(inverseArray);
    return out;
}

Ordered computeJsonPatch(const Ordered& before, const Ordered& after) {
    Ordered ops = Ordered::array();
    std::vector<std::string> pathTokens;
    diffJsonRecursive(before, after, pathTokens, ops);
    return ops;
}

JsonPatchOutcome applyStoredJsonPatchPayload(
    const Ordered& doc,
    std::string_view payload) {
    JsonPatchOutcome out;
    Ordered parsed;
    std::string parseErr;
    if (!savejson::parseStrict(payload, parsed, parseErr)) {
        out.errorCode = "invalid_json";
        out.errorMessage = std::move(parseErr);
        return out;
    }

    if (parsed.is_array()) {
        return applyJsonPatch(doc, parsed);
    }
    if (parsed.is_object()) {
        const std::string format = parsed.value("format", std::string{});
        if (format == "json_patch" && parsed.contains("ops") && parsed["ops"].is_array()) {
            return applyJsonPatch(doc, parsed["ops"]);
        }
        if (format == "replace" && parsed.contains("document")) {
            Ordered ops = Ordered::array();
            ops.push_back(makePatchOp("replace", "", parsed["document"]));
            return applyJsonPatch(doc, ops);
        }
    }
    out.errorCode = "invalid_patch_payload";
    out.errorMessage = "Expected RFC 6902 JSON array or {format:'json_patch', ops:[...]}";
    return out;
}

std::optional<std::size_t> utf16OffsetToUtf8Byte(
    std::string_view utf8,
    std::size_t utf16Offset) {
    std::size_t bytePos = 0;
    std::size_t u16Pos = 0;

    while (bytePos < utf8.size()) {
        if (u16Pos == utf16Offset) {
            return bytePos;
        }
        if (u16Pos > utf16Offset) {
            return std::nullopt;
        }
        const auto lead = static_cast<unsigned char>(utf8[bytePos]);
        std::size_t seqLen = 1U;
        std::size_t u16Units = 1U;
        if ((lead & 0x80U) == 0U) {
            seqLen = 1U;
            u16Units = 1U;
        } else if ((lead & 0xE0U) == 0xC0U) {
            seqLen = 2U;
            u16Units = 1U;
        } else if ((lead & 0xF0U) == 0xE0U) {
            seqLen = 3U;
            u16Units = 1U;
        } else if ((lead & 0xF8U) == 0xF0U) {
            seqLen = 4U;
            u16Units = 2U;
        } else {
            return std::nullopt;
        }
        if (bytePos + seqLen > utf8.size()) {
            return std::nullopt;
        }
        bytePos += seqLen;
        u16Pos += u16Units;
    }

    if (u16Pos == utf16Offset) {
        return bytePos;
    }
    return std::nullopt;
}

std::string computeUnifiedDiff(
    std::string_view before,
    std::string_view after,
    int contextLines) {
    if (before == after) {
        return {};
    }
    const std::vector<TextLine> a = splitTextLines(before);
    const std::vector<TextLine> b = splitTextLines(after);
    const std::vector<EditStep> steps = computeLineDiffSteps(a, b);
    const std::size_t ctx = contextLines > 0
                                ? std::min(static_cast<std::size_t>(contextLines), steps.size())
                                : 0U;
    const std::size_t maxMergeEq = (ctx > (std::numeric_limits<std::size_t>::max() / 2U))
                                       ? std::numeric_limits<std::size_t>::max()
                                       : (ctx * 2U);

    // Group non-equal edit indices into hunks separated by more than 2*ctx equal steps.
    struct HunkSpan {
        std::size_t startStep = 0;
        std::size_t endStep = 0; // exclusive
    };
    std::vector<HunkSpan> spans;
    std::size_t i = 0;
    while (i < steps.size()) {
        if (steps[i].op == EditOp::Equal) {
            ++i;
            continue;
        }
        const std::size_t editStart = i;
        std::size_t editEnd = i + 1U;
        while (editEnd < steps.size()) {
            // Find next non-equal step within 2*ctx equal lines.
            std::size_t scan = editEnd;
            std::size_t eqRun = 0;
            while (scan < steps.size() && steps[scan].op == EditOp::Equal) {
                ++scan;
                ++eqRun;
            }
            if (scan < steps.size() && eqRun <= maxMergeEq) {
                editEnd = scan + 1U;
            } else {
                break;
            }
        }
        const std::size_t hStart = (editStart > ctx) ? (editStart - ctx) : 0U;
        const std::size_t hEnd = (steps.size() - editEnd > ctx) ? (editEnd + ctx) : steps.size();
        spans.push_back(HunkSpan{hStart, hEnd});
        i = editEnd;
    }

    std::string out;
    for (const auto& span : spans) {
        std::size_t oldCount = 0;
        std::size_t newCount = 0;
        std::size_t firstOld = 0;
        std::size_t firstNew = 0;
        bool hasOld = false;
        bool hasNew = false;

        for (std::size_t s = span.startStep; s < span.endStep; ++s) {
            const EditStep& st = steps[s];
            if (st.op == EditOp::Equal || st.op == EditOp::Delete) {
                if (!hasOld) {
                    firstOld = st.oldIndex;
                    hasOld = true;
                }
                ++oldCount;
            }
            if (st.op == EditOp::Equal || st.op == EditOp::Insert) {
                if (!hasNew) {
                    firstNew = st.newIndex;
                    hasNew = true;
                }
                ++newCount;
            }
        }

        const std::size_t oldAnchor = hasOld ? firstOld : steps[span.startStep].oldIndex;
        const std::size_t newAnchor = hasNew ? firstNew : steps[span.startStep].newIndex;
        const std::size_t oldStart = (oldCount == 0U) ? oldAnchor : (oldAnchor + 1U);
        const std::size_t newStart = (newCount == 0U) ? newAnchor : (newAnchor + 1U);

        out.append("@@ -");
        out.append(std::to_string(oldStart));
        out.push_back(',');
        out.append(std::to_string(oldCount));
        out.append(" +");
        out.append(std::to_string(newStart));
        out.push_back(',');
        out.append(std::to_string(newCount));
        out.append(" @@\n");

        for (std::size_t s = span.startStep; s < span.endStep; ++s) {
            const EditStep& st = steps[s];
            if (st.op == EditOp::Equal) {
                out.push_back(' ');
                out.append(a[st.oldIndex].text);
                out.push_back('\n');
                if (!a[st.oldIndex].hasNewline) {
                    out.append(kNoNewlineMarker);
                    out.push_back('\n');
                }
            } else if (st.op == EditOp::Delete) {
                out.push_back('-');
                out.append(a[st.oldIndex].text);
                out.push_back('\n');
                if (!a[st.oldIndex].hasNewline) {
                    out.append(kNoNewlineMarker);
                    out.push_back('\n');
                }
            } else {
                out.push_back('+');
                out.append(b[st.newIndex].text);
                out.push_back('\n');
                if (!b[st.newIndex].hasNewline) {
                    out.append(kNoNewlineMarker);
                    out.push_back('\n');
                }
            }
        }
    }
    return out;
}

std::optional<std::string> invertUnifiedDiff(std::string_view diffText) {
    if (diffText.empty()) {
        return std::string{};
    }
    std::vector<ParsedHunk> hunks;
    std::string err;
    if (!parseUnifiedDiffText(diffText, hunks, err)) {
        return std::nullopt;
    }

    std::string out;
    for (const auto& hunk : hunks) {
        out.append("@@ -");
        out.append(std::to_string(hunk.newStart));
        out.push_back(',');
        out.append(std::to_string(hunk.newCount));
        out.append(" +");
        out.append(std::to_string(hunk.oldStart));
        out.push_back(',');
        out.append(std::to_string(hunk.oldCount));
        out.append(" @@\n");

        std::size_t i = 0;
        while (i < hunk.lines.size()) {
            if (hunk.lines[i].tag == ' ') {
                out.push_back(' ');
                out.append(hunk.lines[i].text);
                out.push_back('\n');
                if (!hunk.lines[i].hasNewline) {
                    out.append(kNoNewlineMarker);
                    out.push_back('\n');
                }
                ++i;
                continue;
            }
            // Collect contiguous change block (`-` and `+` lines) and emit
            // former `+` lines as `-` first, then former `-` lines as `+`.
            std::vector<const RawDiffLine*> oldDels;
            std::vector<const RawDiffLine*> oldAdds;
            while (i < hunk.lines.size() && hunk.lines[i].tag != ' ') {
                if (hunk.lines[i].tag == '-') {
                    oldDels.push_back(&hunk.lines[i]);
                } else {
                    oldAdds.push_back(&hunk.lines[i]);
                }
                ++i;
            }
            for (const RawDiffLine* line : oldAdds) {
                out.push_back('-');
                out.append(line->text);
                out.push_back('\n');
                if (!line->hasNewline) {
                    out.append(kNoNewlineMarker);
                    out.push_back('\n');
                }
            }
            for (const RawDiffLine* line : oldDels) {
                out.push_back('+');
                out.append(line->text);
                out.push_back('\n');
                if (!line->hasNewline) {
                    out.append(kNoNewlineMarker);
                    out.push_back('\n');
                }
            }
        }
    }
    return out;
}

TextPatchOutcome applyUnifiedDiff(
    std::string_view before,
    std::string_view diffText) {
    TextPatchOutcome out;
    if (diffText.empty()) {
        out.ok = true;
        out.changed = false;
        out.text = std::string(before);
        return out;
    }

    std::vector<ParsedHunk> hunks;
    std::string err;
    if (!parseUnifiedDiffText(diffText, hunks, err)) {
        out.errorCode = "invalid_diff";
        out.errorMessage = std::move(err);
        return out;
    }
    const auto inverted = invertUnifiedDiff(diffText);
    if (!inverted.has_value()) {
        out.errorCode = "invalid_diff";
        out.errorMessage = "Failed to invert unified diff";
        return out;
    }

    const std::vector<TextLine> beforeLines = splitTextLines(before);
    std::vector<TextLine> afterLines;
    afterLines.reserve(beforeLines.size());

    std::size_t cursor = 0;
    for (const auto& hunk : hunks) {
        std::size_t targetOldIdx = 0;
        std::size_t targetNewIdx = 0;
        if (!normalizeHunkStart(hunk.oldStart, hunk.oldCount, targetOldIdx) ||
            !normalizeHunkStart(hunk.newStart, hunk.newCount, targetNewIdx)) {
            out.errorCode = "invalid_diff";
            out.errorMessage = "Invalid unified diff hunk coordinates";
            return out;
        }
        if (targetOldIdx < cursor || targetOldIdx > beforeLines.size()) {
            out.errorCode = "diff_hunk_out_of_range";
            out.errorMessage = "Unified diff hunk start out of range";
            return out;
        }
        while (cursor < targetOldIdx) {
            afterLines.push_back(beforeLines[cursor]);
            ++cursor;
        }
        if (afterLines.size() != targetNewIdx) {
            out.errorCode = "invalid_diff";
            out.errorMessage = "Unified diff destination coordinate does not match output line count";
            return out;
        }

        for (const auto& line : hunk.lines) {
            if (line.tag == ' ') {
                if (cursor >= beforeLines.size() ||
                    beforeLines[cursor].text != line.text ||
                    beforeLines[cursor].hasNewline != line.hasNewline) {
                    out.errorCode = "diff_context_mismatch";
                    out.errorMessage = "Unified diff context line mismatch";
                    return out;
                }
                afterLines.push_back(TextLine{line.text, line.hasNewline});
                ++cursor;
            } else if (line.tag == '-') {
                if (cursor >= beforeLines.size() ||
                    beforeLines[cursor].text != line.text ||
                    beforeLines[cursor].hasNewline != line.hasNewline) {
                    out.errorCode = "diff_delete_mismatch";
                    out.errorMessage = "Unified diff deleted line mismatch";
                    return out;
                }
                ++cursor;
            } else if (line.tag == '+') {
                afterLines.push_back(TextLine{line.text, line.hasNewline});
            }
        }
    }

    while (cursor < beforeLines.size()) {
        afterLines.push_back(beforeLines[cursor]);
        ++cursor;
    }

    for (std::size_t i = 0; i + 1U < afterLines.size(); ++i) {
        if (!afterLines[i].hasNewline) {
            out.errorCode = "diff_unterminated_line";
            out.errorMessage = "Unified diff result contains an unterminated non-final line";
            return out;
        }
    }

    std::string nextText = joinTextLines(afterLines);
    out.ok = true;
    out.changed = (nextText != before);
    out.text = std::move(nextText);
    out.unifiedDiff = std::string(diffText);
    out.inverseDiff = *inverted;
    return out;
}

TextPatchOutcome applyLineSplice(
    std::string_view before,
    std::size_t startLine,
    std::size_t deleteCount,
    const std::vector<std::string>& insertLines) {
    struct SpliceLine {
        std::string content;
        std::string eol;
    };

    TextPatchOutcome out;
    std::vector<SpliceLine> lines;
    std::string docEol;
    if (!before.empty()) {
        std::size_t pos = 0;
        while (pos < before.size()) {
            const std::size_t nl = before.find('\n', pos);
            if (nl == std::string_view::npos) {
                lines.push_back(SpliceLine{std::string(before.substr(pos)), {}});
                break;
            }
            const bool isCrlf = (nl > pos && before[nl - 1U] == '\r');
            std::string eol = isCrlf ? std::string("\r\n") : std::string("\n");
            if (docEol.empty()) {
                docEol = eol;
            }
            const std::size_t contentLen = isCrlf ? (nl - 1U - pos) : (nl - pos);
            lines.push_back(SpliceLine{std::string(before.substr(pos, contentLen)), std::move(eol)});
            pos = nl + 1U;
        }
    }
    if (docEol.empty()) {
        docEol = "\n";
    }
    const bool hadTrailingNewline = lines.empty() ? false : !lines.back().eol.empty();
    const std::string tailEol = hadTrailingNewline ? lines.back().eol : std::string{};

    if (startLine > lines.size() || deleteCount > lines.size() - startLine) {
        out.errorCode = "line_range_out_of_bounds";
        out.errorMessage = "Line patch range exceeds document line count";
        return out;
    }

    // Prefer the replaced line's terminator when non-empty; otherwise fall back
    // to the document's established line-ending convention.
    std::string insertEol = docEol;
    if (deleteCount > 0U && !lines[startLine].eol.empty()) {
        insertEol = lines[startLine].eol;
    }

    std::vector<SpliceLine> nextLines;
    nextLines.reserve(lines.size() - deleteCount + insertLines.size());
    for (std::size_t i = 0; i < startLine; ++i) {
        nextLines.push_back(lines[i]);
    }
    for (const std::string& inserted : insertLines) {
        std::string lineEol = insertEol;
        if (!inserted.empty() && inserted.back() == '\r' && lineEol == "\r\n") {
            lineEol = "\n";
        }
        nextLines.push_back(SpliceLine{inserted, std::move(lineEol)});
    }
    for (std::size_t i = startLine + deleteCount; i < lines.size(); ++i) {
        nextLines.push_back(lines[i]);
    }

    std::size_t total = 0;
    for (std::size_t i = 0; i < nextLines.size(); ++i) {
        if (i + 1U < nextLines.size()) {
            if (nextLines[i].eol.empty()) {
                nextLines[i].eol = docEol;
            }
        } else {
            if (lines.empty() || !hadTrailingNewline) {
                nextLines[i].eol.clear();
            } else if (nextLines[i].eol.empty()) {
                nextLines[i].eol = tailEol;
            }
        }
        total += nextLines[i].content.size() + nextLines[i].eol.size();
    }

    std::string nextText;
    nextText.reserve(total);
    for (const auto& line : nextLines) {
        nextText.append(line.content);
        nextText.append(line.eol);
    }

    std::string fwd = computeUnifiedDiff(before, nextText);
    std::string inv = computeUnifiedDiff(nextText, before);
    out.ok = true;
    out.changed = (nextText != before);
    out.text = std::move(nextText);
    out.unifiedDiff = std::move(fwd);
    out.inverseDiff = std::move(inv);
    return out;
}

TextPatchOutcome applyUtf16RangeSplice(
    std::string_view before,
    std::size_t startUtf16,
    std::size_t endUtf16,
    std::string_view replacement) {
    TextPatchOutcome out;
    if (startUtf16 > endUtf16) {
        out.errorCode = "invalid_range";
        out.errorMessage = "Range start must be <= range end";
        return out;
    }
    const auto startByte = utf16OffsetToUtf8Byte(before, startUtf16);
    const auto endByte = utf16OffsetToUtf8Byte(before, endUtf16);
    if (!startByte.has_value() || !endByte.has_value()) {
        out.errorCode = "range_out_of_bounds";
        out.errorMessage = "UTF-16 range offset is out of bounds or splits a surrogate pair";
        return out;
    }

    std::string nextText;
    nextText.reserve(before.size() - (*endByte - *startByte) + replacement.size());
    nextText.append(before.substr(0U, *startByte));
    nextText.append(replacement);
    nextText.append(before.substr(*endByte));

    std::string fwd = computeUnifiedDiff(before, nextText);
    std::string inv = computeUnifiedDiff(nextText, before);
    out.ok = true;
    out.changed = (nextText != before);
    out.text = std::move(nextText);
    out.unifiedDiff = std::move(fwd);
    out.inverseDiff = std::move(inv);
    return out;
}

TextPatchOutcome applyStoredTextPatchPayload(
    std::string_view text,
    std::string_view payload) {
    // JSON envelope check first when payload starts with '{'.
    std::size_t firstNonWs = payload.find_first_not_of(" \t\r\n");
    if (firstNonWs != std::string_view::npos && payload[firstNonWs] == '{') {
        Ordered parsed;
        std::string parseErr;
        if (savejson::parseStrict(payload, parsed, parseErr) && parsed.is_object()) {
            const std::string format = parsed.value("format", std::string{});
            if (format == "unified_diff" && parsed.contains("diff") && parsed["diff"].is_string()) {
                return applyUnifiedDiff(text, parsed["diff"].get<std::string>());
            }
            if (format == "replace" && parsed.contains("text") && parsed["text"].is_string()) {
                const std::string nextText = parsed["text"].get<std::string>();
                TextPatchOutcome out;
                out.ok = true;
                out.changed = (nextText != text);
                out.text = nextText;
                out.unifiedDiff = computeUnifiedDiff(text, nextText);
                out.inverseDiff = computeUnifiedDiff(nextText, text);
                return out;
            }
        }
    }
    return applyUnifiedDiff(text, payload);
}

} // namespace nodetool::document_cores::patch
