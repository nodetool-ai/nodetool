#ifndef NODETOOL_DOCUMENT_CORES_TIMELINE_C_ABI_H
#define NODETOOL_DOCUMENT_CORES_TIMELINE_C_ABI_H

#include "common/c_abi.h"

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Opaque handle to a single-threaded C++20 timeline document core instance.
// Ownership (C boundary): created by nt_tl_create(). nt_tl_dispose() releases
// internal document state idempotently while keeping the handle allocation valid
// so subsequent calls fail with NT_DOC_ERR_DISPOSED. nt_tl_destroy() disposes
// (if not already disposed) and frees the handle allocation itself.
// Callers must serialize access to a handle externally.
typedef struct nt_tl_handle nt_tl_handle_t;

// Creates a new timeline core handle. Returns NULL on allocation failure (never throws).
nt_tl_handle_t* nt_tl_create(void);

// Idempotently releases internal timeline document state and marks the handle disposed,
// leaving the handle allocation intact until nt_tl_destroy() is called.
void nt_tl_dispose(nt_tl_handle_t* handle);

// Releases internal state if not yet disposed and frees the handle allocation.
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

// Compact stateful mutation variants: omit `document` from the JSON outcome
// envelope and avoid copying the full document state.
nt_doc_status_t nt_tl_apply_op_compact(
    nt_tl_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index);

nt_doc_status_t nt_tl_apply_batch_compact(
    nt_tl_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len);

nt_doc_status_t nt_tl_apply_delta_compact(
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
} // extern "C"

#include <memory>

namespace nodetool::document_cores::timeline {

struct NtTimelineHandleDeleter {
    void operator()(nt_tl_handle_t* handle) const noexcept {
        nt_tl_destroy(handle);
    }
};

using UniqueNtTimelineHandle = std::unique_ptr<nt_tl_handle_t, NtTimelineHandleDeleter>;

inline UniqueNtTimelineHandle makeNtTimelineHandle() noexcept {
    return UniqueNtTimelineHandle(nt_tl_create());
}

} // namespace nodetool::document_cores::timeline
#endif

#endif // NODETOOL_DOCUMENT_CORES_TIMELINE_C_ABI_H
