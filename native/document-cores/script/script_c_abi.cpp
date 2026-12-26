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
        err["code"] = std::string(code);
        err["message"] = std::string(message);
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
        writeErrorEnvelope(*handle, "invalid_json", ex.what());
        return NT_DOC_ERR_INVALID_ARGUMENT;
    } catch (const std::exception& ex) {
        writeErrorEnvelope(*handle, "internal_error", ex.what());
        return NT_DOC_ERR_INTERNAL;
    } catch (...) {
        handle->setOutputStatic(kUnknownErrorJson);
        return NT_DOC_ERR_UNKNOWN;
    }
}

nt_doc_status_t writeScriptOutcome(nt_script_handle& handle, const ScriptOpOutcome& outcome) {
    if (!outcome.ok) {
        writeErrorEnvelope(handle, outcome.errorCode, outcome.errorMessage, outcome.failedIndex);
        if (outcome.errorCode == "not_found") {
            return NT_DOC_ERR_NOT_FOUND;
        }
        return NT_DOC_ERR_INVALID_ARGUMENT;
    }
    savejson::Ordered env = savejson::Ordered::object();
    env["ok"] = true;
    env["changed"] = outcome.changed;
    env["revision"] = outcome.revision;
    env["document"] = outcome.document;
    env["delta"] = outcome.delta;
    env["inverseDelta"] = outcome.inverseDelta;
    env["idMap"] = outcome.idMap;
    handle.setOutputOwned(savejson::stringify(env, 0));
    return NT_DOC_OK;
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
        return writeScriptOutcome(h, h.core->init(input));
    });
}

nt_doc_status_t nt_script_apply_op(
    nt_script_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index) {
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
        return writeScriptOutcome(h, h.core->applyOp(opView, seedView, batch_op_index));
    });
}

nt_doc_status_t nt_script_apply_batch(
    nt_script_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len) {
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
        return writeScriptOutcome(h, h.core->applyBatch(opsView, seedView));
    });
}

nt_doc_status_t nt_script_apply_delta(
    nt_script_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len) {
    return trapBoundary(handle, true, [&](nt_script_handle& h) -> nt_doc_status_t {
        if (delta_json == nullptr && delta_json_len > 0U) {
            writeErrorEnvelope(h, "invalid_argument", "delta_json is null with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string_view deltaView = delta_json != nullptr
                                               ? std::string_view(delta_json, delta_json_len)
                                               : std::string_view{};
        const ScriptApplyDeltaOutcome outcome = h.core->applyDelta(deltaView);
        if (!outcome.ok) {
            writeErrorEnvelope(h, outcome.errorCode, outcome.errorMessage);
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        savejson::Ordered env = savejson::Ordered::object();
        env["ok"] = true;
        env["changed"] = outcome.changed;
        env["revision"] = outcome.revision;
        env["document"] = outcome.document;
        env["inverseDelta"] = outcome.inverseDelta;
        h.setOutputOwned(savejson::stringify(env, 0));
        return NT_DOC_OK;
    });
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
        h.setOutputOwned(savejson::stringify(env, 0));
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
