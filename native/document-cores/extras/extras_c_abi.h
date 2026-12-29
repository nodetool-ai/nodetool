#ifndef NODETOOL_DOCUMENT_CORES_EXTRAS_C_ABI_H
#define NODETOOL_DOCUMENT_CORES_EXTRAS_C_ABI_H

#include "common/c_abi.h"

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Opaque handle to a single-threaded C++20 extra document core instance
// (image_document/sketch, application, jsscript, game, model3d, text-document).
// Ownership:
//   - nt_extra_create() allocates a new owning handle; C callers must pass it
//     to nt_extra_destroy() to release both the core and the handle allocation.
//   - nt_extra_dispose() only releases the inner core state and marks the
//     handle disposed (idempotent); it does NOT free the handle allocation.
//   - C++ callers should prefer makeNtExtraHandle() / UniqueNtExtraHandle below.
// Callers must serialize access to a handle externally.
typedef struct nt_extra_handle nt_extra_handle_t;

// Creates a new extra core handle for `kind` ("image_document", "sketch",
// "application", "jsscript", "game", "model3d", or "text-document").
// Returns NULL on invalid kind or allocation failure (never throws).
nt_extra_handle_t* nt_extra_create(const char* kind, size_t kind_len);

// Idempotently releases internal document state and marks the handle disposed.
// Does NOT free the handle allocation itself; call nt_extra_destroy() to free it.
void nt_extra_dispose(nt_extra_handle_t* handle);

// Releases internal state if not yet disposed and frees the handle allocation.
void nt_extra_destroy(nt_extra_handle_t* handle);

// Returns 1 if handle is NULL or disposed, 0 otherwise.
int32_t nt_extra_is_disposed(const nt_extra_handle_t* handle);

nt_doc_status_t nt_extra_init(
    nt_extra_handle_t* handle,
    const char* initial_json,
    size_t initial_json_len);

nt_doc_status_t nt_extra_apply_op(
    nt_extra_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index);

nt_doc_status_t nt_extra_apply_batch(
    nt_extra_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len);

nt_doc_status_t nt_extra_apply_delta(
    nt_extra_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len);

// Compact stateful mutation entry points: omit `document` from the returned JSON
// envelope and skip copying the full document state.
nt_doc_status_t nt_extra_apply_op_compact(
    nt_extra_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index);

nt_doc_status_t nt_extra_apply_batch_compact(
    nt_extra_handle_t* handle,
    const char* ops_json,
    size_t ops_json_len,
    const char* id_seed,
    size_t id_seed_len);

nt_doc_status_t nt_extra_apply_delta_compact(
    nt_extra_handle_t* handle,
    const char* delta_json,
    size_t delta_json_len);

nt_doc_status_t nt_extra_get_snapshot(
    nt_extra_handle_t* handle,
    int32_t indent);

// Reusable RFC 6902 JSON Patch + unified text diff helpers exposed via the same
// exception-trapped output buffer on any live handle.
nt_doc_status_t nt_extra_apply_json_patch(
    nt_extra_handle_t* handle,
    const char* doc_json,
    size_t doc_json_len,
    const char* patch_json,
    size_t patch_json_len);

nt_doc_status_t nt_extra_compute_json_patch(
    nt_extra_handle_t* handle,
    const char* before_json,
    size_t before_json_len,
    const char* after_json,
    size_t after_json_len);

nt_doc_status_t nt_extra_apply_unified_diff(
    nt_extra_handle_t* handle,
    const char* before_text,
    size_t before_text_len,
    const char* diff_text,
    size_t diff_text_len);

nt_doc_status_t nt_extra_compute_unified_diff(
    nt_extra_handle_t* handle,
    const char* before_text,
    size_t before_text_len,
    const char* after_text,
    size_t after_text_len,
    int32_t context_lines);

nt_doc_status_t nt_extra_invert_unified_diff(
    nt_extra_handle_t* handle,
    const char* diff_text,
    size_t diff_text_len);

const char* nt_extra_last_output_ptr(const nt_extra_handle_t* handle);
size_t nt_extra_last_output_len(const nt_extra_handle_t* handle);

#ifdef __cplusplus
}
#endif

#ifdef __cplusplus
#include <memory>

namespace nodetool::document_cores::extras {

struct NtExtraHandleDeleter {
    void operator()(nt_extra_handle_t* handle) const noexcept {
        nt_extra_destroy(handle);
    }
};

using UniqueNtExtraHandle = std::unique_ptr<nt_extra_handle_t, NtExtraHandleDeleter>;

inline UniqueNtExtraHandle makeNtExtraHandle(const char* kind, size_t kind_len) noexcept {
    return UniqueNtExtraHandle(nt_extra_create(kind, kind_len));
}

} // namespace nodetool::document_cores::extras
#endif

#endif // NODETOOL_DOCUMENT_CORES_EXTRAS_C_ABI_H
