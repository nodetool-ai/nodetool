#include "c_abi.h"
#include "save_json.h"
#include "smoke_core.h"

#include <exception>
#include <memory>
#include <new>
#include <string>
#include <string_view>

namespace {

using nodetool::document_cores::SmokeDocumentCore;
using nodetool::document_cores::SmokeOpOutcome;
namespace savejson = nodetool::document_cores::savejson;

// Pre-serialized fallback envelopes requiring zero heap allocation on OOM or null/disposed handles.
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
struct nt_doc_handle {
    std::unique_ptr<SmokeDocumentCore> core;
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

void writeErrorEnvelope(nt_doc_handle& handle, std::string_view code, std::string_view message) noexcept {
    try {
        savejson::Ordered env = savejson::Ordered::object();
        env["ok"] = false;
        savejson::Ordered err = savejson::Ordered::object();
        err["code"] = savejson::sanitizeUtf8(code);
        err["message"] = savejson::sanitizeUtf8(message);
        env["error"] = std::move(err);
        handle.setOutputOwned(savejson::stringify(env, 0));
    } catch (const std::bad_alloc&) {
        handle.setOutputStatic(kOomJson);
    } catch (...) {
        handle.setOutputStatic(kUnknownErrorJson);
    }
}

template <typename Fn>
nt_doc_status_t trapBoundary(nt_doc_handle_t* handle, bool requireLiveCore, Fn&& fn) noexcept {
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

std::string serializeOutcomeEnvelope(const SmokeOpOutcome& outcome) {
    savejson::Ordered env = savejson::Ordered::object();
    env["ok"] = true;
    env["revision"] = outcome.revision;
    env["document"] = outcome.document;
    env["delta"] = outcome.delta;
    env["idMap"] = outcome.idMap;
    return savejson::stringify(env, 0);
}

nt_doc_status_t commitStagedOutcome(
    nt_doc_handle& handle,
    std::unique_ptr<SmokeDocumentCore> staged,
    const SmokeOpOutcome& outcome) {
    if (!outcome.ok) {
        writeErrorEnvelope(handle, outcome.errorCode, outcome.errorMessage);
        if (outcome.errorCode == "not_found") {
            return NT_DOC_ERR_NOT_FOUND;
        }
        return NT_DOC_ERR_INVALID_ARGUMENT;
    }
    // Prepare the complete serialized response before committing live state so
    // an allocation failure can never leave a committed edit reported as failed.
    std::string serialized = serializeOutcomeEnvelope(outcome);
    handle.core.swap(staged);
    handle.setOutputOwned(std::move(serialized));
    return NT_DOC_OK;
}

} // namespace

extern "C" {

nt_doc_handle_t* nt_doc_create(void) {
    try {
        auto handle = std::make_unique<nt_doc_handle>();
        handle->core = std::make_unique<SmokeDocumentCore>();
        handle->setOutputStatic(R"({"ok":true})");
        return handle.release();
    } catch (...) {
        return nullptr;
    }
}

void nt_doc_dispose(nt_doc_handle_t* handle) {
    if (handle == nullptr || handle->disposed) {
        return;
    }
    handle->core.reset();
    handle->disposed = true;
    handle->setOutputStatic(kDisposedJson);
}

void nt_doc_destroy(nt_doc_handle_t* handle) {
    if (handle == nullptr) {
        return;
    }
    nt_doc_dispose(handle);
    std::unique_ptr<nt_doc_handle> owned(handle);
}

int32_t nt_doc_is_disposed(const nt_doc_handle_t* handle) {
    if (handle == nullptr || handle->disposed || !handle->core) {
        return 1;
    }
    return 0;
}

nt_doc_status_t nt_doc_smoke_init(
    nt_doc_handle_t* handle,
    const char* initial_json,
    size_t initial_json_len) {
    return trapBoundary(handle, true, [&](nt_doc_handle& h) -> nt_doc_status_t {
        if (initial_json == nullptr && initial_json_len > 0U) {
            writeErrorEnvelope(h, "invalid_argument", "initial_json is null with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string_view input = initial_json != nullptr
                                           ? std::string_view(initial_json, initial_json_len)
                                           : std::string_view{};
        auto staged = std::make_unique<SmokeDocumentCore>();
        const SmokeOpOutcome outcome = staged->init(input);
        return commitStagedOutcome(h, std::move(staged), outcome);
    });
}

nt_doc_status_t nt_doc_smoke_apply_op(
    nt_doc_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index) {
    return trapBoundary(handle, true, [&](nt_doc_handle& h) -> nt_doc_status_t {
        if (op_json == nullptr && op_json_len > 0U) {
            writeErrorEnvelope(h, "invalid_argument", "op_json is null with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        if (id_seed == nullptr && id_seed_len > 0U) {
            writeErrorEnvelope(h, "invalid_argument", "id_seed is null with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string_view opView = op_json != nullptr
                                            ? std::string_view(op_json, op_json_len)
                                            : std::string_view{};
        const std::string_view seedView = id_seed != nullptr
                                              ? std::string_view(id_seed, id_seed_len)
                                              : std::string_view{};
        auto staged = std::make_unique<SmokeDocumentCore>(*h.core);
        const SmokeOpOutcome outcome = staged->applyOp(opView, seedView, batch_op_index);
        return commitStagedOutcome(h, std::move(staged), outcome);
    });
}

nt_doc_status_t nt_doc_smoke_get_snapshot(
    nt_doc_handle_t* handle,
    int32_t indent) {
    return trapBoundary(handle, true, [&](nt_doc_handle& h) -> nt_doc_status_t {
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

nt_doc_status_t nt_doc_smoke_mint_id(
    nt_doc_handle_t* handle,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index,
    uint64_t mint_ordinal) {
    return trapBoundary(handle, true, [&](nt_doc_handle& h) -> nt_doc_status_t {
        if (id_seed == nullptr || id_seed_len == 0U) {
            writeErrorEnvelope(h, "invalid_id_seed", "id_seed must be non-empty");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string id = SmokeDocumentCore::mintId(
            std::string_view(id_seed, id_seed_len),
            batch_op_index,
            mint_ordinal);
        savejson::Ordered env = savejson::Ordered::object();
        env["ok"] = true;
        env["id"] = id;
        h.setOutputOwned(savejson::stringify(env, 0));
        return NT_DOC_OK;
    });
}

nt_doc_status_t nt_doc_smoke_format_json(
    nt_doc_handle_t* handle,
    const char* json_text,
    size_t json_text_len,
    int32_t indent) {
    return trapBoundary(handle, true, [&](nt_doc_handle& h) -> nt_doc_status_t {
        if (json_text == nullptr || json_text_len == 0U) {
            writeErrorEnvelope(h, "invalid_argument", "json_text must be non-empty");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        if (indent < 0 || indent > 16) {
            writeErrorEnvelope(h, "invalid_argument", "indent must be between 0 and 16");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        savejson::Ordered parsed;
        std::string parseErr;
        if (!savejson::parseStrict(std::string_view(json_text, json_text_len), parsed, parseErr)) {
            writeErrorEnvelope(h, "invalid_json", parseErr);
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string formatted = savejson::stringify(parsed, indent);
        savejson::Ordered env = savejson::Ordered::object();
        env["ok"] = true;
        env["formatted"] = formatted;
        h.setOutputOwned(savejson::stringify(env, 0));
        return NT_DOC_OK;
    });
}

nt_doc_status_t nt_doc_smoke_js_number(
    nt_doc_handle_t* handle,
    double value) {
    return trapBoundary(handle, true, [&](nt_doc_handle& h) -> nt_doc_status_t {
        const std::string formatted = SmokeDocumentCore::formatJsNumber(value);
        savejson::Ordered env = savejson::Ordered::object();
        env["ok"] = true;
        env["formatted"] = formatted;
        h.setOutputOwned(savejson::stringify(env, 0));
        return NT_DOC_OK;
    });
}

const char* nt_doc_last_output_ptr(const nt_doc_handle_t* handle) {
    if (handle == nullptr) {
        return kNullHandleJson.data();
    }
    return handle->outputView.data();
}

size_t nt_doc_last_output_len(const nt_doc_handle_t* handle) {
    if (handle == nullptr) {
        return kNullHandleJson.size();
    }
    return handle->outputView.size();
}

} // extern "C"
