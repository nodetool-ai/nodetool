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
void nt_wf_dispose(nt_wf_handle_t* handle);

// Releases internal state if not yet disposed and destroys the handle allocation.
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
}
#endif

#endif // NODETOOL_DOCUMENT_CORES_WORKFLOW_C_ABI_H
