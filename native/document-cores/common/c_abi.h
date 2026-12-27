#ifndef NODETOOL_DOCUMENT_CORES_C_ABI_H
#define NODETOOL_DOCUMENT_CORES_C_ABI_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Opaque handle to a single-threaded C++20 document core instance.
// Ownership: created by nt_doc_create(), released idempotently by
// nt_doc_dispose(), and freed by nt_doc_destroy(). Callers must serialize
// access to a handle externally.
typedef struct nt_doc_handle nt_doc_handle_t;

typedef enum nt_doc_status {
    NT_DOC_OK = 0,
    NT_DOC_ERR_INVALID_ARGUMENT = 1,
    NT_DOC_ERR_OUT_OF_MEMORY = 2,
    NT_DOC_ERR_INTERNAL = 3,
    NT_DOC_ERR_UNKNOWN = 4,
    NT_DOC_ERR_DISPOSED = 5,
    NT_DOC_ERR_NOT_FOUND = 6
} nt_doc_status_t;

// Creates a new opaque handle. Returns NULL on allocation failure (never throws).
// For C consumers, every non-NULL handle returned here must eventually be freed
// with nt_doc_destroy(). C++ consumers should prefer makeNtDocHandle().
nt_doc_handle_t* nt_doc_create(void);

// Idempotently releases internal document state and marks the handle disposed.
// The opaque nt_doc_handle_t allocation itself remains alive until
// nt_doc_destroy() is called, so post-dispose calls safely return
// NT_DOC_ERR_DISPOSED with a structured JSON error envelope and
// nt_doc_last_output_ptr() remains valid. Safe to call multiple times or with NULL.
void nt_doc_dispose(nt_doc_handle_t* handle);

// Calls nt_doc_dispose() if not yet disposed and frees the opaque handle allocation.
// Safe to call with NULL. After nt_doc_destroy(), the pointer must not be used.
void nt_doc_destroy(nt_doc_handle_t* handle);

// Returns 1 if handle is NULL or disposed, 0 otherwise.
int32_t nt_doc_is_disposed(const nt_doc_handle_t* handle);

// Every operation below traps all C++ exceptions (std::bad_alloc, std::exception,
// and catch(...)) and writes a structured UTF-8 JSON envelope into the handle's
// output buffer readable via nt_doc_last_output_ptr / nt_doc_last_output_len.

nt_doc_status_t nt_doc_smoke_init(
    nt_doc_handle_t* handle,
    const char* initial_json,
    size_t initial_json_len);

nt_doc_status_t nt_doc_smoke_apply_op(
    nt_doc_handle_t* handle,
    const char* op_json,
    size_t op_json_len,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index);

nt_doc_status_t nt_doc_smoke_get_snapshot(
    nt_doc_handle_t* handle,
    int32_t indent);

nt_doc_status_t nt_doc_smoke_mint_id(
    nt_doc_handle_t* handle,
    const char* id_seed,
    size_t id_seed_len,
    uint64_t batch_op_index,
    uint64_t mint_ordinal);

nt_doc_status_t nt_doc_smoke_format_json(
    nt_doc_handle_t* handle,
    const char* json_text,
    size_t json_text_len,
    int32_t indent);

nt_doc_status_t nt_doc_smoke_js_number(
    nt_doc_handle_t* handle,
    double value);

// Borrowed pointer and byte length of the last UTF-8 JSON response written to
// `handle`. Valid until the next call on `handle`, nt_doc_dispose(), or
// nt_doc_destroy(). Always non-NULL for a non-NULL handle.
const char* nt_doc_last_output_ptr(const nt_doc_handle_t* handle);
size_t nt_doc_last_output_len(const nt_doc_handle_t* handle);

#ifdef __cplusplus
}

#include <memory>

namespace nodetool::document_cores {

struct NtDocHandleDeleter {
    void operator()(nt_doc_handle_t* handle) const noexcept {
        nt_doc_destroy(handle);
    }
};

using UniqueNtDocHandle = std::unique_ptr<nt_doc_handle_t, NtDocHandleDeleter>;

inline UniqueNtDocHandle makeNtDocHandle() noexcept {
    return UniqueNtDocHandle(nt_doc_create());
}

} // namespace nodetool::document_cores
#endif

#endif // NODETOOL_DOCUMENT_CORES_C_ABI_H
