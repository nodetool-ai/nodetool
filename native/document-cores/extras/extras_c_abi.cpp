#include "extras/extras_c_abi.h"

#include "common/patch_engine.h"
#include "common/save_json.h"
#include "extras/extras_core.h"

#include <exception>
#include <memory>
#include <new>
#include <optional>
#include <string>
#include <string_view>

namespace {

using nodetool::document_cores::extras::ExtraApplyDeltaOutcome;
using nodetool::document_cores::extras::ExtraDocumentCore;
using nodetool::document_cores::extras::ExtraOpOutcome;
using nodetool::document_cores::extras::parseExtraDocumentKind;
namespace patch = nodetool::document_cores::patch;
namespace savejson = nodetool::document_cores::savejson;

constexpr std::string_view kOomJson =
    R"({"ok":false,"error":{"code":"out_of_memory","message":"Allocation failed"}})";
constexpr std::string_view kUnknownErrorJson =
    R"({"ok":false,"error":{"code":"unknown_error","message":"Unknown native exception"}})";
constexpr std::string_view kDisposedJson =
    R"({"ok":false,"error":{"code":"handle_disposed","message":"Document handle has been disposed"}})";
constexpr std::string_view kNullHandleJson =
    R"({"ok":false,"error":{"code":"invalid_handle","message":"Document handle is null"}})";

} // namespace

// Thread affinity: single-threaded handle; callers must serialize access externally.
struct nt_extra_handle {
    std::unique_ptr<ExtraDocumentCore> core;
    std::string ownedOutput;
    std::string_view outputView;
    bool disposed = false;

    void setOutputOwned(std::string text) noexcept {
        ownedOutput = std::move(text);
        outputView = ownedOutput;
    }

    void setOutputStatic(std::string_view literal) noexcept {
        ownedOutput.clear();
        outputView = literal;
    }
};

namespace {

void writeErrorEnvelope(
    nt_extra_handle& handle,
    std::string_view code,
    std::string_view message,
    std::optional<std::size_t> failedIndex = std::nullopt) noexcept {
    try {
        savejson::Ordered env = savejson::Ordered::object();
        env["ok"] = false;
        savejson::Ordered err = savejson::Ordered::object();
        err["code"] = savejson::sanitizeUtf8(code);
        err["message"] = savejson::sanitizeUtf8(message);
        if (failedIndex.has_value()) {
            err["failedIndex"] = static_cast<std::uint64_t>(*failedIndex);
        }
        env["error"] = std::move(err);
        handle.setOutputOwned(savejson::stringify(env, 0));
    } catch (const std::bad_alloc&) {
        handle.setOutputStatic(kOomJson);
    } catch (...) {
        handle.setOutputStatic(kUnknownErrorJson);
    }
}

template <typename Fn>
nt_doc_status_t trapBoundary(nt_extra_handle_t* handle, bool requireLiveCore, Fn&& fn) noexcept {
    if (handle == nullptr) {
        return NT_DOC_ERR_INVALID_ARGUMENT;
    }
    if (requireLiveCore && (handle->disposed || !handle->core)) {
        handle->setOutputStatic(kDisposedJson);
        return NT_DOC_ERR_DISPOSED;
    }
    try {
        return fn(*handle);
    } catch (const std::bad_alloc&) {
        handle->setOutputStatic(kOomJson);
        return NT_DOC_ERR_OUT_OF_MEMORY;
    } catch (const nlohmann::json::exception& ex) {
        writeErrorEnvelope(*handle, "invalid_json", savejson::sanitizeUtf8(ex.what()));
        return NT_DOC_ERR_INVALID_ARGUMENT;
    } catch (const std::exception& ex) {
        writeErrorEnvelope(*handle, "internal_error", savejson::sanitizeUtf8(ex.what()));
        return NT_DOC_ERR_INTERNAL;
    } catch (...) {
        handle->setOutputStatic(kUnknownErrorJson);
        return NT_DOC_ERR_UNKNOWN;
    }
}

struct PreparedEnvelope {
    std::string json;
};

void prepareOpEnvelopeCallback(void* ctx, const ExtraOpOutcome& outcome, bool includeDocument) {
    auto* prepared = static_cast<PreparedEnvelope*>(ctx);
    savejson::Ordered env = savejson::Ordered::object();
    env["ok"] = true;
    env["changed"] = outcome.changed;
    env["revision"] = outcome.revision;
    if (includeDocument) {
        env["document"] = outcome.document;
    }
    env["delta"] = outcome.delta;
    env["inverseDelta"] = outcome.inverseDelta;
    env["idMap"] = outcome.idMap;
    prepared->json = savejson::stringify(env, 0);
}

void prepareDeltaEnvelopeCallback(void* ctx, const ExtraApplyDeltaOutcome& outcome, bool includeDocument) {
    auto* prepared = static_cast<PreparedEnvelope*>(ctx);
    savejson::Ordered env = savejson::Ordered::object();
    env["ok"] = true;
    env["changed"] = outcome.changed;
    env["revision"] = outcome.revision;
    if (includeDocument) {
        env["document"] = outcome.document;
    }
    env["inverseDelta"] = outcome.inverseDelta;
    prepared->json = savejson::stringify(env, 0);
}

nt_doc_status_t finalizeOpOutcome(
    nt_extra_handle& handle,
    const ExtraOpOutcome& outcome,
    PreparedEnvelope& prepared) noexcept {
    if (!outcome.ok) {
        writeErrorEnvelope(handle, outcome.errorCode, outcome.errorMessage, outcome.failedIndex);
        if (outcome.errorCode == "not_found") {
            return NT_DOC_ERR_NOT_FOUND;
        }
        return NT_DOC_ERR_INVALID_ARGUMENT;
    }
    handle.setOutputOwned(std::move(prepared.json));
    return NT_DOC_OK;
}

nt_doc_status_t finalizeDeltaOutcome(
    nt_extra_handle& handle,
    const ExtraApplyDeltaOutcome& outcome,
    PreparedEnvelope& prepared) noexcept {
    if (!outcome.ok) {
        writeErrorEnvelope(handle, outcome.errorCode, outcome.errorMessage);
        if (outcome.errorCode == "not_found") {
            return NT_DOC_ERR_NOT_FOUND;
        }
        return NT_DOC_ERR_INVALID_ARGUMENT;
    }
    handle.setOutputOwned(std::move(prepared.json));
    return NT_DOC_OK;
}

nt_doc_status_t runApplyOp(
    nt_extra_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index,
    bool includeDocument) noexcept {
    return trapBoundary(handle, true, [&](nt_extra_handle& h) -> nt_doc_status_t {
        if (op_json == nullptr && op_json_len > 0U) {
            writeErrorEnvelope(h, "invalid_argument", "op_json is null with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        if (id_seed == nullptr && id_seed_len > 0U) {
            writeErrorEnvelope(h, "invalid_argument", "id_seed is null with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string_view opView = op_json != nullptr ? std::string_view(op_json, op_json_len) : std::string_view{};
        const std::string_view seedView = id_seed != nullptr ? std::string_view(id_seed, id_seed_len) : std::string_view{};
        PreparedEnvelope prepared;
        const ExtraOpOutcome outcome = h.core->applyOpWithPrepare(
            opView, seedView, batch_op_index, includeDocument, &prepareOpEnvelopeCallback, &prepared);
        return finalizeOpOutcome(h, outcome, prepared);
    });
}

nt_doc_status_t runApplyBatch(
    nt_extra_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len,
    bool includeDocument) noexcept {
    return trapBoundary(handle, true, [&](nt_extra_handle& h) -> nt_doc_status_t {
        if (ops_json == nullptr && ops_json_len > 0U) {
            writeErrorEnvelope(h, "invalid_argument", "ops_json is null with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        if (id_seed == nullptr && id_seed_len > 0U) {
            writeErrorEnvelope(h, "invalid_argument", "id_seed is null with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string_view opsView = ops_json != nullptr ? std::string_view(ops_json, ops_json_len) : std::string_view{};
        const std::string_view seedView = id_seed != nullptr ? std::string_view(id_seed, id_seed_len) : std::string_view{};
        PreparedEnvelope prepared;
        const ExtraOpOutcome outcome = h.core->applyBatchWithPrepare(
            opsView, seedView, includeDocument, &prepareOpEnvelopeCallback, &prepared);
        return finalizeOpOutcome(h, outcome, prepared);
    });
}

nt_doc_status_t runApplyDelta(
    nt_extra_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len,
    bool includeDocument) noexcept {
    return trapBoundary(handle, true, [&](nt_extra_handle& h) -> nt_doc_status_t {
        if (delta_json == nullptr && delta_json_len > 0U) {
            writeErrorEnvelope(h, "invalid_argument", "delta_json is null with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string_view deltaView = delta_json != nullptr
                                               ? std::string_view(delta_json, delta_json_len)
                                               : std::string_view{};
        PreparedEnvelope prepared;
        const ExtraApplyDeltaOutcome outcome = h.core->applyDeltaWithPrepare(
            deltaView, includeDocument, &prepareDeltaEnvelopeCallback, &prepared);
        return finalizeDeltaOutcome(h, outcome, prepared);
    });
}

} // namespace

extern "C" {

nt_extra_handle_t* nt_extra_create(const char* kind, size_t kind_len) {
    if (kind == nullptr || kind_len == 0U) {
        return nullptr;
    }
    const auto parsedKind = parseExtraDocumentKind(std::string_view(kind, kind_len));
    if (!parsedKind.has_value()) {
        return nullptr;
    }
    try {
        auto handle = std::make_unique<nt_extra_handle>();
        handle->core = std::make_unique<ExtraDocumentCore>(*parsedKind);
        handle->setOutputStatic(R"({"ok":true})");
        return handle.release();
    } catch (...) {
        return nullptr;
    }
}

void nt_extra_dispose(nt_extra_handle_t* handle) {
    if (handle == nullptr || handle->disposed) {
        return;
    }
    handle->core.reset();
    handle->disposed = true;
    handle->setOutputStatic(kDisposedJson);
}

void nt_extra_destroy(nt_extra_handle_t* handle) {
    if (handle == nullptr) {
        return;
    }
    nt_extra_dispose(handle);
    std::unique_ptr<nt_extra_handle> owned(handle);
}

int32_t nt_extra_is_disposed(const nt_extra_handle_t* handle) {
    if (handle == nullptr || handle->disposed || !handle->core) {
        return 1;
    }
    return 0;
}

nt_doc_status_t nt_extra_init(
    nt_extra_handle_t* handle,
    const char* initial_json,
    size_t initial_json_len) {
    return trapBoundary(handle, true, [&](nt_extra_handle& h) -> nt_doc_status_t {
        if (initial_json == nullptr && initial_json_len > 0U) {
            writeErrorEnvelope(h, "invalid_argument", "initial_json is null with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string_view input = initial_json != nullptr
                                           ? std::string_view(initial_json, initial_json_len)
                                           : std::string_view{};
        PreparedEnvelope prepared;
        const ExtraOpOutcome outcome = h.core->initWithPrepare(
            input, &prepareOpEnvelopeCallback, &prepared);
        return finalizeOpOutcome(h, outcome, prepared);
    });
}

nt_doc_status_t nt_extra_apply_op(
    nt_extra_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index) {
    return runApplyOp(handle, op_json, op_json_len, id_seed, id_seed_len, batch_op_index, true);
}

nt_doc_status_t nt_extra_apply_batch(
    nt_extra_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len) {
    return runApplyBatch(handle, ops_json, ops_json_len, id_seed, id_seed_len, true);
}

nt_doc_status_t nt_extra_apply_delta(
    nt_extra_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len) {
    return runApplyDelta(handle, delta_json, delta_json_len, true);
}

nt_doc_status_t nt_extra_apply_op_compact(
    nt_extra_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index) {
    return runApplyOp(handle, op_json, op_json_len, id_seed, id_seed_len, batch_op_index, false);
}

nt_doc_status_t nt_extra_apply_batch_compact(
    nt_extra_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len) {
    return runApplyBatch(handle, ops_json, ops_json_len, id_seed, id_seed_len, false);
}

nt_doc_status_t nt_extra_apply_delta_compact(
    nt_extra_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len) {
    return runApplyDelta(handle, delta_json, delta_json_len, false);
}

nt_doc_status_t nt_extra_get_snapshot(
    nt_extra_handle_t* handle,
    int32_t indent) {
    return trapBoundary(handle, true, [&](nt_extra_handle& h) -> nt_doc_status_t {
        if (indent < 0 || indent > 16) {
            writeErrorEnvelope(h, "invalid_argument", "indent must be between 0 and 16");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        savejson::Ordered env = savejson::Ordered::object();
        env["ok"] = true;
        env["revision"] = h.core->revision();
        env["snapshot"] = h.core->getSnapshot(indent);
        h.setOutputOwned(savejson::stringify(env, 0));
        return NT_DOC_OK;
    });
}

nt_doc_status_t nt_extra_apply_json_patch(
    nt_extra_handle_t* handle,
    const char* doc_json,
    size_t doc_json_len,
    const char* patch_json,
    size_t patch_json_len) {
    return trapBoundary(handle, true, [&](nt_extra_handle& h) -> nt_doc_status_t {
        if ((doc_json == nullptr && doc_json_len > 0U) ||
            (patch_json == nullptr && patch_json_len > 0U)) {
            writeErrorEnvelope(h, "invalid_argument", "Null pointer with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        savejson::Ordered doc;
        std::string parseErr;
        if (!savejson::parseStrict(
                doc_json != nullptr ? std::string_view(doc_json, doc_json_len) : std::string_view{"{}"},
                doc,
                parseErr,
                savejson::kMaxJsonDepth)) {
            writeErrorEnvelope(h, "invalid_json", parseErr);
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string_view patchView =
            patch_json != nullptr ? std::string_view(patch_json, patch_json_len) : std::string_view{"[]"};
        const patch::JsonPatchOutcome res = patch::applyStoredJsonPatchPayload(doc, patchView);
        if (!res.ok) {
            writeErrorEnvelope(h, res.errorCode, res.errorMessage, res.failedIndex);
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        savejson::Ordered env = savejson::Ordered::object();
        env["ok"] = true;
        env["changed"] = res.changed;
        env["document"] = res.document;
        env["inversePatch"] = res.inversePatch;
        h.setOutputOwned(savejson::stringify(env, 0));
        return NT_DOC_OK;
    });
}

nt_doc_status_t nt_extra_compute_json_patch(
    nt_extra_handle_t* handle,
    const char* before_json,
    size_t before_json_len,
    const char* after_json,
    size_t after_json_len) {
    return trapBoundary(handle, true, [&](nt_extra_handle& h) -> nt_doc_status_t {
        if ((before_json == nullptr && before_json_len > 0U) ||
            (after_json == nullptr && after_json_len > 0U)) {
            writeErrorEnvelope(h, "invalid_argument", "Null pointer with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        savejson::Ordered before;
        savejson::Ordered after;
        std::string parseErr;
        if (!savejson::parseStrict(
                before_json != nullptr ? std::string_view(before_json, before_json_len) : std::string_view{"{}"},
                before,
                parseErr,
                savejson::kMaxJsonDepth) ||
            !savejson::parseStrict(
                after_json != nullptr ? std::string_view(after_json, after_json_len) : std::string_view{"{}"},
                after,
                parseErr,
                savejson::kMaxJsonDepth)) {
            writeErrorEnvelope(h, "invalid_json", parseErr);
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        savejson::Ordered env = savejson::Ordered::object();
        env["ok"] = true;
        env["patch"] = patch::computeJsonPatch(before, after);
        h.setOutputOwned(savejson::stringify(env, 0));
        return NT_DOC_OK;
    });
}

nt_doc_status_t nt_extra_apply_unified_diff(
    nt_extra_handle_t* handle,
    const char* before_text,
    size_t before_text_len,
    const char* diff_text,
    size_t diff_text_len) {
    return trapBoundary(handle, true, [&](nt_extra_handle& h) -> nt_doc_status_t {
        if ((before_text == nullptr && before_text_len > 0U) ||
            (diff_text == nullptr && diff_text_len > 0U)) {
            writeErrorEnvelope(h, "invalid_argument", "Null pointer with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string_view beforeView =
            before_text != nullptr ? std::string_view(before_text, before_text_len) : std::string_view{};
        const std::string_view diffView =
            diff_text != nullptr ? std::string_view(diff_text, diff_text_len) : std::string_view{};
        const patch::TextPatchOutcome res = patch::applyStoredTextPatchPayload(beforeView, diffView);
        if (!res.ok) {
            writeErrorEnvelope(h, res.errorCode, res.errorMessage);
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        savejson::Ordered env = savejson::Ordered::object();
        env["ok"] = true;
        env["changed"] = res.changed;
        env["text"] = res.text;
        env["unifiedDiff"] = res.unifiedDiff;
        env["inverseDiff"] = res.inverseDiff;
        h.setOutputOwned(savejson::stringify(env, 0));
        return NT_DOC_OK;
    });
}

nt_doc_status_t nt_extra_compute_unified_diff(
    nt_extra_handle_t* handle,
    const char* before_text,
    size_t before_text_len,
    const char* after_text,
    size_t after_text_len,
    int32_t context_lines) {
    return trapBoundary(handle, true, [&](nt_extra_handle& h) -> nt_doc_status_t {
        if ((before_text == nullptr && before_text_len > 0U) ||
            (after_text == nullptr && after_text_len > 0U)) {
            writeErrorEnvelope(h, "invalid_argument", "Null pointer with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string_view beforeView =
            before_text != nullptr ? std::string_view(before_text, before_text_len) : std::string_view{};
        const std::string_view afterView =
            after_text != nullptr ? std::string_view(after_text, after_text_len) : std::string_view{};
        const std::string diff = patch::computeUnifiedDiff(beforeView, afterView, context_lines);
        const std::string inv = patch::computeUnifiedDiff(afterView, beforeView, context_lines);
        savejson::Ordered env = savejson::Ordered::object();
        env["ok"] = true;
        env["unifiedDiff"] = diff;
        env["inverseDiff"] = inv;
        h.setOutputOwned(savejson::stringify(env, 0));
        return NT_DOC_OK;
    });
}

nt_doc_status_t nt_extra_invert_unified_diff(
    nt_extra_handle_t* handle,
    const char* diff_text,
    size_t diff_text_len) {
    return trapBoundary(handle, true, [&](nt_extra_handle& h) -> nt_doc_status_t {
        if (diff_text == nullptr && diff_text_len > 0U) {
            writeErrorEnvelope(h, "invalid_argument", "Null pointer with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string_view diffView =
            diff_text != nullptr ? std::string_view(diff_text, diff_text_len) : std::string_view{};
        const auto inv = patch::invertUnifiedDiff(diffView);
        if (!inv.has_value()) {
            writeErrorEnvelope(h, "invalid_diff", "Malformed unified diff");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        savejson::Ordered env = savejson::Ordered::object();
        env["ok"] = true;
        env["inverseDiff"] = *inv;
        h.setOutputOwned(savejson::stringify(env, 0));
        return NT_DOC_OK;
    });
}

const char* nt_extra_last_output_ptr(const nt_extra_handle_t* handle) {
    if (handle == nullptr) {
        return kNullHandleJson.data();
    }
    return handle->outputView.data();
}

size_t nt_extra_last_output_len(const nt_extra_handle_t* handle) {
    if (handle == nullptr) {
        return kNullHandleJson.size();
    }
    return handle->outputView.size();
}

} // extern "C"
