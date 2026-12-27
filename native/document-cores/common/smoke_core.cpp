#include "smoke_core.h"
#include "id_seed.h"

#include <new>
#include <stdexcept>
#include <string>

namespace nodetool::document_cores {
namespace {

// Largest integer exactly representable across C++, SQLite, N-API, and JS (2^53 - 1).
constexpr std::int64_t kMaxSafeRevision = 9007199254740991LL;

bool parseRevisionField(
    const savejson::Ordered& doc,
    std::int64_t& outRev,
    std::string& errorMessage) {
    if (!doc.contains("revision")) {
        outRev = 0;
        return true;
    }
    const auto& revVal = doc["revision"];
    if (revVal.is_number_unsigned()) {
        const auto uval = revVal.get<std::uint64_t>();
        if (uval > static_cast<std::uint64_t>(kMaxSafeRevision)) {
            errorMessage = "Initial revision exceeds maximum interoperable revision";
            return false;
        }
        outRev = static_cast<std::int64_t>(uval);
        return true;
    }
    if (revVal.is_number_integer()) {
        const auto sval = revVal.get<std::int64_t>();
        if (sval < 0 || sval > kMaxSafeRevision) {
            errorMessage = "Initial revision must be between 0 and 9007199254740991";
            return false;
        }
        outRev = sval;
        return true;
    }
    errorMessage = "Initial revision must be a non-negative integer";
    return false;
}

SmokeOpOutcome makeError(std::string code, std::string message, std::int64_t revision) {
    SmokeOpOutcome outcome;
    outcome.ok = false;
    outcome.errorCode = std::move(code);
    outcome.errorMessage = std::move(message);
    outcome.revision = revision;
    outcome.document = savejson::Ordered::object();
    outcome.delta = savejson::Ordered::object();
    outcome.idMap = savejson::Ordered::object();
    return outcome;
}

} // namespace

SmokeDocumentCore::SmokeDocumentCore()
    : doc_(makeDefaultDocument()), revision_(0) {}

savejson::Ordered SmokeDocumentCore::makeDefaultDocument() {
    savejson::Ordered doc = savejson::Ordered::object();
    doc["kind"] = "smoke";
    doc["revision"] = 0;
    doc["items"] = savejson::Ordered::object();
    doc["meta"] = savejson::Ordered::object();
    return doc;
}

SmokeOpOutcome SmokeDocumentCore::init(std::string_view initialJson) {
    savejson::Ordered nextDoc;
    std::int64_t nextRev = 0;

    if (initialJson.empty()) {
        nextDoc = makeDefaultDocument();
        nextRev = 0;
    } else {
        savejson::Ordered parsed;
        std::string parseErr;
        if (!savejson::parseStrict(initialJson, parsed, parseErr)) {
            return makeError("invalid_json", std::move(parseErr), revision_);
        }
        if (!parsed.is_object()) {
            return makeError("invalid_document", "Initial smoke document must be a JSON object", revision_);
        }
        if (!parsed.contains("kind")) {
            parsed["kind"] = "smoke";
        }
        if (!parsed.contains("items") || !parsed["items"].is_object()) {
            parsed["items"] = savejson::Ordered::object();
        }
        if (!parsed.contains("meta") || !parsed["meta"].is_object()) {
            parsed["meta"] = savejson::Ordered::object();
        }
        std::string revErr;
        if (!parseRevisionField(parsed, nextRev, revErr)) {
            return makeError("invalid_revision", std::move(revErr), revision_);
        }
        parsed["revision"] = nextRev;
        nextDoc = std::move(parsed);
    }

    SmokeOpOutcome outcome;
    outcome.ok = true;
    outcome.revision = nextRev;
    outcome.document = nextDoc;
    outcome.delta = savejson::Ordered::object();
    outcome.idMap = savejson::Ordered::object();

    // Non-throwing commit after all allocating outcome fields are prepared.
    doc_.swap(nextDoc);
    revision_ = nextRev;
    return outcome;
}

SmokeOpOutcome SmokeDocumentCore::applyOp(
    std::string_view opJson,
    std::string_view idSeed,
    std::uint64_t batchOpIndex) {
    if (opJson.empty()) {
        return makeError("invalid_op", "Operation JSON must not be empty", revision_);
    }

    savejson::Ordered op;
    std::string parseErr;
    if (!savejson::parseStrict(opJson, op, parseErr)) {
        return makeError("invalid_json", std::move(parseErr), revision_);
    }
    if (!op.is_object() || !op.contains("type") || !op["type"].is_string()) {
        return makeError("invalid_op", "Operation must be a JSON object with string field 'type'", revision_);
    }

    const std::string& type = op["type"].get_ref<const std::string&>();

    // Phase 0 test hook to verify C ABI exception trapping across static C++20, N-API, and WASM.
    if (type == "triggerError") {
        const std::string mode = (op.contains("mode") && op["mode"].is_string())
                                     ? op["mode"].get<std::string>()
                                     : std::string("bad_alloc");
        if (mode == "bad_alloc") {
            throw std::bad_alloc();
        }
        if (mode == "runtime_error") {
            throw std::runtime_error("smoke simulated runtime error");
        }
        if (mode == "unknown") {
            // NOLINTNEXTLINE(hicpp-exception-baseclass): intentional non-std::exception test for catch(...)
            throw 42;
        }
        return makeError("invalid_op", "Unsupported triggerError mode", revision_);
    }

    if (revision_ < 0 || revision_ >= kMaxSafeRevision) {
        return makeError("revision_overflow", "Document revision would overflow interoperable range", revision_);
    }

    savejson::Ordered nextDoc = doc_;
    savejson::Ordered delta = savejson::Ordered::object();
    savejson::Ordered idMap = savejson::Ordered::object();
    delta["kind"] = "smoke";

    if (type == "setMeta") {
        if (!op.contains("key") || !op["key"].is_string() || !op.contains("value")) {
            return makeError("invalid_op", "setMeta requires string 'key' and 'value'", revision_);
        }
        const std::string& key = op["key"].get_ref<const std::string&>();
        nextDoc["meta"][key] = op["value"];
        savejson::Ordered setObj = savejson::Ordered::object();
        setObj[key] = op["value"];
        delta["meta"] = savejson::Ordered::object();
        delta["meta"]["set"] = std::move(setObj);
    } else if (type == "setNumber") {
        if (!op.contains("key") || !op["key"].is_string() || !op.contains("value") || !op["value"].is_number()) {
            return makeError("invalid_op", "setNumber requires string 'key' and numeric 'value'", revision_);
        }
        const std::string& key = op["key"].get_ref<const std::string&>();
        const double num = op["value"].get<double>();
        nextDoc["meta"][key] = num;
        savejson::Ordered setObj = savejson::Ordered::object();
        setObj[key] = num;
        delta["meta"] = savejson::Ordered::object();
        delta["meta"]["set"] = std::move(setObj);
    } else if (type == "addItem") {
        if (!op.contains("label") || !op["label"].is_string()) {
            return makeError("invalid_op", "addItem requires string 'label'", revision_);
        }
        std::string itemId;
        std::uint64_t mintOrdinal = 0;
        if (op.contains("id") && op["id"].is_string() && !op["id"].get_ref<const std::string&>().empty()) {
            itemId = op["id"].get<std::string>();
        } else {
            if (idSeed.empty()) {
                return makeError("invalid_id_seed", "addItem without explicit 'id' requires non-empty idSeed", revision_);
            }
            itemId = mintDeterministicId(idSeed, batchOpIndex, mintOrdinal);
            ++mintOrdinal;
            idMap["item"] = itemId;
        }
        savejson::Ordered item = savejson::Ordered::object();
        item["id"] = itemId;
        item["label"] = op["label"];
        if (op.contains("weight") && op["weight"].is_number()) {
            item["weight"] = op["weight"].get<double>();
        }
        nextDoc["items"][itemId] = item;
        delta["items"] = savejson::Ordered::object();
        delta["items"]["upserted"] = savejson::Ordered::array();
        delta["items"]["upserted"].push_back(std::move(item));
        delta["items"]["removed"] = savejson::Ordered::array();
    } else if (type == "removeItem") {
        if (!op.contains("id") || !op["id"].is_string()) {
            return makeError("invalid_op", "removeItem requires string 'id'", revision_);
        }
        const std::string& itemId = op["id"].get_ref<const std::string&>();
        if (!nextDoc["items"].contains(itemId)) {
            return makeError("not_found", "Item not found: " + itemId, revision_);
        }
        nextDoc["items"].erase(itemId);
        delta["items"] = savejson::Ordered::object();
        delta["items"]["upserted"] = savejson::Ordered::array();
        delta["items"]["removed"] = savejson::Ordered::array();
        delta["items"]["removed"].push_back(itemId);
    } else {
        return makeError("unknown_op", "Unsupported smoke op type: " + type, revision_);
    }

    if (!savejson::checkDepth(nextDoc)) {
        return makeError("max_depth_exceeded", "Document nesting depth exceeds maximum", revision_);
    }

    const std::int64_t nextRev = revision_ + 1;
    // Synchronize the embedded revision on every transition while keeping it out of `delta`.
    if (nextDoc.contains("revision")) {
        nextDoc["revision"] = nextRev;
    }

    SmokeOpOutcome outcome;
    outcome.ok = true;
    outcome.revision = nextRev;
    outcome.document = nextDoc;
    outcome.delta = std::move(delta);
    outcome.idMap = std::move(idMap);

    // Non-throwing commit after all allocating outcome fields are prepared.
    doc_.swap(nextDoc);
    revision_ = nextRev;
    return outcome;
}

std::string SmokeDocumentCore::getSnapshot(int indent) const {
    return savejson::stringify(doc_, indent);
}

std::string SmokeDocumentCore::mintId(
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t mintOrdinal) {
    return mintDeterministicId(idSeed, batchOpIndex, mintOrdinal);
}

std::string SmokeDocumentCore::formatJson(std::string_view jsonText, int indent) {
    savejson::Ordered parsed;
    std::string parseErr;
    if (!savejson::parseStrict(jsonText, parsed, parseErr)) {
        throw std::invalid_argument(parseErr);
    }
    return savejson::stringify(parsed, indent);
}

std::string SmokeDocumentCore::formatJsNumber(double value) {
    return savejson::jsNumber(value);
}

} // namespace nodetool::document_cores
