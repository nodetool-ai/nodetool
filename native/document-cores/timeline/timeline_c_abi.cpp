#include "timeline_c_abi.h"

#include "common/save_json.h"
#include "timeline_core.h"

#include <exception>
#include <memory>
#include <new>
#include <optional>
#include <string>
#include <string_view>

namespace {

using nodetool::document_cores::timeline::MutationDomain;
using nodetool::document_cores::timeline::TimelineApplyDeltaOutcome;
using nodetool::document_cores::timeline::TimelineDocumentCore;
using nodetool::document_cores::timeline::TimelineOpOutcome;
using nodetool::document_cores::timeline::areDomainsIndependent;
using nodetool::document_cores::timeline::classifyOpSpecDomain;
using nodetool::document_cores::timeline::domainToString;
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
struct nt_tl_handle {
    std::unique_ptr<TimelineDocumentCore> core;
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
    nt_tl_handle& handle,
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
nt_doc_status_t trapBoundary(nt_tl_handle_t* handle, bool requireLiveCore, Fn&& fn) noexcept {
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

nt_doc_status_t statusForErrorCode(std::string_view errorCode) noexcept {
    if (errorCode == "not_found") {
        return NT_DOC_ERR_NOT_FOUND;
    }
    return NT_DOC_ERR_INVALID_ARGUMENT;
}

nt_doc_status_t writePreparedOutcome(
    nt_tl_handle& handle,
    bool ok,
    std::string_view errorCode,
    std::string_view errorMessage,
    std::optional<std::size_t> failedIndex,
    std::string serializedEnvelope) noexcept {
    if (!ok) {
        writeErrorEnvelope(handle, errorCode, errorMessage, failedIndex);
        return statusForErrorCode(errorCode);
    }
    handle.setOutputOwned(std::move(serializedEnvelope));
    return NT_DOC_OK;
}

nt_doc_status_t applyOpImpl(
    nt_tl_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index,
    bool includeDocument) {
    return trapBoundary(handle, true, [&](nt_tl_handle& h) -> nt_doc_status_t {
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
        std::string serialized;
        const TimelineOpOutcome outcome =
            h.core->applyOp(opView, seedView, batch_op_index, includeDocument, &serialized);
        return writePreparedOutcome(
            h, outcome.ok, outcome.errorCode, outcome.errorMessage, outcome.failedIndex, std::move(serialized));
    });
}

nt_doc_status_t applyBatchImpl(
    nt_tl_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len,
    bool includeDocument) {
    return trapBoundary(handle, true, [&](nt_tl_handle& h) -> nt_doc_status_t {
        if (ops_json == nullptr && ops_json_len > 0U) {
            writeErrorEnvelope(h, "invalid_argument", "ops_json is null with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        if (id_seed == nullptr && id_seed_len > 0U) {
            writeErrorEnvelope(h, "invalid_argument", "id_seed is null with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string_view opsView = ops_json != nullptr
                                             ? std::string_view(ops_json, ops_json_len)
                                             : std::string_view{};
        const std::string_view seedView = id_seed != nullptr
                                              ? std::string_view(id_seed, id_seed_len)
                                              : std::string_view{};
        std::string serialized;
        const TimelineOpOutcome outcome =
            h.core->applyBatch(opsView, seedView, includeDocument, &serialized);
        return writePreparedOutcome(
            h, outcome.ok, outcome.errorCode, outcome.errorMessage, outcome.failedIndex, std::move(serialized));
    });
}

nt_doc_status_t applyDeltaImpl(
    nt_tl_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len,
    bool includeDocument) {
    return trapBoundary(handle, true, [&](nt_tl_handle& h) -> nt_doc_status_t {
        if (delta_json == nullptr && delta_json_len > 0U) {
            writeErrorEnvelope(h, "invalid_argument", "delta_json is null with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string_view deltaView = delta_json != nullptr
                                               ? std::string_view(delta_json, delta_json_len)
                                               : std::string_view{};
        std::string serialized;
        const TimelineApplyDeltaOutcome outcome =
            h.core->applyDelta(deltaView, includeDocument, &serialized);
        return writePreparedOutcome(
            h, outcome.ok, outcome.errorCode, outcome.errorMessage, std::nullopt, std::move(serialized));
    });
}

} // namespace

extern "C" {

nt_tl_handle_t* nt_tl_create(void) {
    try {
        auto handle = std::make_unique<nt_tl_handle>();
        handle->core = std::make_unique<TimelineDocumentCore>();
        handle->setOutputStatic(R"({"ok":true})");
        return handle.release();
    } catch (...) {
        return nullptr;
    }
}

void nt_tl_dispose(nt_tl_handle_t* handle) {
    if (handle == nullptr || handle->disposed) {
        return;
    }
    handle->core.reset();
    handle->disposed = true;
    handle->setOutputStatic(kDisposedJson);
}

void nt_tl_destroy(nt_tl_handle_t* handle) {
    if (handle == nullptr) {
        return;
    }
    nt_tl_dispose(handle);
    std::unique_ptr<nt_tl_handle> owned(handle);
}

int32_t nt_tl_is_disposed(const nt_tl_handle_t* handle) {
    if (handle == nullptr || handle->disposed || !handle->core) {
        return 1;
    }
    return 0;
}

nt_doc_status_t nt_tl_init(
    nt_tl_handle_t* handle,
    const char* initial_json,
    size_t initial_json_len) {
    return trapBoundary(handle, true, [&](nt_tl_handle& h) -> nt_doc_status_t {
        if (initial_json == nullptr && initial_json_len > 0U) {
            writeErrorEnvelope(h, "invalid_argument", "initial_json is null with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string_view input = initial_json != nullptr
                                           ? std::string_view(initial_json, initial_json_len)
                                           : std::string_view{};
        std::string serialized;
        const TimelineOpOutcome outcome = h.core->init(input, true, &serialized);
        return writePreparedOutcome(
            h, outcome.ok, outcome.errorCode, outcome.errorMessage, outcome.failedIndex, std::move(serialized));
    });
}

nt_doc_status_t nt_tl_apply_op(
    nt_tl_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index) {
    return applyOpImpl(handle, op_json, op_json_len, id_seed, id_seed_len, batch_op_index, true);
}

nt_doc_status_t nt_tl_apply_batch(
    nt_tl_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len) {
    return applyBatchImpl(handle, ops_json, ops_json_len, id_seed, id_seed_len, true);
}

nt_doc_status_t nt_tl_apply_delta(
    nt_tl_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len) {
    return applyDeltaImpl(handle, delta_json, delta_json_len, true);
}

nt_doc_status_t nt_tl_apply_op_compact(
    nt_tl_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index) {
    return applyOpImpl(handle, op_json, op_json_len, id_seed, id_seed_len, batch_op_index, false);
}

nt_doc_status_t nt_tl_apply_batch_compact(
    nt_tl_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len) {
    return applyBatchImpl(handle, ops_json, ops_json_len, id_seed, id_seed_len, false);
}

nt_doc_status_t nt_tl_apply_delta_compact(
    nt_tl_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len) {
    return applyDeltaImpl(handle, delta_json, delta_json_len, false);
}

nt_doc_status_t nt_tl_get_snapshot(
    nt_tl_handle_t* handle,
    int32_t indent) {
    return trapBoundary(handle, true, [&](nt_tl_handle& h) -> nt_doc_status_t {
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

nt_doc_status_t nt_tl_are_ops_independent(
    nt_tl_handle_t* handle,
    const char* op_a,
    size_t op_a_len,
    const char* op_b,
    size_t op_b_len) {
    return trapBoundary(handle, true, [&](nt_tl_handle& h) -> nt_doc_status_t {
        if ((op_a == nullptr && op_a_len > 0U) || (op_b == nullptr && op_b_len > 0U)) {
            writeErrorEnvelope(h, "invalid_argument", "op argument is null with non-zero length");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const std::string_view viewA = op_a != nullptr ? std::string_view(op_a, op_a_len) : std::string_view{};
        const std::string_view viewB = op_b != nullptr ? std::string_view(op_b, op_b_len) : std::string_view{};
        const std::optional<MutationDomain> domA = classifyOpSpecDomain(viewA);
        const std::optional<MutationDomain> domB = classifyOpSpecDomain(viewB);
        if (!domA.has_value() || !domB.has_value()) {
            writeErrorEnvelope(h, "invalid_argument", "Expected a valid timeline op name, op JSON object, or op array");
            return NT_DOC_ERR_INVALID_ARGUMENT;
        }
        const bool independent = areDomainsIndependent(*domA, *domB);
        savejson::Ordered env = savejson::Ordered::object();
        env["ok"] = true;
        env["independent"] = independent;
        env["domainA"] = std::string(domainToString(*domA));
        env["domainB"] = std::string(domainToString(*domB));
        h.setOutputOwned(savejson::stringifyExact(env, 0));
        return NT_DOC_OK;
    });
}

const char* nt_tl_last_output_ptr(const nt_tl_handle_t* handle) {
    if (handle == nullptr) {
        return kNullHandleJson.data();
    }
    return handle->outputView.data();
}

size_t nt_tl_last_output_len(const nt_tl_handle_t* handle) {
    if (handle == nullptr) {
        return kNullHandleJson.size();
    }
    return handle->outputView.size();
}

} // extern "C"
