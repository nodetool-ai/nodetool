#ifndef NODETOOL_DOCUMENT_CORES_TIMELINE_C_ABI_H
#define NODETOOL_DOCUMENT_CORES_TIMELINE_C_ABI_H

#include "common/c_abi.h"

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Opaque handle to a single-threaded C++20 timeline document core instance.
// Ownership: created by nt_tl_create(), released idempotently by
// nt_tl_dispose(), and freed by nt_tl_destroy(). Callers must serialize
// access to a handle externally.
typedef struct nt_tl_handle nt_tl_handle_t;

// Creates a new timeline core handle. Returns NULL on allocation failure (never throws).
nt_tl_handle_t* nt_tl_create(void);

// Idempotently releases internal timeline document state and marks the handle disposed.
void nt_tl_dispose(nt_tl_handle_t* handle);

// Releases internal state if not yet disposed and destroys the handle allocation.
void nt_tl_destroy(nt_tl_handle_t* handle);

// Returns 1 if handle is NULL or disposed, 0 otherwise.
int32_t nt_tl_is_disposed(const nt_tl_handle_t* handle);

nt_doc_status_t nt_tl_init(
    nt_tl_handle_t* handle,
    const char* initial_json,
    size_t initial_json_len);

nt_doc_status_t nt_tl_apply_op(
    nt_tl_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index);

nt_doc_status_t nt_tl_apply_batch(
    nt_tl_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len);

nt_doc_status_t nt_tl_apply_delta(
    nt_tl_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len);

nt_doc_status_t nt_tl_get_snapshot(
    nt_tl_handle_t* handle,
    int32_t indent);

// Classifies op_a and op_b (each a bare op name, a JSON op object {"op": "..."},
// or a JSON array of ops/names) and checks disjoint-domain rebase independence.
// Writes {"ok":true,"independent":bool,"domainA":"...","domainB":"..."} to output.
nt_doc_status_t nt_tl_are_ops_independent(
    nt_tl_handle_t* handle,
    const char* op_a,
    size_t op_a_len,
    const char* op_b,
    size_t op_b_len);

const char* nt_tl_last_output_ptr(const nt_tl_handle_t* handle);
size_t nt_tl_last_output_len(const nt_tl_handle_t* handle);

#ifdef __cplusplus
}
#endif

#endif // NODETOOL_DOCUMENT_CORES_TIMELINE_C_ABI_H
