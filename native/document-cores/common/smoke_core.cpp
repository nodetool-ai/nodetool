#include "smoke_core.h"
#include "id_seed.h"

#include <new>
#include <stdexcept>
#include <string>

namespace nodetool::document_cores {
namespace {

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
    if (initialJson.empty()) {
        doc_ = makeDefaultDocument();
        revision_ = 0;
    } else {
        auto parsed = savejson::Ordered::parse(initialJson);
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
        std::int64_t rev = 0;
        if (parsed.contains("revision") && parsed["revision"].is_number_integer()) {
            rev = parsed["revision"].get<std::int64_t>();
        } else {
            parsed["revision"] = 0;
        }
        doc_ = std::move(parsed);
        revision_ = rev;
    }

    SmokeOpOutcome outcome;
    outcome.ok = true;
    outcome.revision = revision_;
    outcome.document = doc_;
    outcome.delta = savejson::Ordered::object();
    outcome.idMap = savejson::Ordered::object();
    return outcome;
}

SmokeOpOutcome SmokeDocumentCore::applyOp(
    std::string_view opJson,
    std::string_view idSeed,
    std::uint64_t batchOpIndex) {
    if (opJson.empty()) {
        return makeError("invalid_op", "Operation JSON must not be empty", revision_);
    }

    const auto op = savejson::Ordered::parse(opJson);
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

    ++revision_;
    nextDoc["revision"] = revision_;
    doc_ = std::move(nextDoc);

    SmokeOpOutcome outcome;
    outcome.ok = true;
    outcome.revision = revision_;
    outcome.document = doc_;
    outcome.delta = std::move(delta);
    outcome.idMap = std::move(idMap);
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
    const auto parsed = savejson::Ordered::parse(jsonText);
    return savejson::stringify(parsed, indent);
}

std::string SmokeDocumentCore::formatJsNumber(double value) {
    return savejson::jsNumber(value);
}

} // namespace nodetool::document_cores
