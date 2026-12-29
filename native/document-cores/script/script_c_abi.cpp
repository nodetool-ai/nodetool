#include "script_c_abi.h"

#include "common/save_json.h"
#include "script_core.h"

#include <exception>
#include <memory>
#include <new>
#include <optional>
#include <string>
#include <string_view>

namespace {

using nodetool::document_cores::script::ScriptApplyDeltaOutcome;
using nodetool::document_cores::script::ScriptDocumentCore;
using nodetool::document_cores::script::ScriptOpOutcome;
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
struct nt_script_handle {
    std::unique_ptr<ScriptDocumentCore> core;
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
    nt_script_handle& handle,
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
        handle.setOutputOwned(savejson::stringifyExact(env, 0));
    } catch (const std::bad_alloc&) {
        handle.setOutputStatic(kOomJson);
    } catch (...) {
        handle.setOutputStatic(kUnknownErrorJson);
    }
}

template <typename Fn>
nt_doc_status_t trapBoundary(nt_script_handle_t* handle, bool requireLiveCore, Fn&& fn) noexcept {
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
    bool includeDocument = true;
    std::string json;
    nt_doc_status_t status = NT_DOC_OK;
};

std::string buildErrorEnvelopeJson(
    std::string_view code,
    std::string_view message,
    std::optional<std::size_t> failedIndex = std::nullopt) {
    savejson::Ordered env = savejson::Ordered::object();
    env["ok"] = false;
    savejson::Ordered err = savejson::Ordered::object();
    err["code"] = savejson::sanitizeUtf8(code);
    err["message"] = savejson::sanitizeUtf8(message);
    if (failedIndex.has_value()) {
        err["failedIndex"] = static_cast<std::uint64_t>(*failedIndex);
    }
    env["error"] = std::move(err);
    return savejson::stringifyExact(env, 0);
}

void prepareScriptOpEnvelope(const ScriptOpOutcome& outcome, void* ctx) {
    auto* prepared = static_cast<PreparedEnvelope*>(ctx);
    if (!outcome.ok) {
        prepared->json = buildErrorEnvelopeJson(outcome.errorCode, outcome.errorMessage, outcome.failedIndex);
        prepared->status = (outcome.errorCode == "not_found")
                               ? NT_DOC_ERR_NOT_FOUND
                               : NT_DOC_ERR_INVALID_ARGUMENT;
        return;
    }
    savejson::Ordered env = savejson::Ordered::object();
    env["ok"] = true;
    env["changed"] = outcome.changed;
    env["revision"] = outcome.revision;
    if (prepared->includeDocument) {
        env["document"] = outcome.document;
    }
    env["delta"] = outcome.delta;
    env["inverseDelta"] = outcome.inverseDelta;
    env["idMap"] = outcome.idMap;
    prepared->json = savejson::stringifyExact(env, 0);
    prepared->status = NT_DOC_OK;
}

void prepareScriptDeltaEnvelope(const ScriptApplyDeltaOutcome& outcome, void* ctx) {
    auto* prepared = static_cast<PreparedEnvelope*>(ctx);
    if (!outcome.ok) {
        prepared->json = buildErrorEnvelopeJson(outcome.errorCode, outcome.errorMessage);
        prepared->status = NT_DOC_ERR_INVALID_ARGUMENT;
        return;
    }
    savejson::Ordered env = savejson::Ordered::object();
    env["ok"] = true;
    env["changed"] = outcome.changed;
    env["revision"] = outcome.revision;
    if (prepared->includeDocument) {
        env["document"] = outcome.document;
    }
    env["inverseDelta"] = outcome.inverseDelta;
    prepared->json = savejson::stringifyExact(env, 0);
    prepared->status = NT_DOC_OK;
}

nt_doc_status_t applyOpImpl(
    nt_script_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index,
    bool includeDocument) {
    return trapBoundary(handle, true, [&](nt_script_handle& h) -> nt_doc_status_t {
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
        prepared.includeDocument = includeDocument;
        h.core->applyOpPrepared(opView, seedView, batch_op_index, includeDocument, &prepareScriptOpEnvelope, &prepared);
        h.setOutputOwned(std::move(prepared.json));
        return prepared.status;
    });
}

nt_doc_status_t applyBatchImpl(
    nt_script_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len,
    bool includeDocument) {
    return trapBoundary(handle, true, [&](nt_script_handle& h) -> nt_doc_status_t {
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
        prepared.includeDocument = includeDocument;
        h.core->applyBatchPrepared(opsView, seedView, includeDocument, &prepareScriptOpEnvelope, &prepared);
        h.setOutputOwned(std::move(prepared.json));
        return prepared.status;
    });
}

nt_doc_status_t applyDeltaImpl(
    nt_script_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len,
    bool includeDocument) {
    return trapBoundary(handle, true, [&](nt_script_handle& h) -> nt_doc_status_t {
        if (delta_json == nullptr && delta_json_len > 0U) {
            writeErrorEnvelope(h, "invalid_argument", "delta_json is null with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string_view deltaView = delta_json != nullptr
                                               ? std::string_view(delta_json, delta_json_len)
                                               : std::string_view{};
        PreparedEnvelope prepared;
        prepared.includeDocument = includeDocument;
        h.core->applyDeltaPrepared(deltaView, includeDocument, &prepareScriptDeltaEnvelope, &prepared);
        h.setOutputOwned(std::move(prepared.json));
        return prepared.status;
    });
}

} // namespace

extern "C" {

nt_script_handle_t* nt_script_create(void) {
    try {
        auto handle = std::make_unique<nt_script_handle>();
        handle->core = std::make_unique<ScriptDocumentCore>();
        handle->setOutputStatic(R"({"ok":true})");
        return handle.release();
    } catch (...) {
        return nullptr;
    }
}

void nt_script_dispose(nt_script_handle_t* handle) {
    if (handle == nullptr || handle->disposed) {
        return;
    }
    handle->core.reset();
    handle->disposed = true;
    handle->setOutputStatic(kDisposedJson);
}

void nt_script_destroy(nt_script_handle_t* handle) {
    if (handle == nullptr) {
        return;
    }
    nt_script_dispose(handle);
    std::unique_ptr<nt_script_handle> owned(handle);
}

int32_t nt_script_is_disposed(const nt_script_handle_t* handle) {
    if (handle == nullptr || handle->disposed || !handle->core) {
        return 1;
    }
    return 0;
}

nt_doc_status_t nt_script_init(
    nt_script_handle_t* handle,
    const char* initial_json,
    size_t initial_json_len) {
    return trapBoundary(handle, true, [&](nt_script_handle& h) -> nt_doc_status_t {
        if (initial_json == nullptr && initial_json_len > 0U) {
            writeErrorEnvelope(h, "invalid_argument", "initial_json is null with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string_view input = initial_json != nullptr
                                           ? std::string_view(initial_json, initial_json_len)
                                           : std::string_view{};
        PreparedEnvelope prepared;
        prepared.includeDocument = true;
        h.core->initPrepared(input, true, &prepareScriptOpEnvelope, &prepared);
        h.setOutputOwned(std::move(prepared.json));
        return prepared.status;
    });
}

nt_doc_status_t nt_script_apply_op(
    nt_script_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index) {
    return applyOpImpl(handle, op_json, op_json_len, id_seed, id_seed_len, batch_op_index, true);
}

nt_doc_status_t nt_script_apply_batch(
    nt_script_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len) {
    return applyBatchImpl(handle, ops_json, ops_json_len, id_seed, id_seed_len, true);
}

nt_doc_status_t nt_script_apply_delta(
    nt_script_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len) {
    return applyDeltaImpl(handle, delta_json, delta_json_len, true);
}

nt_doc_status_t nt_script_apply_op_compact(
    nt_script_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index) {
    return applyOpImpl(handle, op_json, op_json_len, id_seed, id_seed_len, batch_op_index, false);
}

nt_doc_status_t nt_script_apply_batch_compact(
    nt_script_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len) {
    return applyBatchImpl(handle, ops_json, ops_json_len, id_seed, id_seed_len, false);
}

nt_doc_status_t nt_script_apply_delta_compact(
    nt_script_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len) {
    return applyDeltaImpl(handle, delta_json, delta_json_len, false);
}

nt_doc_status_t nt_script_get_snapshot(
    nt_script_handle_t* handle,
    int32_t indent) {
    return trapBoundary(handle, true, [&](nt_script_handle& h) -> nt_doc_status_t {
        if (indent < 0 || indent > 16) {
            writeErrorEnvelope(h, "invalid_argument", "indent must be between 0 and 16");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        savejson::Ordered env = savejson::Ordered::object();
        env["ok"] = true;
        env["revision"] = h.core->revision();
        env["snapshot"] = h.core->getSnapshot(indent);
        h.setOutputOwned(savejson::stringifyExact(env, 0));
        return NT_DOC_OK;
    });
}

const char* nt_script_last_output_ptr(const nt_script_handle_t* handle) {
    if (handle == nullptr) {
        return kNullHandleJson.data();
    }
    return handle->outputView.data();
}

size_t nt_script_last_output_len(const nt_script_handle_t* handle) {
    if (handle == nullptr) {
        return kNullHandleJson.size();
    }
    return handle->outputView.size();
}

} // extern "C"
