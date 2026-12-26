#ifndef NODETOOL_DOCUMENT_CORES_SCRIPT_C_ABI_H
#define NODETOOL_DOCUMENT_CORES_SCRIPT_C_ABI_H

#include "common/c_abi.h"

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Opaque handle to a single-threaded C++20 script document core instance.
// Ownership: created by nt_script_create(), released idempotently by
// nt_script_dispose(), and freed by nt_script_destroy(). Callers must serialize
// access to a handle externally.
typedef struct nt_script_handle nt_script_handle_t;

// Creates a new script core handle. Returns NULL on allocation failure (never throws).
nt_script_handle_t* nt_script_create(void);

// Idempotently releases internal script document state and marks the handle disposed.
void nt_script_dispose(nt_script_handle_t* handle);

// Releases internal state if not yet disposed and destroys the handle allocation.
void nt_script_destroy(nt_script_handle_t* handle);

// Returns 1 if handle is NULL or disposed, 0 otherwise.
int32_t nt_script_is_disposed(const nt_script_handle_t* handle);

nt_doc_status_t nt_script_init(
    nt_script_handle_t* handle,
    const char* initial_json,
    size_t initial_json_len);

nt_doc_status_t nt_script_apply_op(
    nt_script_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index);

nt_doc_status_t nt_script_apply_batch(
    nt_script_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len);

nt_doc_status_t nt_script_apply_delta(
    nt_script_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len);

nt_doc_status_t nt_script_get_snapshot(
    nt_script_handle_t* handle,
    int32_t indent);

const char* nt_script_last_output_ptr(const nt_script_handle_t* handle);
size_t nt_script_last_output_len(const nt_script_handle_t* handle);

#ifdef __cplusplus
}
#endif

#endif // NODETOOL_DOCUMENT_CORES_SCRIPT_C_ABI_H
