#include "extras/extras_core.h"
#include "extras/extras_internal.h"

namespace nodetool::document_cores::extras {

namespace {

using savejson::Ordered;

Ordered makeDefaultForKind(ExtraDocumentKind kind, bool& wrappedOut) {
    switch (kind) {
        case ExtraDocumentKind::ImageDocument:
            wrappedOut = true;
            return detail::makeDefaultSketchDocument();
        case ExtraDocumentKind::Application:
            wrappedOut = false;
            return detail::makeDefaultApplicationDocument();
        case ExtraDocumentKind::JsScript:
            wrappedOut = false;
            return detail::makeDefaultJsScriptDocument();
        case ExtraDocumentKind::Game:
            wrappedOut = false;
            return detail::makeDefaultGameDocument();
        case ExtraDocumentKind::Model3d:
            wrappedOut = false;
            return detail::makeDefaultModel3dDocument();
        case ExtraDocumentKind::TextDocument:
            wrappedOut = false;
            return detail::makeDefaultTextDocument();
    }
    wrappedOut = false;
    return Ordered::object();
}

bool initForKind(
    ExtraDocumentKind kind,
    const Ordered& parsed,
    Ordered& outDoc,
    bool& outWrapped,
    detail::OpError& err) {
    switch (kind) {
        case ExtraDocumentKind::ImageDocument:
            return detail::initSketchDocument(parsed, outDoc, outWrapped, err);
        case ExtraDocumentKind::Application:
            return detail::initApplicationDocument(parsed, outDoc, outWrapped, err);
        case ExtraDocumentKind::JsScript:
            return detail::initJsScriptDocument(parsed, outDoc, outWrapped, err);
        case ExtraDocumentKind::Game:
            return detail::initGameDocument(parsed, outDoc, outWrapped, err);
        case ExtraDocumentKind::Model3d:
            return detail::initModel3dDocument(parsed, outDoc, outWrapped, err);
        case ExtraDocumentKind::TextDocument:
            return detail::initTextDocument(parsed, outDoc, outWrapped, err);
    }
    err = detail::OpError{"invalid_kind", "Unknown extra document kind"};
    return false;
}

detail::SingleOpResult executeOpForKind(
    ExtraDocumentKind kind,
    Ordered& doc,
    bool wrapped,
    const Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex) {
    switch (kind) {
        case ExtraDocumentKind::ImageDocument:
            return detail::executeSketchOp(doc, wrapped, op, idSeed, batchOpIndex);
        case ExtraDocumentKind::Application:
            return detail::executeApplicationOp(doc, wrapped, op, idSeed, batchOpIndex);
        case ExtraDocumentKind::JsScript:
            return detail::executeJsScriptOp(doc, wrapped, op, idSeed, batchOpIndex);
        case ExtraDocumentKind::Game:
            return detail::executeGameOp(doc, wrapped, op, idSeed, batchOpIndex);
        case ExtraDocumentKind::Model3d:
            return detail::executeModel3dOp(doc, wrapped, op, idSeed, batchOpIndex);
        case ExtraDocumentKind::TextDocument:
            return detail::executeTextDocumentOp(doc, wrapped, op, idSeed, batchOpIndex);
    }
    detail::SingleOpResult res;
    res.error = detail::OpError{"invalid_kind", "Unknown extra document kind"};
    return res;
}

Ordered computeDeltaForKind(
    ExtraDocumentKind kind,
    const Ordered& before,
    const Ordered& after,
    bool wrapped) {
    switch (kind) {
        case ExtraDocumentKind::ImageDocument:
            return detail::computeSketchDelta(before, after, wrapped);
        case ExtraDocumentKind::Application:
            return detail::computeApplicationDelta(before, after, wrapped);
        case ExtraDocumentKind::JsScript:
            return detail::computeJsScriptDelta(before, after, wrapped);
        case ExtraDocumentKind::Game:
            return detail::computeGameDelta(before, after, wrapped);
        case ExtraDocumentKind::Model3d:
            return detail::computeModel3dDelta(before, after, wrapped);
        case ExtraDocumentKind::TextDocument:
            return detail::computeTextDocumentDelta(before, after, wrapped);
    }
    return Ordered::object();
}

bool applyDeltaForKind(
    ExtraDocumentKind kind,
    Ordered& doc,
    bool wrapped,
    const Ordered& delta,
    detail::OpError& err) {
    switch (kind) {
        case ExtraDocumentKind::ImageDocument:
            return detail::applySketchDelta(doc, wrapped, delta, err);
        case ExtraDocumentKind::Application:
            return detail::applyApplicationDelta(doc, wrapped, delta, err);
        case ExtraDocumentKind::JsScript:
            return detail::applyJsScriptDelta(doc, wrapped, delta, err);
        case ExtraDocumentKind::Game:
            return detail::applyGameDelta(doc, wrapped, delta, err);
        case ExtraDocumentKind::Model3d:
            return detail::applyModel3dDelta(doc, wrapped, delta, err);
        case ExtraDocumentKind::TextDocument:
            return detail::applyTextDocumentDelta(doc, wrapped, delta, err);
    }
    err = detail::OpError{"invalid_kind", "Unknown extra document kind"};
    return false;
}

ExtraOpOutcome makeOutcomeError(
    std::string code,
    std::string message,
    std::int64_t revision,
    std::optional<std::size_t> failedIndex = std::nullopt) {
    ExtraOpOutcome out;
    out.ok = false;
    out.errorCode = std::move(code);
    out.errorMessage = std::move(message);
    out.revision = revision;
    out.failedIndex = failedIndex;
    return out;
}

} // namespace

std::optional<ExtraDocumentKind> parseExtraDocumentKind(std::string_view kind) noexcept {
    if (kind == "image_document" || kind == "sketch") {
        return ExtraDocumentKind::ImageDocument;
    }
    if (kind == "application") {
        return ExtraDocumentKind::Application;
    }
    if (kind == "jsscript") {
        return ExtraDocumentKind::JsScript;
    }
    if (kind == "game") {
        return ExtraDocumentKind::Game;
    }
    if (kind == "model3d") {
        return ExtraDocumentKind::Model3d;
    }
    if (kind == "text-document") {
        return ExtraDocumentKind::TextDocument;
    }
    return std::nullopt;
}

std::string_view extraDocumentKindName(ExtraDocumentKind kind) noexcept {
    switch (kind) {
        case ExtraDocumentKind::ImageDocument:
            return "image_document";
        case ExtraDocumentKind::Application:
            return "application";
        case ExtraDocumentKind::JsScript:
            return "jsscript";
        case ExtraDocumentKind::Game:
            return "game";
        case ExtraDocumentKind::Model3d:
            return "model3d";
        case ExtraDocumentKind::TextDocument:
            return "text-document";
    }
    return "unknown";
}

ExtraDocumentCore::ExtraDocumentCore(ExtraDocumentKind kind)
    : kind_(kind),
      wrapped_(false),
      doc_(Ordered::object()),
      revision_(0) {
    doc_ = makeDefaultForKind(kind_, wrapped_);
}

ExtraOpOutcome ExtraDocumentCore::init(std::string_view initialJson) {
    return initWithPrepare(initialJson, nullptr, nullptr);
}

ExtraOpOutcome ExtraDocumentCore::initWithPrepare(
    std::string_view initialJson,
    PrepareOpCallback prepareFn,
    void* ctx) {
    Ordered nextDoc;
    bool nextWrapped = false;
    if (initialJson.empty()) {
        nextDoc = makeDefaultForKind(kind_, nextWrapped);
    } else {
        Ordered parsed;
        std::string parseErr;
        if (!savejson::parseStrict(initialJson, parsed, parseErr, savejson::kMaxJsonDepth)) {
            return makeOutcomeError("invalid_json", std::move(parseErr), revision_);
        }
        detail::OpError err;
        if (!initForKind(kind_, parsed, nextDoc, nextWrapped, err)) {
            return makeOutcomeError(std::move(err.code), std::move(err.message), revision_);
        }
    }
    if (!savejson::checkDepth(nextDoc, savejson::kMaxJsonDepth)) {
        return makeOutcomeError("invalid_document", "Document nesting depth exceeds maximum limit", revision_);
    }

    ExtraOpOutcome out;
    out.ok = true;
    out.changed = false;
    out.revision = 0;
    out.document = nextDoc;
    out.delta = detail::makeNoOpDelta(kind_);
    out.inverseDelta = detail::makeNoOpDelta(kind_);
    out.idMap = Ordered::object();

    if (prepareFn != nullptr) {
        prepareFn(ctx, out, true);
    }

    // Nonthrowing commit step.
    doc_.swap(nextDoc);
    wrapped_ = nextWrapped;
    revision_ = 0;
    return out;
}

ExtraOpOutcome ExtraDocumentCore::applyOp(
    std::string_view opJson,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    bool includeDocument) {
    return applyOpWithPrepare(opJson, idSeed, batchOpIndex, includeDocument, nullptr, nullptr);
}

ExtraOpOutcome ExtraDocumentCore::applyOpWithPrepare(
    std::string_view opJson,
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    bool includeDocument,
    PrepareOpCallback prepareFn,
    void* ctx) {
    Ordered op;
    std::string parseErr;
    if (!savejson::parseStrict(opJson, op, parseErr, savejson::kMaxJsonDepth)) {
        return makeOutcomeError("invalid_json", std::move(parseErr), revision_);
    }

    Ordered working = doc_;
    detail::SingleOpResult res;
    try {
        res = executeOpForKind(kind_, working, wrapped_, op, idSeed, batchOpIndex);
    } catch (const nlohmann::json::exception& ex) {
        return makeOutcomeError("invalid_argument", ex.what(), revision_);
    }
    if (!res.ok) {
        return makeOutcomeError(std::move(res.error.code), std::move(res.error.message), revision_);
    }
    if (!savejson::checkDepth(working, savejson::kMaxJsonDepth)) {
        return makeOutcomeError("invalid_document", "Resulting document nesting depth exceeds maximum limit", revision_);
    }

    const bool netChanged = res.changed && (working != doc_);
    if (netChanged && revision_ == std::numeric_limits<std::int64_t>::max()) {
        return makeOutcomeError("revision_overflow", "Document revision limit reached", revision_);
    }

    const std::int64_t nextRevision = netChanged ? (revision_ + 1) : revision_;
    Ordered delta = detail::makeNoOpDelta(kind_);
    Ordered inverseDelta = detail::makeNoOpDelta(kind_);
    if (netChanged) {
        delta = computeDeltaForKind(kind_, doc_, working, wrapped_);
        inverseDelta = computeDeltaForKind(kind_, working, doc_, wrapped_);
    }

    ExtraOpOutcome out;
    out.ok = true;
    out.changed = netChanged;
    out.revision = nextRevision;
    if (includeDocument) {
        out.document = netChanged ? working : doc_;
    }
    out.delta = std::move(delta);
    out.inverseDelta = std::move(inverseDelta);
    out.idMap = std::move(res.idMap);

    if (prepareFn != nullptr) {
        prepareFn(ctx, out, includeDocument);
    }

    // Nonthrowing commit step.
    if (netChanged) {
        doc_.swap(working);
        revision_ = nextRevision;
    }
    return out;
}

ExtraOpOutcome ExtraDocumentCore::applyBatch(
    std::string_view opsJson,
    std::string_view idSeed,
    bool includeDocument) {
    return applyBatchWithPrepare(opsJson, idSeed, includeDocument, nullptr, nullptr);
}

ExtraOpOutcome ExtraDocumentCore::applyBatchWithPrepare(
    std::string_view opsJson,
    std::string_view idSeed,
    bool includeDocument,
    PrepareOpCallback prepareFn,
    void* ctx) {
    Ordered ops;
    std::string parseErr;
    if (!savejson::parseStrict(opsJson, ops, parseErr, savejson::kMaxJsonDepth)) {
        return makeOutcomeError("invalid_json", std::move(parseErr), revision_);
    }
    if (!ops.is_array()) {
        return makeOutcomeError("invalid_argument", "applyBatch requires a JSON array of ops", revision_);
    }
    if (ops.empty() || ops.size() > kMaxExtraBatchOps) {
        return makeOutcomeError("invalid_argument", "applyBatch requires between 1 and 64 ops", revision_);
    }

    Ordered working = doc_;
    bool anyChanged = false;
    Ordered mergedIdMap = Ordered::object();

    for (std::size_t i = 0; i < ops.size(); ++i) {
        detail::SingleOpResult res;
        try {
            res = executeOpForKind(
                kind_, working, wrapped_, ops[i], idSeed, static_cast<std::uint64_t>(i));
        } catch (const nlohmann::json::exception& ex) {
            return makeOutcomeError("invalid_argument", ex.what(), revision_, i);
        }
        if (!res.ok) {
            return makeOutcomeError(
                std::move(res.error.code),
                std::move(res.error.message),
                revision_,
                i);
        }
        if (res.changed) {
            anyChanged = true;
        }
        if (res.idMap.is_object()) {
            for (const auto& [k, v] : res.idMap.items()) {
                mergedIdMap[k] = v;
                mergedIdMap[std::to_string(i) + "." + k] = v;
            }
        }
    }

    if (!savejson::checkDepth(working, savejson::kMaxJsonDepth)) {
        return makeOutcomeError("invalid_document", "Resulting document nesting depth exceeds maximum limit", revision_);
    }

    const bool netChanged = anyChanged && (working != doc_);
    if (netChanged && revision_ == std::numeric_limits<std::int64_t>::max()) {
        return makeOutcomeError("revision_overflow", "Document revision limit reached", revision_);
    }

    const std::int64_t nextRevision = netChanged ? (revision_ + 1) : revision_;
    Ordered delta = detail::makeNoOpDelta(kind_);
    Ordered inverseDelta = detail::makeNoOpDelta(kind_);
    if (netChanged) {
        delta = computeDeltaForKind(kind_, doc_, working, wrapped_);
        inverseDelta = computeDeltaForKind(kind_, working, doc_, wrapped_);
    }

    ExtraOpOutcome out;
    out.ok = true;
    out.changed = netChanged;
    out.revision = nextRevision;
    if (includeDocument) {
        out.document = netChanged ? working : doc_;
    }
    out.delta = std::move(delta);
    out.inverseDelta = std::move(inverseDelta);
    out.idMap = std::move(mergedIdMap);

    if (prepareFn != nullptr) {
        prepareFn(ctx, out, includeDocument);
    }

    // Nonthrowing commit step.
    if (netChanged) {
        doc_.swap(working);
        revision_ = nextRevision;
    }
    return out;
}

ExtraApplyDeltaOutcome ExtraDocumentCore::applyDelta(
    std::string_view deltaJson,
    bool includeDocument) {
    return applyDeltaWithPrepare(deltaJson, includeDocument, nullptr, nullptr);
}

ExtraApplyDeltaOutcome ExtraDocumentCore::applyDeltaWithPrepare(
    std::string_view deltaJson,
    bool includeDocument,
    PrepareDeltaCallback prepareFn,
    void* ctx) {
    Ordered delta;
    std::string parseErr;
    if (!savejson::parseStrict(deltaJson, delta, parseErr, savejson::kMaxJsonDepth)) {
        ExtraApplyDeltaOutcome out;
        out.ok = false;
        out.errorCode = "invalid_json";
        out.errorMessage = std::move(parseErr);
        out.revision = revision_;
        return out;
    }

    // Accept legacy empty `{}` and kind-only no-op deltas as unchanged before dispatching.
    const bool isLegacyEmptyNoOp = delta.is_object() && delta.empty();
    const bool isKindOnlyNoOp =
        delta.is_object() && delta.size() == 1U &&
        delta.contains("kind") && delta["kind"].is_string() &&
        delta["kind"].get<std::string>() == extraDocumentKindName(kind_);
    if (isLegacyEmptyNoOp || isKindOnlyNoOp) {
        ExtraApplyDeltaOutcome out;
        out.ok = true;
        out.changed = false;
        out.revision = revision_;
        if (includeDocument) {
            out.document = doc_;
        }
        out.inverseDelta = detail::makeNoOpDelta(kind_);
        if (prepareFn != nullptr) {
            prepareFn(ctx, out, includeDocument);
        }
        return out;
    }

    Ordered working = doc_;
    detail::OpError err;
    bool appliedOk = false;
    try {
        appliedOk = applyDeltaForKind(kind_, working, wrapped_, delta, err);
    } catch (const nlohmann::json::exception& ex) {
        err = detail::OpError{"invalid_delta", ex.what()};
        appliedOk = false;
    }
    if (!appliedOk) {
        ExtraApplyDeltaOutcome out;
        out.ok = false;
        out.errorCode = std::move(err.code);
        out.errorMessage = std::move(err.message);
        out.revision = revision_;
        return out;
    }
    if (!savejson::checkDepth(working, savejson::kMaxJsonDepth)) {
        ExtraApplyDeltaOutcome out;
        out.ok = false;
        out.errorCode = "invalid_document";
        out.errorMessage = "Resulting document nesting depth exceeds maximum limit";
        out.revision = revision_;
        return out;
    }

    const bool netChanged = (working != doc_);
    if (netChanged && revision_ == std::numeric_limits<std::int64_t>::max()) {
        ExtraApplyDeltaOutcome out;
        out.ok = false;
        out.errorCode = "revision_overflow";
        out.errorMessage = "Document revision limit reached";
        out.revision = revision_;
        return out;
    }

    const std::int64_t nextRevision = netChanged ? (revision_ + 1) : revision_;
    Ordered inverseDelta = detail::makeNoOpDelta(kind_);
    if (netChanged) {
        inverseDelta = computeDeltaForKind(kind_, working, doc_, wrapped_);
    }

    ExtraApplyDeltaOutcome out;
    out.ok = true;
    out.changed = netChanged;
    out.revision = nextRevision;
    if (includeDocument) {
        out.document = netChanged ? working : doc_;
    }
    out.inverseDelta = std::move(inverseDelta);

    if (prepareFn != nullptr) {
        prepareFn(ctx, out, includeDocument);
    }

    // Nonthrowing commit step.
    if (netChanged) {
        doc_.swap(working);
        revision_ = nextRevision;
    }
    return out;
}

std::string ExtraDocumentCore::getSnapshot(int indent) const {
    return savejson::stringify(doc_, indent);
}

} // namespace nodetool::document_cores::extras
