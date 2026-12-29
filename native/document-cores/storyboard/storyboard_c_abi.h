#ifndef NODETOOL_DOCUMENT_CORES_STORYBOARD_C_ABI_H
#define NODETOOL_DOCUMENT_CORES_STORYBOARD_C_ABI_H

#include "common/c_abi.h"

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Opaque handle to a single-threaded C++20 storyboard document core instance.
// Ownership: created by nt_sb_create(), released idempotently by
// nt_sb_dispose(), and freed by nt_sb_destroy(). Callers must serialize
// access to a handle externally.
typedef struct nt_sb_handle nt_sb_handle_t;

// Creates a new storyboard core handle. Returns NULL on allocation failure (never throws).
// C++ callers should prefer makeNtStoryboardHandle() so destruction is automatic.
nt_sb_handle_t* nt_sb_create(void);

// Idempotently releases internal storyboard document state and marks the handle disposed.
// This does NOT free the handle allocation: subsequent calls safely return
// NT_DOC_ERR_DISPOSED until nt_sb_destroy() is called.
void nt_sb_dispose(nt_sb_handle_t* handle);

// Releases internal state if not yet disposed and frees the handle allocation.
// After nt_sb_destroy(), the pointer must not be used.
void nt_sb_destroy(nt_sb_handle_t* handle);

// Returns 1 if handle is NULL or disposed, 0 otherwise.
int32_t nt_sb_is_disposed(const nt_sb_handle_t* handle);

nt_doc_status_t nt_sb_init(
    nt_sb_handle_t* handle,
    const char* initial_json,
    size_t initial_json_len);

nt_doc_status_t nt_sb_apply_op(
    nt_sb_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index);

nt_doc_status_t nt_sb_apply_batch(
    nt_sb_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len);

nt_doc_status_t nt_sb_apply_delta(
    nt_sb_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len);

// Compact stateful mutation entry points: identical behavior and parameters to
// nt_sb_apply_{op,batch,delta}, except the response envelope omits "document"
// and skips copying the full document state.
nt_doc_status_t nt_sb_apply_op_compact(
    nt_sb_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index);

nt_doc_status_t nt_sb_apply_batch_compact(
    nt_sb_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len);

nt_doc_status_t nt_sb_apply_delta_compact(
    nt_sb_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len);

nt_doc_status_t nt_sb_get_snapshot(
    nt_sb_handle_t* handle,
    int32_t indent);

const char* nt_sb_last_output_ptr(const nt_sb_handle_t* handle);
size_t nt_sb_last_output_len(const nt_sb_handle_t* handle);

#ifdef __cplusplus
}

#include <memory>

namespace nodetool::document_cores::storyboard {

struct NtStoryboardHandleDeleter {
    void operator()(nt_sb_handle_t* handle) const noexcept {
        nt_sb_destroy(handle);
    }
};

using UniqueNtStoryboardHandle = std::unique_ptr<nt_sb_handle_t, NtStoryboardHandleDeleter>;

inline UniqueNtStoryboardHandle makeNtStoryboardHandle() noexcept {
    return UniqueNtStoryboardHandle(nt_sb_create());
}

} // namespace nodetool::document_cores::storyboard
#endif

#endif // NODETOOL_DOCUMENT_CORES_STORYBOARD_C_ABI_H
