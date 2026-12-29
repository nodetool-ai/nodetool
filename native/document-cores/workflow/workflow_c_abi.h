#ifndef NODETOOL_DOCUMENT_CORES_WORKFLOW_C_ABI_H
#define NODETOOL_DOCUMENT_CORES_WORKFLOW_C_ABI_H

#include "common/c_abi.h"

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Opaque handle to a single-threaded C++20 workflow document core instance.
// Ownership: created by nt_wf_create(), released idempotently by
// nt_wf_dispose(), and freed by nt_wf_destroy(). Callers must serialize
// access to a handle externally.
typedef struct nt_wf_handle nt_wf_handle_t;

// Creates a new workflow core handle. Returns NULL on allocation failure (never throws).
nt_wf_handle_t* nt_wf_create(void);

// Idempotently releases internal workflow document state and marks the handle disposed.
// The outer handle allocation remains valid until nt_wf_destroy() is called so callers
// may still inspect nt_wf_is_disposed() and nt_wf_last_output_*(). Callers must still
// call nt_wf_destroy() to avoid leaking the handle allocation.
void nt_wf_dispose(nt_wf_handle_t* handle);

// Idempotently disposes internal state (if not yet disposed) and frees the handle allocation.
// Safe to call with NULL.
void nt_wf_destroy(nt_wf_handle_t* handle);

// Returns 1 if handle is NULL or disposed, 0 otherwise.
int32_t nt_wf_is_disposed(const nt_wf_handle_t* handle);

nt_doc_status_t nt_wf_init(
    nt_wf_handle_t* handle,
    const char* initial_json,
    size_t initial_json_len);

nt_doc_status_t nt_wf_apply_op(
    nt_wf_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index,
    const char* contracts_json,
    size_t contracts_json_len);

nt_doc_status_t nt_wf_apply_batch(
    nt_wf_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len,
    const char* contracts_json,
    size_t contracts_json_len);

nt_doc_status_t nt_wf_apply_delta(
    nt_wf_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len);

// Compact stateful mutation entrypoints: identical parameters and status codes to
// nt_wf_apply_{op,batch,delta}, but omit `document` from the serialized JSON response
// and skip copying the live document (ASTRA-DOC-CPP-123).
nt_doc_status_t nt_wf_apply_op_compact(
    nt_wf_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index,
    const char* contracts_json,
    size_t contracts_json_len);

nt_doc_status_t nt_wf_apply_batch_compact(
    nt_wf_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len,
    const char* contracts_json,
    size_t contracts_json_len);

nt_doc_status_t nt_wf_apply_delta_compact(
    nt_wf_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len);

nt_doc_status_t nt_wf_get_snapshot(
    nt_wf_handle_t* handle,
    int32_t indent);

nt_doc_status_t nt_wf_analyze_code(
    nt_wf_handle_t* handle,
    const char* code_text,
    size_t code_text_len);

const char* nt_wf_last_output_ptr(const nt_wf_handle_t* handle);
size_t nt_wf_last_output_len(const nt_wf_handle_t* handle);

#ifdef __cplusplus
} // extern "C"

#include <memory>

namespace nodetool::document_cores::workflow {

struct NtWorkflowHandleDeleter {
    void operator()(nt_wf_handle_t* handle) const noexcept {
        nt_wf_destroy(handle);
    }
};

using UniqueNtWorkflowHandle = std::unique_ptr<nt_wf_handle_t, NtWorkflowHandleDeleter>;

// Typed RAII factory for C++ callers (ASTRA-DOC-CPP-168). Returns null on allocation failure.
inline UniqueNtWorkflowHandle makeNtWorkflowHandle() noexcept {
    return UniqueNtWorkflowHandle(nt_wf_create());
}

} // namespace nodetool::document_cores::workflow
#endif

#endif // NODETOOL_DOCUMENT_CORES_WORKFLOW_C_ABI_H
