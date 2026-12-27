#include "extras/extras_internal.h"

namespace nodetool::document_cores::extras::detail {

namespace {

std::string_view textKey(bool useContentKey) noexcept {
    return useContentKey ? std::string_view{"content"} : std::string_view{"text"};
}

std::string readText(const Ordered& doc, bool useContentKey) {
    const std::string key(textKey(useContentKey));
    if (doc.is_object() && doc.contains(key) && doc[key].is_string()) {
        return doc[key].get<std::string>();
    }
    return {};
}

void writeText(Ordered& doc, bool useContentKey, std::string value) {
    doc[std::string(textKey(useContentKey))] = std::move(value);
}

std::size_t countLines(std::string_view text) noexcept {
    if (text.empty()) {
        return 0U;
    }
    std::size_t count = 1U;
    for (std::size_t i = 0; i < text.size(); ++i) {
        if (text[i] == '\n' && i + 1U < text.size()) {
            ++count;
        }
    }
    return count;
}

} // namespace

Ordered makeDefaultTextDocument() {
    Ordered doc = Ordered::object();
    doc["text"] = "";
    return doc;
}

bool initTextDocument(const Ordered& parsed, Ordered& outDoc, bool& outWrapped, OpError& err) {
    if (parsed.is_string()) {
        outWrapped = false;
        outDoc = Ordered::object();
        outDoc["text"] = parsed.get<std::string>();
        return true;
    }
    if (!parsed.is_object()) {
        err = OpError{"invalid_document", "Text document must be a JSON object or string"};
        return false;
    }
    outDoc = parsed;
    if (outDoc.contains("text") && outDoc["text"].is_string()) {
        outWrapped = false;
        return true;
    }
    if (outDoc.contains("content") && outDoc["content"].is_string()) {
        outWrapped = true;
        return true;
    }
    outWrapped = false;
    outDoc["text"] = "";
    return true;
}

SingleOpResult executeTextDocumentOp(
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view /*idSeed*/,
    std::uint64_t /*batchOpIndex*/) {
    SingleOpResult res;
    if (!op.is_object() || !op.contains("op") || !op["op"].is_string()) {
        res.error = OpError{"invalid_op", "Text document op must be an object with string 'op'"};
        return res;
    }
    const std::string opName = op["op"].get<std::string>();
    const std::string curText = readText(doc, wrapped);

    if (opName == "replaceRange") {
        if (!op.contains("startOffset") || !op.contains("endOffset") ||
            !op.contains("insertText") || !op["insertText"].is_string()) {
            res.error = OpError{"invalid_argument", "replaceRange requires startOffset, endOffset, and string insertText"};
            return res;
        }
        std::size_t startOff = 0;
        std::size_t endOff = 0;
        if (!isNonNegativeIntJson(op["startOffset"], startOff) ||
            !isNonNegativeIntJson(op["endOffset"], endOff) ||
            endOff < startOff) {
            res.error = OpError{"invalid_argument", "replaceRange requires non-negative offsets with endOffset >= startOffset"};
            return res;
        }
        const auto patched = patch::applyUtf16RangeSplice(
            curText, startOff, endOff, op["insertText"].get<std::string>());
        if (!patched.ok) {
            res.error = OpError{patched.errorCode, patched.errorMessage};
            return res;
        }
        writeText(doc, wrapped, patched.text);
        res.ok = true;
        res.changed = patched.changed;
        return res;
    }

    if (opName == "replaceLines") {
        if (!op.contains("startLine") || !op.contains("endLine") ||
            !op.contains("lines") || !op["lines"].is_array()) {
            res.error = OpError{"invalid_argument", "replaceLines requires startLine, endLine, and string array lines"};
            return res;
        }
        std::size_t startLine = 0;
        std::size_t endLine = 0;
        if (!isNonNegativeIntJson(op["startLine"], startLine) ||
            !isNonNegativeIntJson(op["endLine"], endLine) ||
            endLine < startLine) {
            res.error = OpError{"invalid_argument", "replaceLines requires non-negative line numbers with endLine >= startLine"};
            return res;
        }
        std::vector<std::string> lines;
        lines.reserve(op["lines"].size());
        for (const auto& item : op["lines"]) {
            if (!item.is_string()) {
                res.error = OpError{"invalid_argument", "replaceLines entries must be strings"};
                return res;
            }
            lines.push_back(item.get<std::string>());
        }
        const auto patched = patch::applyLineSplice(curText, startLine, endLine - startLine, lines);
        if (!patched.ok) {
            res.error = OpError{patched.errorCode, patched.errorMessage};
            return res;
        }
        writeText(doc, wrapped, patched.text);
        res.ok = true;
        res.changed = patched.changed;
        return res;
    }

    if (opName == "insertText") {
        if (!op.contains("offset") || !op.contains("text") || !op["text"].is_string()) {
            res.error = OpError{"invalid_argument", "insertText requires non-negative offset and string text"};
            return res;
        }
        std::size_t offset = 0;
        if (!isNonNegativeIntJson(op["offset"], offset)) {
            res.error = OpError{"invalid_argument", "insertText offset must be non-negative integer"};
            return res;
        }
        const auto patched = patch::applyUtf16RangeSplice(
            curText, offset, offset, op["text"].get<std::string>());
        if (!patched.ok) {
            res.error = OpError{patched.errorCode, patched.errorMessage};
            return res;
        }
        writeText(doc, wrapped, patched.text);
        res.ok = true;
        res.changed = patched.changed;
        return res;
    }

    if (opName == "deleteRange") {
        if (!op.contains("startOffset") || !op.contains("endOffset")) {
            res.error = OpError{"invalid_argument", "deleteRange requires startOffset and endOffset"};
            return res;
        }
        std::size_t startOff = 0;
        std::size_t endOff = 0;
        if (!isNonNegativeIntJson(op["startOffset"], startOff) ||
            !isNonNegativeIntJson(op["endOffset"], endOff) ||
            endOff < startOff) {
            res.error = OpError{"invalid_argument", "deleteRange requires non-negative offsets with endOffset >= startOffset"};
            return res;
        }
        const auto patched = patch::applyUtf16RangeSplice(curText, startOff, endOff, "");
        if (!patched.ok) {
            res.error = OpError{patched.errorCode, patched.errorMessage};
            return res;
        }
        writeText(doc, wrapped, patched.text);
        res.ok = true;
        res.changed = patched.changed;
        return res;
    }

    if (opName == "applyUnifiedDiff") {
        if (!op.contains("diff") || !op["diff"].is_string()) {
            res.error = OpError{"invalid_argument", "applyUnifiedDiff requires string 'diff'"};
            return res;
        }
        const auto patched = patch::applyUnifiedDiff(curText, op["diff"].get<std::string>());
        if (!patched.ok) {
            res.error = OpError{patched.errorCode, patched.errorMessage};
            return res;
        }
        writeText(doc, wrapped, patched.text);
        res.ok = true;
        res.changed = patched.changed;
        return res;
    }

    if (opName == "replaceText") {
        if (!op.contains("text") || !op["text"].is_string()) {
            res.error = OpError{"invalid_argument", "replaceText requires string 'text'"};
            return res;
        }
        const std::string nextText = op["text"].get<std::string>();
        writeText(doc, wrapped, nextText);
        res.ok = true;
        res.changed = (nextText != curText);
        return res;
    }

    res.error = OpError{"unknown_op", "Unsupported text-document op: " + opName};
    return res;
}

Ordered computeTextDocumentDelta(const Ordered& before, const Ordered& after, bool wrapped) {
    const std::string bText = readText(before, wrapped);
    const std::string aText = readText(after, wrapped);
    Ordered delta = Ordered::object();
    delta["kind"] = "text-document";
    delta["unifiedDiff"] = patch::computeUnifiedDiff(bText, aText);
    delta["lineCount"] = static_cast<std::uint64_t>(countLines(aText));
    delta["byteLength"] = static_cast<std::uint64_t>(aText.size());
    delta["contentHash"] = sha256Hex(aText);
    return delta;
}

bool applyTextDocumentDelta(Ordered& doc, bool wrapped, const Ordered& delta, OpError& err) {
    if (!delta.is_object() || delta.value("kind", std::string{}) != "text-document") {
        err = OpError{"invalid_delta", "Expected text-document delta with kind 'text-document'"};
        return false;
    }
    if (delta.contains("replaced") && !delta["replaced"].is_boolean()) {
        err = OpError{"invalid_delta", "text-document delta 'replaced' must be boolean"};
        return false;
    }
    const bool replaced = delta.value("replaced", false);
    const bool hasUnifiedDiff = delta.contains("unifiedDiff");
    const bool hasEdits = delta.contains("edits");
    const bool hasText = delta.contains("text");
    if (!hasUnifiedDiff && !hasEdits && !hasText) {
        if (replaced) {
            err = OpError{"invalid_delta", "Replacement text-document delta requires unifiedDiff, edits, or text"};
            return false;
        }
        // Check metadata invariants even if no text edit payload is present.
        const std::string curText = readText(doc, wrapped);
        if (delta.contains("byteLength")) {
            std::size_t expectedBytes = 0;
            if (!isNonNegativeIntJson(delta["byteLength"], expectedBytes) || expectedBytes != curText.size()) {
                err = OpError{"delta_mismatch", "text-document delta byteLength does not match current document"};
                return false;
            }
        }
        if (delta.contains("contentHash")) {
            if (!delta["contentHash"].is_string() || delta["contentHash"].get<std::string>() != sha256Hex(curText)) {
                err = OpError{"delta_mismatch", "text-document delta contentHash does not match current document"};
                return false;
            }
        }
        return true;
    }

    std::string curText = readText(doc, wrapped);
    if (hasUnifiedDiff) {
        if (!delta["unifiedDiff"].is_string()) {
            err = OpError{"invalid_delta", "text-document delta unifiedDiff must be a string"};
            return false;
        }
        const auto applied = patch::applyUnifiedDiff(curText, delta["unifiedDiff"].get<std::string>());
        if (!applied.ok) {
            err = OpError{applied.errorCode, applied.errorMessage};
            return false;
        }
        curText = applied.text;
    } else if (hasEdits) {
        if (!delta["edits"].is_array()) {
            err = OpError{"invalid_delta", "text-document delta edits must be an array"};
            return false;
        }
        for (const auto& edit : delta["edits"]) {
            if (!edit.is_object() || !edit.contains("startOffset") ||
                !edit.contains("endOffset") || !edit.contains("insertText") ||
                !edit["insertText"].is_string()) {
                err = OpError{"invalid_delta", "Invalid text-document edit entry"};
                return false;
            }
            std::size_t s = 0;
            std::size_t e = 0;
            if (!isNonNegativeIntJson(edit["startOffset"], s) ||
                !isNonNegativeIntJson(edit["endOffset"], e) ||
                e < s) {
                err = OpError{"invalid_delta", "Invalid text-document edit offsets"};
                return false;
            }
            const auto applied = patch::applyUtf16RangeSplice(
                curText, s, e, edit["insertText"].get<std::string>());
            if (!applied.ok) {
                err = OpError{applied.errorCode, applied.errorMessage};
                return false;
            }
            curText = applied.text;
        }
    } else if (hasText) {
        if (!delta["text"].is_string()) {
            err = OpError{"invalid_delta", "text-document delta text must be a string"};
            return false;
        }
        curText = delta["text"].get<std::string>();
    }

    if (delta.contains("byteLength")) {
        std::size_t expectedBytes = 0;
        if (!isNonNegativeIntJson(delta["byteLength"], expectedBytes) || expectedBytes != curText.size()) {
            err = OpError{"delta_mismatch", "Resulting text byteLength does not match delta byteLength"};
            return false;
        }
    }
    if (delta.contains("contentHash")) {
        if (!delta["contentHash"].is_string() || delta["contentHash"].get<std::string>() != sha256Hex(curText)) {
            err = OpError{"delta_mismatch", "Resulting text contentHash does not match delta contentHash"};
            return false;
        }
    }

    writeText(doc, wrapped, std::move(curText));
    return true;
}

} // namespace nodetool::document_cores::extras::detail
