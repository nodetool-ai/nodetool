#define NAPI_VERSION 8
#include <node_api.h>

#include "common/c_abi.h"
#include "extras/extras_c_abi.h"
#include "script/script_c_abi.h"
#include "storyboard/storyboard_c_abi.h"
#include "timeline/timeline_c_abi.h"
#include "workflow/workflow_c_abi.h"

#include <cstdint>
#include <memory>
#include <string>
#include <string_view>

namespace {

struct DocHandleDeleter {
    void operator()(nt_doc_handle_t* handle) const noexcept {
        nt_doc_destroy(handle);
    }
};

struct WorkflowHandleDeleter {
    void operator()(nt_wf_handle_t* handle) const noexcept {
        nt_wf_destroy(handle);
    }
};

struct ScriptHandleDeleter {
    void operator()(nt_script_handle_t* handle) const noexcept {
        nt_script_destroy(handle);
    }
};

struct StoryboardHandleDeleter {
    void operator()(nt_sb_handle_t* handle) const noexcept {
        nt_sb_destroy(handle);
    }
};

struct TimelineHandleDeleter {
    void operator()(nt_tl_handle_t* handle) const noexcept {
        nt_tl_destroy(handle);
    }
};

struct ExtraHandleDeleter {
    void operator()(nt_extra_handle_t* handle) const noexcept {
        nt_extra_destroy(handle);
    }
};

using UniqueDocHandle = std::unique_ptr<nt_doc_handle_t, DocHandleDeleter>;
using UniqueWorkflowHandle = std::unique_ptr<nt_wf_handle_t, WorkflowHandleDeleter>;
using UniqueScriptHandle = std::unique_ptr<nt_script_handle_t, ScriptHandleDeleter>;
using UniqueStoryboardHandle = std::unique_ptr<nt_sb_handle_t, StoryboardHandleDeleter>;
using UniqueTimelineHandle = std::unique_ptr<nt_tl_handle_t, TimelineHandleDeleter>;
using UniqueExtraHandle = std::unique_ptr<nt_extra_handle_t, ExtraHandleDeleter>;

// Owned by the JS smoke handle wrapper via napi_wrap and reclaimed by finalizeHandleBox.
// Thread affinity: Node-API JavaScript main/worker isolate thread only.
struct NapiHandleBox {
    UniqueDocHandle handle;
};

// Owned by the JS workflow handle wrapper via napi_wrap and reclaimed by finalizeWorkflowHandleBox.
// Thread affinity: Node-API JavaScript main/worker isolate thread only.
struct NapiWorkflowHandleBox {
    UniqueWorkflowHandle handle;
};

// Owned by the JS script handle wrapper via napi_wrap and reclaimed by finalizeScriptHandleBox.
// Thread affinity: Node-API JavaScript main/worker isolate thread only.
struct NapiScriptHandleBox {
    UniqueScriptHandle handle;
};

// Owned by the JS storyboard handle wrapper via napi_wrap and reclaimed by finalizeStoryboardHandleBox.
// Thread affinity: Node-API JavaScript main/worker isolate thread only.
struct NapiStoryboardHandleBox {
    UniqueStoryboardHandle handle;
};

// Owned by the JS timeline handle wrapper via napi_wrap and reclaimed by finalizeTimelineHandleBox.
// Thread affinity: Node-API JavaScript main/worker isolate thread only.
struct NapiTimelineHandleBox {
    UniqueTimelineHandle handle;
};

// Owned by the JS extra handle wrapper via napi_wrap and reclaimed by finalizeExtraHandleBox.
// Thread affinity: Node-API JavaScript main/worker isolate thread only.
struct NapiExtraHandleBox {
    UniqueExtraHandle handle;
};

constexpr std::string_view kDisposedJson =
    R"({"ok":false,"error":{"code":"handle_disposed","message":"Document handle has been disposed"}})";
constexpr std::string_view kOomJson =
    R"({"ok":false,"error":{"code":"out_of_memory","message":"Allocation failed"}})";

bool readUtf8String(napi_env env, napi_value value, std::string& out) {
    napi_valuetype type = napi_undefined;
    if (napi_typeof(env, value, &type) != napi_ok || type != napi_string) {
        napi_throw_type_error(env, "ERR_INVALID_ARG_TYPE", "Expected a string argument");
        return false;
    }
    size_t len = 0;
    if (napi_get_value_string_utf8(env, value, nullptr, 0, &len) != napi_ok) {
        return false;
    }
    out.assign(len, '\0');
    if (len > 0U) {
        size_t copied = 0;
        if (napi_get_value_string_utf8(env, value, out.data(), len + 1U, &copied) != napi_ok) {
            return false;
        }
        out.resize(copied);
    }
    return true;
}

bool readOptionalUtf8String(napi_env env, size_t argc, const napi_value* argv, size_t idx, std::string& out) {
    out.clear();
    if (idx >= argc) {
        return true;
    }
    napi_valuetype type = napi_undefined;
    if (napi_typeof(env, argv[idx], &type) != napi_ok) {
        return false;
    }
    if (type == napi_undefined || type == napi_null) {
        return true;
    }
    return readUtf8String(env, argv[idx], out);
}

bool readNonNegativeUint64(napi_env env, napi_value value, std::uint64_t& out) {
    napi_valuetype type = napi_undefined;
    if (napi_typeof(env, value, &type) != napi_ok || type != napi_number) {
        napi_throw_type_error(env, "ERR_INVALID_ARG_TYPE", "Expected a non-negative integer argument");
        return false;
    }
    std::int64_t raw = 0;
    if (napi_get_value_int64(env, value, &raw) != napi_ok || raw < 0) {
        napi_throw_range_error(env, "ERR_OUT_OF_RANGE", "Integer argument must be non-negative");
        return false;
    }
    out = static_cast<std::uint64_t>(raw);
    return true;
}

bool readOptionalUint64(napi_env env, size_t argc, const napi_value* argv, size_t idx, std::uint64_t defaultVal, std::uint64_t& out) {
    out = defaultVal;
    if (idx >= argc) {
        return true;
    }
    napi_valuetype type = napi_undefined;
    if (napi_typeof(env, argv[idx], &type) != napi_ok) {
        return false;
    }
    if (type == napi_undefined || type == napi_null) {
        return true;
    }
    return readNonNegativeUint64(env, argv[idx], out);
}

bool readInt32OrDefault(napi_env env, size_t argc, const napi_value* argv, size_t idx, std::int32_t defaultVal, std::int32_t& out) {
    if (idx >= argc) {
        out = defaultVal;
        return true;
    }
    napi_valuetype type = napi_undefined;
    if (napi_typeof(env, argv[idx], &type) != napi_ok) {
        return false;
    }
    if (type == napi_undefined || type == napi_null) {
        out = defaultVal;
        return true;
    }
    if (type != napi_number) {
        napi_throw_type_error(env, "ERR_INVALID_ARG_TYPE", "Expected an integer argument");
        return false;
    }
    return napi_get_value_int32(env, argv[idx], &out) == napi_ok;
}

napi_value makeCallResult(napi_env env, nt_doc_status_t status, std::string_view jsonText) {
    napi_value obj = nullptr;
    if (napi_create_object(env, &obj) != napi_ok) {
        return nullptr;
    }
    napi_value statusVal = nullptr;
    napi_value jsonVal = nullptr;
    if (napi_create_int32(env, static_cast<std::int32_t>(status), &statusVal) != napi_ok ||
        napi_create_string_utf8(env, jsonText.data(), jsonText.size(), &jsonVal) != napi_ok) {
        return nullptr;
    }
    (void)napi_set_named_property(env, obj, "status", statusVal);
    (void)napi_set_named_property(env, obj, "json", jsonVal);
    return obj;
}

napi_value makeResultFromHandle(napi_env env, nt_doc_status_t status, const nt_doc_handle_t* handle) {
    return makeCallResult(
        env,
        status,
        std::string_view(nt_doc_last_output_ptr(handle), nt_doc_last_output_len(handle)));
}

napi_value makeResultFromWorkflowHandle(napi_env env, nt_doc_status_t status, const nt_wf_handle_t* handle) {
    return makeCallResult(
        env,
        status,
        std::string_view(nt_wf_last_output_ptr(handle), nt_wf_last_output_len(handle)));
}

napi_value makeResultFromScriptHandle(napi_env env, nt_doc_status_t status, const nt_script_handle_t* handle) {
    return makeCallResult(
        env,
        status,
        std::string_view(nt_script_last_output_ptr(handle), nt_script_last_output_len(handle)));
}

napi_value makeResultFromStoryboardHandle(napi_env env, nt_doc_status_t status, const nt_sb_handle_t* handle) {
    return makeCallResult(
        env,
        status,
        std::string_view(nt_sb_last_output_ptr(handle), nt_sb_last_output_len(handle)));
}

napi_value makeResultFromTimelineHandle(napi_env env, nt_doc_status_t status, const nt_tl_handle_t* handle) {
    return makeCallResult(
        env,
        status,
        std::string_view(nt_tl_last_output_ptr(handle), nt_tl_last_output_len(handle)));
}

napi_value makeResultFromExtraHandle(napi_env env, nt_doc_status_t status, const nt_extra_handle_t* handle) {
    return makeCallResult(
        env,
        status,
        std::string_view(nt_extra_last_output_ptr(handle), nt_extra_last_output_len(handle)));
}

void finalizeHandleBox(napi_env /*env*/, void* finalizeData, void* /*finalizeHint*/) {
    std::unique_ptr<NapiHandleBox> owned(static_cast<NapiHandleBox*>(finalizeData));
}

void finalizeWorkflowHandleBox(napi_env /*env*/, void* finalizeData, void* /*finalizeHint*/) {
    std::unique_ptr<NapiWorkflowHandleBox> owned(static_cast<NapiWorkflowHandleBox*>(finalizeData));
}

void finalizeScriptHandleBox(napi_env /*env*/, void* finalizeData, void* /*finalizeHint*/) {
    std::unique_ptr<NapiScriptHandleBox> owned(static_cast<NapiScriptHandleBox*>(finalizeData));
}

void finalizeStoryboardHandleBox(napi_env /*env*/, void* finalizeData, void* /*finalizeHint*/) {
    std::unique_ptr<NapiStoryboardHandleBox> owned(static_cast<NapiStoryboardHandleBox*>(finalizeData));
}

void finalizeTimelineHandleBox(napi_env /*env*/, void* finalizeData, void* /*finalizeHint*/) {
    std::unique_ptr<NapiTimelineHandleBox> owned(static_cast<NapiTimelineHandleBox*>(finalizeData));
}

void finalizeExtraHandleBox(napi_env /*env*/, void* finalizeData, void* /*finalizeHint*/) {
    std::unique_ptr<NapiExtraHandleBox> owned(static_cast<NapiExtraHandleBox*>(finalizeData));
}

NapiHandleBox* unwrapBox(napi_env env, napi_value thisArg) {
    void* raw = nullptr;
    if (napi_unwrap(env, thisArg, &raw) != napi_ok) {
        return nullptr;
    }
    return static_cast<NapiHandleBox*>(raw);
}

NapiWorkflowHandleBox* unwrapWorkflowBox(napi_env env, napi_value thisArg) {
    void* raw = nullptr;
    if (napi_unwrap(env, thisArg, &raw) != napi_ok) {
        return nullptr;
    }
    return static_cast<NapiWorkflowHandleBox*>(raw);
}

NapiScriptHandleBox* unwrapScriptBox(napi_env env, napi_value thisArg) {
    void* raw = nullptr;
    if (napi_unwrap(env, thisArg, &raw) != napi_ok) {
        return nullptr;
    }
    return static_cast<NapiScriptHandleBox*>(raw);
}

NapiStoryboardHandleBox* unwrapStoryboardBox(napi_env env, napi_value thisArg) {
    void* raw = nullptr;
    if (napi_unwrap(env, thisArg, &raw) != napi_ok) {
        return nullptr;
    }
    return static_cast<NapiStoryboardHandleBox*>(raw);
}

NapiTimelineHandleBox* unwrapTimelineBox(napi_env env, napi_value thisArg) {
    void* raw = nullptr;
    if (napi_unwrap(env, thisArg, &raw) != napi_ok) {
        return nullptr;
    }
    return static_cast<NapiTimelineHandleBox*>(raw);
}

NapiExtraHandleBox* unwrapExtraBox(napi_env env, napi_value thisArg) {
    void* raw = nullptr;
    if (napi_unwrap(env, thisArg, &raw) != napi_ok) {
        return nullptr;
    }
    return static_cast<NapiExtraHandleBox*>(raw);
}

// ── Phase 0 Smoke handle methods ────────────────────────────────────────────

napi_value handleApplyOp(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3] = {nullptr, nullptr, nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiHandleBox* box = unwrapBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyOp(opJson, idSeed, batchOpIndex?) requires at least 2 arguments");
        return nullptr;
    }
    std::string opJson;
    std::string idSeed;
    std::uint64_t batchOpIndex = 0;
    if (!readUtf8String(env, argv[0], opJson) ||
        !readUtf8String(env, argv[1], idSeed) ||
        !readOptionalUint64(env, argc, argv, 2U, 0, batchOpIndex)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_doc_smoke_apply_op(
        box->handle.get(), opJson.data(), opJson.size(), idSeed.data(), idSeed.size(), batchOpIndex);
    return makeResultFromHandle(env, status, box->handle.get());
}

napi_value handleGetSnapshot(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiHandleBox* box = unwrapBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    std::int32_t indent = 0;
    if (!readInt32OrDefault(env, argc, argv, 0U, 0, indent)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_doc_smoke_get_snapshot(box->handle.get(), indent);
    return makeResultFromHandle(env, status, box->handle.get());
}

napi_value handleMintId(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3] = {nullptr, nullptr, nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiHandleBox* box = unwrapBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 3U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "mintId(idSeed, batchOpIndex, mintOrdinal) requires 3 arguments");
        return nullptr;
    }
    std::string idSeed;
    std::uint64_t batchOpIndex = 0;
    std::uint64_t mintOrdinal = 0;
    if (!readUtf8String(env, argv[0], idSeed) ||
        !readNonNegativeUint64(env, argv[1], batchOpIndex) ||
        !readNonNegativeUint64(env, argv[2], mintOrdinal)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_doc_smoke_mint_id(
        box->handle.get(), idSeed.data(), idSeed.size(), batchOpIndex, mintOrdinal);
    return makeResultFromHandle(env, status, box->handle.get());
}

napi_value handleFormatJson(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiHandleBox* box = unwrapBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 1U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "formatJson(jsonText, indent?) requires at least 1 argument");
        return nullptr;
    }
    std::string jsonText;
    std::int32_t indent = 0;
    if (!readUtf8String(env, argv[0], jsonText) || !readInt32OrDefault(env, argc, argv, 1U, 0, indent)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_doc_smoke_format_json(
        box->handle.get(), jsonText.data(), jsonText.size(), indent);
    return makeResultFromHandle(env, status, box->handle.get());
}

napi_value handleJsNumber(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiHandleBox* box = unwrapBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 1U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "jsNumber(value) requires 1 argument");
        return nullptr;
    }
    napi_valuetype type = napi_undefined;
    if (napi_typeof(env, argv[0], &type) != napi_ok || type != napi_number) {
        napi_throw_type_error(env, "ERR_INVALID_ARG_TYPE", "jsNumber(value) expects a number");
        return nullptr;
    }
    double value = 0.0;
    if (napi_get_value_double(env, argv[0], &value) != napi_ok) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_doc_smoke_js_number(box->handle.get(), value);
    return makeResultFromHandle(env, status, box->handle.get());
}

napi_value handleIsDisposed(napi_env env, napi_callback_info info) {
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, nullptr, nullptr, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiHandleBox* box = unwrapBox(env, thisArg);
    const bool disposed = (box == nullptr || !box->handle || nt_doc_is_disposed(box->handle.get()) != 0);
    napi_value result = nullptr;
    (void)napi_get_boolean(env, disposed, &result);
    return result;
}

napi_value handleDispose(napi_env env, napi_callback_info info) {
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, nullptr, nullptr, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiHandleBox* box = unwrapBox(env, thisArg);
    if (box != nullptr && box->handle) {
        box->handle.reset();
    }
    napi_value undef = nullptr;
    (void)napi_get_undefined(env, &undef);
    return undef;
}

napi_value createHandle(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    std::string initialJson;
    if (!readOptionalUtf8String(env, argc, argv, 0U, initialJson)) {
        return nullptr;
    }
    UniqueDocHandle rawHandle(nt_doc_create());
    if (!rawHandle) {
        napi_throw_error(env, "ERR_OUT_OF_MEMORY", "Failed to allocate native document handle");
        return nullptr;
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_doc_smoke_init(
            rawHandle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            const std::string errMsg(
                nt_doc_last_output_ptr(rawHandle.get()),
                nt_doc_last_output_len(rawHandle.get()));
            napi_throw_error(env, "ERR_INVALID_DOCUMENT", errMsg.c_str());
            return nullptr;
        }
    }

    napi_value jsHandle = nullptr;
    if (napi_create_object(env, &jsHandle) != napi_ok) {
        return nullptr;
    }
    const napi_property_descriptor methods[] = {
        {"applyOp", nullptr, handleApplyOp, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"getSnapshot", nullptr, handleGetSnapshot, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"mintId", nullptr, handleMintId, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"formatJson", nullptr, handleFormatJson, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"jsNumber", nullptr, handleJsNumber, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"isDisposed", nullptr, handleIsDisposed, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"dispose", nullptr, handleDispose, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    if (napi_define_properties(env, jsHandle, sizeof(methods) / sizeof(methods[0]), methods) != napi_ok) {
        return nullptr;
    }

    auto box = std::make_unique<NapiHandleBox>();
    box->handle = std::move(rawHandle);
    if (napi_wrap(env, jsHandle, box.get(), finalizeHandleBox, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    (void)box.release();
    return jsHandle;
}

napi_value statelessFormatJson(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 1U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "formatJson(jsonText, indent?) requires at least 1 argument");
        return nullptr;
    }
    std::string jsonText;
    std::int32_t indent = 0;
    if (!readUtf8String(env, argv[0], jsonText) || !readInt32OrDefault(env, argc, argv, 1U, 0, indent)) {
        return nullptr;
    }
    UniqueDocHandle handle(nt_doc_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    const nt_doc_status_t status = nt_doc_smoke_format_json(
        handle.get(), jsonText.data(), jsonText.size(), indent);
    return makeResultFromHandle(env, status, handle.get());
}

napi_value statelessJsNumber(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 1U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "jsNumber(value) requires 1 argument");
        return nullptr;
    }
    napi_valuetype type = napi_undefined;
    if (napi_typeof(env, argv[0], &type) != napi_ok || type != napi_number) {
        napi_throw_type_error(env, "ERR_INVALID_ARG_TYPE", "jsNumber(value) expects a number");
        return nullptr;
    }
    double value = 0.0;
    if (napi_get_value_double(env, argv[0], &value) != napi_ok) {
        return nullptr;
    }
    UniqueDocHandle handle(nt_doc_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    const nt_doc_status_t status = nt_doc_smoke_js_number(handle.get(), value);
    return makeResultFromHandle(env, status, handle.get());
}

napi_value statelessMintId(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3] = {nullptr, nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 3U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "mintId(idSeed, batchOpIndex, mintOrdinal) requires 3 arguments");
        return nullptr;
    }
    std::string idSeed;
    std::uint64_t batchOpIndex = 0;
    std::uint64_t mintOrdinal = 0;
    if (!readUtf8String(env, argv[0], idSeed) ||
        !readNonNegativeUint64(env, argv[1], batchOpIndex) ||
        !readNonNegativeUint64(env, argv[2], mintOrdinal)) {
        return nullptr;
    }
    UniqueDocHandle handle(nt_doc_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    const nt_doc_status_t status = nt_doc_smoke_mint_id(
        handle.get(), idSeed.data(), idSeed.size(), batchOpIndex, mintOrdinal);
    return makeResultFromHandle(env, status, handle.get());
}

napi_value statelessApplyOp(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4] = {nullptr, nullptr, nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 3U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyOpStateless(initialJson, opJson, idSeed, batchOpIndex?) requires at least 3 arguments");
        return nullptr;
    }
    std::string initialJson;
    std::string opJson;
    std::string idSeed;
    std::uint64_t batchOpIndex = 0;
    if (!readUtf8String(env, argv[0], initialJson) ||
        !readUtf8String(env, argv[1], opJson) ||
        !readUtf8String(env, argv[2], idSeed) ||
        !readOptionalUint64(env, argc, argv, 3U, 0, batchOpIndex)) {
        return nullptr;
    }
    UniqueDocHandle handle(nt_doc_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_doc_smoke_init(handle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            return makeResultFromHandle(env, initStatus, handle.get());
        }
    }
    const nt_doc_status_t status = nt_doc_smoke_apply_op(
        handle.get(), opJson.data(), opJson.size(), idSeed.data(), idSeed.size(), batchOpIndex);
    return makeResultFromHandle(env, status, handle.get());
}

// ── Phase 1 Workflow handle methods & stateless evaluators ──────────────────

napi_value wfHandleApplyOp(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4] = {nullptr, nullptr, nullptr, nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiWorkflowHandleBox* box = unwrapWorkflowBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyOp(opJson, idSeed, batchOpIndex?, contractsJson?) requires at least 2 arguments");
        return nullptr;
    }
    std::string opJson;
    std::string idSeed;
    std::uint64_t batchOpIndex = 0;
    std::string contractsJson;
    if (!readUtf8String(env, argv[0], opJson) ||
        !readUtf8String(env, argv[1], idSeed) ||
        !readOptionalUint64(env, argc, argv, 2U, 0, batchOpIndex) ||
        !readOptionalUtf8String(env, argc, argv, 3U, contractsJson)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_wf_apply_op(
        box->handle.get(),
        opJson.data(), opJson.size(),
        idSeed.data(), idSeed.size(),
        batchOpIndex,
        contractsJson.data(), contractsJson.size());
    return makeResultFromWorkflowHandle(env, status, box->handle.get());
}

napi_value wfHandleApplyBatch(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3] = {nullptr, nullptr, nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiWorkflowHandleBox* box = unwrapWorkflowBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyBatch(opsJson, idSeed, contractsJson?) requires at least 2 arguments");
        return nullptr;
    }
    std::string opsJson;
    std::string idSeed;
    std::string contractsJson;
    if (!readUtf8String(env, argv[0], opsJson) ||
        !readUtf8String(env, argv[1], idSeed) ||
        !readOptionalUtf8String(env, argc, argv, 2U, contractsJson)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_wf_apply_batch(
        box->handle.get(),
        opsJson.data(), opsJson.size(),
        idSeed.data(), idSeed.size(),
        contractsJson.data(), contractsJson.size());
    return makeResultFromWorkflowHandle(env, status, box->handle.get());
}

napi_value wfHandleApplyDelta(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiWorkflowHandleBox* box = unwrapWorkflowBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 1U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyDelta(deltaJson) requires 1 argument");
        return nullptr;
    }
    std::string deltaJson;
    if (!readUtf8String(env, argv[0], deltaJson)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_wf_apply_delta(
        box->handle.get(), deltaJson.data(), deltaJson.size());
    return makeResultFromWorkflowHandle(env, status, box->handle.get());
}

napi_value wfHandleGetSnapshot(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiWorkflowHandleBox* box = unwrapWorkflowBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    std::int32_t indent = 0;
    if (!readInt32OrDefault(env, argc, argv, 0U, 0, indent)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_wf_get_snapshot(box->handle.get(), indent);
    return makeResultFromWorkflowHandle(env, status, box->handle.get());
}

napi_value wfHandleAnalyzeCode(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiWorkflowHandleBox* box = unwrapWorkflowBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 1U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "analyzeCode(code) requires 1 argument");
        return nullptr;
    }
    std::string code;
    if (!readUtf8String(env, argv[0], code)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_wf_analyze_code(box->handle.get(), code.data(), code.size());
    return makeResultFromWorkflowHandle(env, status, box->handle.get());
}

napi_value wfHandleIsDisposed(napi_env env, napi_callback_info info) {
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, nullptr, nullptr, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiWorkflowHandleBox* box = unwrapWorkflowBox(env, thisArg);
    const bool disposed = (box == nullptr || !box->handle || nt_wf_is_disposed(box->handle.get()) != 0);
    napi_value result = nullptr;
    (void)napi_get_boolean(env, disposed, &result);
    return result;
}

napi_value wfHandleDispose(napi_env env, napi_callback_info info) {
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, nullptr, nullptr, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiWorkflowHandleBox* box = unwrapWorkflowBox(env, thisArg);
    if (box != nullptr && box->handle) {
        box->handle.reset();
    }
    napi_value undef = nullptr;
    (void)napi_get_undefined(env, &undef);
    return undef;
}

napi_value createWorkflowHandle(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    std::string initialJson;
    if (!readOptionalUtf8String(env, argc, argv, 0U, initialJson)) {
        return nullptr;
    }
    UniqueWorkflowHandle rawHandle(nt_wf_create());
    if (!rawHandle) {
        napi_throw_error(env, "ERR_OUT_OF_MEMORY", "Failed to allocate native workflow handle");
        return nullptr;
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_wf_init(
            rawHandle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            const std::string errMsg(
                nt_wf_last_output_ptr(rawHandle.get()),
                nt_wf_last_output_len(rawHandle.get()));
            napi_throw_error(env, "ERR_INVALID_DOCUMENT", errMsg.c_str());
            return nullptr;
        }
    }

    napi_value jsHandle = nullptr;
    if (napi_create_object(env, &jsHandle) != napi_ok) {
        return nullptr;
    }
    const napi_property_descriptor methods[] = {
        {"applyOp", nullptr, wfHandleApplyOp, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyBatch", nullptr, wfHandleApplyBatch, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyDelta", nullptr, wfHandleApplyDelta, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"getSnapshot", nullptr, wfHandleGetSnapshot, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"analyzeCode", nullptr, wfHandleAnalyzeCode, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"isDisposed", nullptr, wfHandleIsDisposed, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"dispose", nullptr, wfHandleDispose, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    if (napi_define_properties(env, jsHandle, sizeof(methods) / sizeof(methods[0]), methods) != napi_ok) {
        return nullptr;
    }

    auto box = std::make_unique<NapiWorkflowHandleBox>();
    box->handle = std::move(rawHandle);
    if (napi_wrap(env, jsHandle, box.get(), finalizeWorkflowHandleBox, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    (void)box.release();
    return jsHandle;
}

napi_value statelessEvaluateWorkflowOp(napi_env env, napi_callback_info info) {
    size_t argc = 5;
    napi_value argv[5] = {nullptr, nullptr, nullptr, nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 3U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "evaluateWorkflowOp(initialJson, opJson, idSeed, batchOpIndex?, contractsJson?) requires at least 3 arguments");
        return nullptr;
    }
    std::string initialJson;
    std::string opJson;
    std::string idSeed;
    std::uint64_t batchOpIndex = 0;
    std::string contractsJson;
    if (!readUtf8String(env, argv[0], initialJson) ||
        !readUtf8String(env, argv[1], opJson) ||
        !readUtf8String(env, argv[2], idSeed) ||
        !readOptionalUint64(env, argc, argv, 3U, 0, batchOpIndex) ||
        !readOptionalUtf8String(env, argc, argv, 4U, contractsJson)) {
        return nullptr;
    }
    UniqueWorkflowHandle handle(nt_wf_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_wf_init(handle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            return makeResultFromWorkflowHandle(env, initStatus, handle.get());
        }
    }
    const nt_doc_status_t status = nt_wf_apply_op(
        handle.get(),
        opJson.data(), opJson.size(),
        idSeed.data(), idSeed.size(),
        batchOpIndex,
        contractsJson.data(), contractsJson.size());
    return makeResultFromWorkflowHandle(env, status, handle.get());
}

napi_value statelessEvaluateWorkflowBatch(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4] = {nullptr, nullptr, nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 3U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "evaluateWorkflowBatch(initialJson, opsJson, idSeed, contractsJson?) requires at least 3 arguments");
        return nullptr;
    }
    std::string initialJson;
    std::string opsJson;
    std::string idSeed;
    std::string contractsJson;
    if (!readUtf8String(env, argv[0], initialJson) ||
        !readUtf8String(env, argv[1], opsJson) ||
        !readUtf8String(env, argv[2], idSeed) ||
        !readOptionalUtf8String(env, argc, argv, 3U, contractsJson)) {
        return nullptr;
    }
    UniqueWorkflowHandle handle(nt_wf_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_wf_init(handle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            return makeResultFromWorkflowHandle(env, initStatus, handle.get());
        }
    }
    const nt_doc_status_t status = nt_wf_apply_batch(
        handle.get(),
        opsJson.data(), opsJson.size(),
        idSeed.data(), idSeed.size(),
        contractsJson.data(), contractsJson.size());
    return makeResultFromWorkflowHandle(env, status, handle.get());
}

napi_value statelessApplyWorkflowDelta(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyWorkflowDelta(initialJson, deltaJson) requires 2 arguments");
        return nullptr;
    }
    std::string initialJson;
    std::string deltaJson;
    if (!readUtf8String(env, argv[0], initialJson) ||
        !readUtf8String(env, argv[1], deltaJson)) {
        return nullptr;
    }
    UniqueWorkflowHandle handle(nt_wf_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_wf_init(handle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            return makeResultFromWorkflowHandle(env, initStatus, handle.get());
        }
    }
    const nt_doc_status_t status = nt_wf_apply_delta(
        handle.get(), deltaJson.data(), deltaJson.size());
    return makeResultFromWorkflowHandle(env, status, handle.get());
}

napi_value statelessAnalyzeCode(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 1U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "analyzeCode(code) requires 1 argument");
        return nullptr;
    }
    std::string code;
    if (!readUtf8String(env, argv[0], code)) {
        return nullptr;
    }
    UniqueWorkflowHandle handle(nt_wf_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    const nt_doc_status_t status = nt_wf_analyze_code(handle.get(), code.data(), code.size());
    return makeResultFromWorkflowHandle(env, status, handle.get());
}

// ── Phase 3 Script handle methods & stateless evaluators ────────────────────

napi_value scriptHandleApplyOp(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3] = {nullptr, nullptr, nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiScriptHandleBox* box = unwrapScriptBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyOp(opJson, idSeed, batchOpIndex?) requires at least 2 arguments");
        return nullptr;
    }
    std::string opJson;
    std::string idSeed;
    std::uint64_t batchOpIndex = 0;
    if (!readUtf8String(env, argv[0], opJson) ||
        !readUtf8String(env, argv[1], idSeed) ||
        !readOptionalUint64(env, argc, argv, 2U, 0, batchOpIndex)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_script_apply_op(
        box->handle.get(),
        opJson.data(), opJson.size(),
        idSeed.data(), idSeed.size(),
        batchOpIndex);
    return makeResultFromScriptHandle(env, status, box->handle.get());
}

napi_value scriptHandleApplyBatch(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiScriptHandleBox* box = unwrapScriptBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyBatch(opsJson, idSeed) requires 2 arguments");
        return nullptr;
    }
    std::string opsJson;
    std::string idSeed;
    if (!readUtf8String(env, argv[0], opsJson) ||
        !readUtf8String(env, argv[1], idSeed)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_script_apply_batch(
        box->handle.get(),
        opsJson.data(), opsJson.size(),
        idSeed.data(), idSeed.size());
    return makeResultFromScriptHandle(env, status, box->handle.get());
}

napi_value scriptHandleApplyDelta(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiScriptHandleBox* box = unwrapScriptBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 1U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyDelta(deltaJson) requires 1 argument");
        return nullptr;
    }
    std::string deltaJson;
    if (!readUtf8String(env, argv[0], deltaJson)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_script_apply_delta(
        box->handle.get(), deltaJson.data(), deltaJson.size());
    return makeResultFromScriptHandle(env, status, box->handle.get());
}

napi_value scriptHandleGetSnapshot(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiScriptHandleBox* box = unwrapScriptBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    std::int32_t indent = 0;
    if (!readInt32OrDefault(env, argc, argv, 0U, 0, indent)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_script_get_snapshot(box->handle.get(), indent);
    return makeResultFromScriptHandle(env, status, box->handle.get());
}

napi_value scriptHandleIsDisposed(napi_env env, napi_callback_info info) {
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, nullptr, nullptr, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiScriptHandleBox* box = unwrapScriptBox(env, thisArg);
    const bool disposed = (box == nullptr || !box->handle || nt_script_is_disposed(box->handle.get()) != 0);
    napi_value result = nullptr;
    (void)napi_get_boolean(env, disposed, &result);
    return result;
}

napi_value scriptHandleDispose(napi_env env, napi_callback_info info) {
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, nullptr, nullptr, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiScriptHandleBox* box = unwrapScriptBox(env, thisArg);
    if (box != nullptr && box->handle) {
        box->handle.reset();
    }
    napi_value undef = nullptr;
    (void)napi_get_undefined(env, &undef);
    return undef;
}

napi_value createScriptHandle(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    std::string initialJson;
    if (!readOptionalUtf8String(env, argc, argv, 0U, initialJson)) {
        return nullptr;
    }
    UniqueScriptHandle rawHandle(nt_script_create());
    if (!rawHandle) {
        napi_throw_error(env, "ERR_OUT_OF_MEMORY", "Failed to allocate native script handle");
        return nullptr;
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_script_init(
            rawHandle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            const std::string errMsg(
                nt_script_last_output_ptr(rawHandle.get()),
                nt_script_last_output_len(rawHandle.get()));
            napi_throw_error(env, "ERR_INVALID_DOCUMENT", errMsg.c_str());
            return nullptr;
        }
    }

    napi_value jsHandle = nullptr;
    if (napi_create_object(env, &jsHandle) != napi_ok) {
        return nullptr;
    }
    const napi_property_descriptor methods[] = {
        {"applyOp", nullptr, scriptHandleApplyOp, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyBatch", nullptr, scriptHandleApplyBatch, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyDelta", nullptr, scriptHandleApplyDelta, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"getSnapshot", nullptr, scriptHandleGetSnapshot, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"isDisposed", nullptr, scriptHandleIsDisposed, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"dispose", nullptr, scriptHandleDispose, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    if (napi_define_properties(env, jsHandle, sizeof(methods) / sizeof(methods[0]), methods) != napi_ok) {
        return nullptr;
    }

    auto box = std::make_unique<NapiScriptHandleBox>();
    box->handle = std::move(rawHandle);
    if (napi_wrap(env, jsHandle, box.get(), finalizeScriptHandleBox, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    (void)box.release();
    return jsHandle;
}

napi_value statelessEvaluateScriptOp(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4] = {nullptr, nullptr, nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 3U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "evaluateScriptOp(initialJson, opJson, idSeed, batchOpIndex?) requires at least 3 arguments");
        return nullptr;
    }
    std::string initialJson;
    std::string opJson;
    std::string idSeed;
    std::uint64_t batchOpIndex = 0;
    if (!readUtf8String(env, argv[0], initialJson) ||
        !readUtf8String(env, argv[1], opJson) ||
        !readUtf8String(env, argv[2], idSeed) ||
        !readOptionalUint64(env, argc, argv, 3U, 0, batchOpIndex)) {
        return nullptr;
    }
    UniqueScriptHandle handle(nt_script_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_script_init(handle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            return makeResultFromScriptHandle(env, initStatus, handle.get());
        }
    }
    const nt_doc_status_t status = nt_script_apply_op(
        handle.get(),
        opJson.data(), opJson.size(),
        idSeed.data(), idSeed.size(),
        batchOpIndex);
    return makeResultFromScriptHandle(env, status, handle.get());
}

napi_value statelessEvaluateScriptBatch(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3] = {nullptr, nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 3U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "evaluateScriptBatch(initialJson, opsJson, idSeed) requires 3 arguments");
        return nullptr;
    }
    std::string initialJson;
    std::string opsJson;
    std::string idSeed;
    if (!readUtf8String(env, argv[0], initialJson) ||
        !readUtf8String(env, argv[1], opsJson) ||
        !readUtf8String(env, argv[2], idSeed)) {
        return nullptr;
    }
    UniqueScriptHandle handle(nt_script_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_script_init(handle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            return makeResultFromScriptHandle(env, initStatus, handle.get());
        }
    }
    const nt_doc_status_t status = nt_script_apply_batch(
        handle.get(),
        opsJson.data(), opsJson.size(),
        idSeed.data(), idSeed.size());
    return makeResultFromScriptHandle(env, status, handle.get());
}

napi_value statelessApplyScriptDelta(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyScriptDelta(initialJson, deltaJson) requires 2 arguments");
        return nullptr;
    }
    std::string initialJson;
    std::string deltaJson;
    if (!readUtf8String(env, argv[0], initialJson) ||
        !readUtf8String(env, argv[1], deltaJson)) {
        return nullptr;
    }
    UniqueScriptHandle handle(nt_script_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_script_init(handle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            return makeResultFromScriptHandle(env, initStatus, handle.get());
        }
    }
    const nt_doc_status_t status = nt_script_apply_delta(
        handle.get(), deltaJson.data(), deltaJson.size());
    return makeResultFromScriptHandle(env, status, handle.get());
}

// ── Phase 3 Storyboard handle methods & stateless evaluators ────────────────

napi_value sbHandleApplyOp(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3] = {nullptr, nullptr, nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiStoryboardHandleBox* box = unwrapStoryboardBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyOp(opJson, idSeed, batchOpIndex?) requires at least 2 arguments");
        return nullptr;
    }
    std::string opJson;
    std::string idSeed;
    std::uint64_t batchOpIndex = 0;
    if (!readUtf8String(env, argv[0], opJson) ||
        !readUtf8String(env, argv[1], idSeed) ||
        !readOptionalUint64(env, argc, argv, 2U, 0, batchOpIndex)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_sb_apply_op(
        box->handle.get(),
        opJson.data(), opJson.size(),
        idSeed.data(), idSeed.size(),
        batchOpIndex);
    return makeResultFromStoryboardHandle(env, status, box->handle.get());
}

napi_value sbHandleApplyBatch(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiStoryboardHandleBox* box = unwrapStoryboardBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyBatch(opsJson, idSeed) requires 2 arguments");
        return nullptr;
    }
    std::string opsJson;
    std::string idSeed;
    if (!readUtf8String(env, argv[0], opsJson) ||
        !readUtf8String(env, argv[1], idSeed)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_sb_apply_batch(
        box->handle.get(),
        opsJson.data(), opsJson.size(),
        idSeed.data(), idSeed.size());
    return makeResultFromStoryboardHandle(env, status, box->handle.get());
}

napi_value sbHandleApplyDelta(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiStoryboardHandleBox* box = unwrapStoryboardBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 1U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyDelta(deltaJson) requires 1 argument");
        return nullptr;
    }
    std::string deltaJson;
    if (!readUtf8String(env, argv[0], deltaJson)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_sb_apply_delta(
        box->handle.get(), deltaJson.data(), deltaJson.size());
    return makeResultFromStoryboardHandle(env, status, box->handle.get());
}

napi_value sbHandleGetSnapshot(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiStoryboardHandleBox* box = unwrapStoryboardBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    std::int32_t indent = 0;
    if (!readInt32OrDefault(env, argc, argv, 0U, 0, indent)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_sb_get_snapshot(box->handle.get(), indent);
    return makeResultFromStoryboardHandle(env, status, box->handle.get());
}

napi_value sbHandleIsDisposed(napi_env env, napi_callback_info info) {
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, nullptr, nullptr, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiStoryboardHandleBox* box = unwrapStoryboardBox(env, thisArg);
    const bool disposed = (box == nullptr || !box->handle || nt_sb_is_disposed(box->handle.get()) != 0);
    napi_value result = nullptr;
    (void)napi_get_boolean(env, disposed, &result);
    return result;
}

napi_value sbHandleDispose(napi_env env, napi_callback_info info) {
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, nullptr, nullptr, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiStoryboardHandleBox* box = unwrapStoryboardBox(env, thisArg);
    if (box != nullptr && box->handle) {
        box->handle.reset();
    }
    napi_value undef = nullptr;
    (void)napi_get_undefined(env, &undef);
    return undef;
}

napi_value createStoryboardHandle(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    std::string initialJson;
    if (!readOptionalUtf8String(env, argc, argv, 0U, initialJson)) {
        return nullptr;
    }
    UniqueStoryboardHandle rawHandle(nt_sb_create());
    if (!rawHandle) {
        napi_throw_error(env, "ERR_OUT_OF_MEMORY", "Failed to allocate native storyboard handle");
        return nullptr;
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_sb_init(
            rawHandle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            const std::string errMsg(
                nt_sb_last_output_ptr(rawHandle.get()),
                nt_sb_last_output_len(rawHandle.get()));
            napi_throw_error(env, "ERR_INVALID_DOCUMENT", errMsg.c_str());
            return nullptr;
        }
    }

    napi_value jsHandle = nullptr;
    if (napi_create_object(env, &jsHandle) != napi_ok) {
        return nullptr;
    }
    const napi_property_descriptor methods[] = {
        {"applyOp", nullptr, sbHandleApplyOp, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyBatch", nullptr, sbHandleApplyBatch, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyDelta", nullptr, sbHandleApplyDelta, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"getSnapshot", nullptr, sbHandleGetSnapshot, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"isDisposed", nullptr, sbHandleIsDisposed, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"dispose", nullptr, sbHandleDispose, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    if (napi_define_properties(env, jsHandle, sizeof(methods) / sizeof(methods[0]), methods) != napi_ok) {
        return nullptr;
    }

    auto box = std::make_unique<NapiStoryboardHandleBox>();
    box->handle = std::move(rawHandle);
    if (napi_wrap(env, jsHandle, box.get(), finalizeStoryboardHandleBox, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    (void)box.release();
    return jsHandle;
}

napi_value statelessEvaluateStoryboardOp(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4] = {nullptr, nullptr, nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 3U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "evaluateStoryboardOp(initialJson, opJson, idSeed, batchOpIndex?) requires at least 3 arguments");
        return nullptr;
    }
    std::string initialJson;
    std::string opJson;
    std::string idSeed;
    std::uint64_t batchOpIndex = 0;
    if (!readUtf8String(env, argv[0], initialJson) ||
        !readUtf8String(env, argv[1], opJson) ||
        !readUtf8String(env, argv[2], idSeed) ||
        !readOptionalUint64(env, argc, argv, 3U, 0, batchOpIndex)) {
        return nullptr;
    }
    UniqueStoryboardHandle handle(nt_sb_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_sb_init(handle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            return makeResultFromStoryboardHandle(env, initStatus, handle.get());
        }
    }
    const nt_doc_status_t status = nt_sb_apply_op(
        handle.get(),
        opJson.data(), opJson.size(),
        idSeed.data(), idSeed.size(),
        batchOpIndex);
    return makeResultFromStoryboardHandle(env, status, handle.get());
}

napi_value statelessEvaluateStoryboardBatch(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3] = {nullptr, nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 3U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "evaluateStoryboardBatch(initialJson, opsJson, idSeed) requires 3 arguments");
        return nullptr;
    }
    std::string initialJson;
    std::string opsJson;
    std::string idSeed;
    if (!readUtf8String(env, argv[0], initialJson) ||
        !readUtf8String(env, argv[1], opsJson) ||
        !readUtf8String(env, argv[2], idSeed)) {
        return nullptr;
    }
    UniqueStoryboardHandle handle(nt_sb_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_sb_init(handle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            return makeResultFromStoryboardHandle(env, initStatus, handle.get());
        }
    }
    const nt_doc_status_t status = nt_sb_apply_batch(
        handle.get(),
        opsJson.data(), opsJson.size(),
        idSeed.data(), idSeed.size());
    return makeResultFromStoryboardHandle(env, status, handle.get());
}

napi_value statelessApplyStoryboardDelta(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyStoryboardDelta(initialJson, deltaJson) requires 2 arguments");
        return nullptr;
    }
    std::string initialJson;
    std::string deltaJson;
    if (!readUtf8String(env, argv[0], initialJson) ||
        !readUtf8String(env, argv[1], deltaJson)) {
        return nullptr;
    }
    UniqueStoryboardHandle handle(nt_sb_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_sb_init(handle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            return makeResultFromStoryboardHandle(env, initStatus, handle.get());
        }
    }
    const nt_doc_status_t status = nt_sb_apply_delta(
        handle.get(), deltaJson.data(), deltaJson.size());
    return makeResultFromStoryboardHandle(env, status, handle.get());
}

// ── Phase 4 Timeline handle methods & stateless evaluators ──────────────────

napi_value tlHandleApplyOp(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3] = {nullptr, nullptr, nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiTimelineHandleBox* box = unwrapTimelineBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyOp(opJson, idSeed, batchOpIndex?) requires at least 2 arguments");
        return nullptr;
    }
    std::string opJson;
    std::string idSeed;
    std::uint64_t batchOpIndex = 0;
    if (!readUtf8String(env, argv[0], opJson) ||
        !readUtf8String(env, argv[1], idSeed) ||
        !readOptionalUint64(env, argc, argv, 2U, 0, batchOpIndex)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_tl_apply_op(
        box->handle.get(),
        opJson.data(), opJson.size(),
        idSeed.data(), idSeed.size(),
        batchOpIndex);
    return makeResultFromTimelineHandle(env, status, box->handle.get());
}

napi_value tlHandleApplyBatch(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiTimelineHandleBox* box = unwrapTimelineBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyBatch(opsJson, idSeed) requires 2 arguments");
        return nullptr;
    }
    std::string opsJson;
    std::string idSeed;
    if (!readUtf8String(env, argv[0], opsJson) ||
        !readUtf8String(env, argv[1], idSeed)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_tl_apply_batch(
        box->handle.get(),
        opsJson.data(), opsJson.size(),
        idSeed.data(), idSeed.size());
    return makeResultFromTimelineHandle(env, status, box->handle.get());
}

napi_value tlHandleApplyDelta(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiTimelineHandleBox* box = unwrapTimelineBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 1U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyDelta(deltaJson) requires 1 argument");
        return nullptr;
    }
    std::string deltaJson;
    if (!readUtf8String(env, argv[0], deltaJson)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_tl_apply_delta(
        box->handle.get(), deltaJson.data(), deltaJson.size());
    return makeResultFromTimelineHandle(env, status, box->handle.get());
}

napi_value tlHandleGetSnapshot(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiTimelineHandleBox* box = unwrapTimelineBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    std::int32_t indent = 0;
    if (!readInt32OrDefault(env, argc, argv, 0U, 0, indent)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_tl_get_snapshot(box->handle.get(), indent);
    return makeResultFromTimelineHandle(env, status, box->handle.get());
}

napi_value tlHandleIsDisposed(napi_env env, napi_callback_info info) {
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, nullptr, nullptr, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiTimelineHandleBox* box = unwrapTimelineBox(env, thisArg);
    const bool disposed = (box == nullptr || !box->handle || nt_tl_is_disposed(box->handle.get()) != 0);
    napi_value result = nullptr;
    (void)napi_get_boolean(env, disposed, &result);
    return result;
}

napi_value tlHandleDispose(napi_env env, napi_callback_info info) {
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, nullptr, nullptr, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiTimelineHandleBox* box = unwrapTimelineBox(env, thisArg);
    if (box != nullptr && box->handle) {
        box->handle.reset();
    }
    napi_value undef = nullptr;
    (void)napi_get_undefined(env, &undef);
    return undef;
}

napi_value createTimelineHandle(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    std::string initialJson;
    if (!readOptionalUtf8String(env, argc, argv, 0U, initialJson)) {
        return nullptr;
    }
    UniqueTimelineHandle rawHandle(nt_tl_create());
    if (!rawHandle) {
        napi_throw_error(env, "ERR_OUT_OF_MEMORY", "Failed to allocate native timeline handle");
        return nullptr;
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_tl_init(
            rawHandle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            const std::string errMsg(
                nt_tl_last_output_ptr(rawHandle.get()),
                nt_tl_last_output_len(rawHandle.get()));
            napi_throw_error(env, "ERR_INVALID_DOCUMENT", errMsg.c_str());
            return nullptr;
        }
    }

    napi_value jsHandle = nullptr;
    if (napi_create_object(env, &jsHandle) != napi_ok) {
        return nullptr;
    }
    const napi_property_descriptor methods[] = {
        {"applyOp", nullptr, tlHandleApplyOp, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyBatch", nullptr, tlHandleApplyBatch, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyDelta", nullptr, tlHandleApplyDelta, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"getSnapshot", nullptr, tlHandleGetSnapshot, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"isDisposed", nullptr, tlHandleIsDisposed, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"dispose", nullptr, tlHandleDispose, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    if (napi_define_properties(env, jsHandle, sizeof(methods) / sizeof(methods[0]), methods) != napi_ok) {
        return nullptr;
    }

    auto box = std::make_unique<NapiTimelineHandleBox>();
    box->handle = std::move(rawHandle);
    if (napi_wrap(env, jsHandle, box.get(), finalizeTimelineHandleBox, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    (void)box.release();
    return jsHandle;
}

napi_value statelessEvaluateTimelineOp(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4] = {nullptr, nullptr, nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 3U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "evaluateTimelineOp(initialJson, opJson, idSeed, batchOpIndex?) requires at least 3 arguments");
        return nullptr;
    }
    std::string initialJson;
    std::string opJson;
    std::string idSeed;
    std::uint64_t batchOpIndex = 0;
    if (!readUtf8String(env, argv[0], initialJson) ||
        !readUtf8String(env, argv[1], opJson) ||
        !readUtf8String(env, argv[2], idSeed) ||
        !readOptionalUint64(env, argc, argv, 3U, 0, batchOpIndex)) {
        return nullptr;
    }
    UniqueTimelineHandle handle(nt_tl_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_tl_init(handle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            return makeResultFromTimelineHandle(env, initStatus, handle.get());
        }
    }
    const nt_doc_status_t status = nt_tl_apply_op(
        handle.get(),
        opJson.data(), opJson.size(),
        idSeed.data(), idSeed.size(),
        batchOpIndex);
    return makeResultFromTimelineHandle(env, status, handle.get());
}

napi_value statelessEvaluateTimelineBatch(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3] = {nullptr, nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 3U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "evaluateTimelineBatch(initialJson, opsJson, idSeed) requires 3 arguments");
        return nullptr;
    }
    std::string initialJson;
    std::string opsJson;
    std::string idSeed;
    if (!readUtf8String(env, argv[0], initialJson) ||
        !readUtf8String(env, argv[1], opsJson) ||
        !readUtf8String(env, argv[2], idSeed)) {
        return nullptr;
    }
    UniqueTimelineHandle handle(nt_tl_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_tl_init(handle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            return makeResultFromTimelineHandle(env, initStatus, handle.get());
        }
    }
    const nt_doc_status_t status = nt_tl_apply_batch(
        handle.get(),
        opsJson.data(), opsJson.size(),
        idSeed.data(), idSeed.size());
    return makeResultFromTimelineHandle(env, status, handle.get());
}

napi_value statelessApplyTimelineDelta(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyTimelineDelta(initialJson, deltaJson) requires 2 arguments");
        return nullptr;
    }
    std::string initialJson;
    std::string deltaJson;
    if (!readUtf8String(env, argv[0], initialJson) ||
        !readUtf8String(env, argv[1], deltaJson)) {
        return nullptr;
    }
    UniqueTimelineHandle handle(nt_tl_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_tl_init(handle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            return makeResultFromTimelineHandle(env, initStatus, handle.get());
        }
    }
    const nt_doc_status_t status = nt_tl_apply_delta(
        handle.get(), deltaJson.data(), deltaJson.size());
    return makeResultFromTimelineHandle(env, status, handle.get());
}

napi_value statelessAreTimelineOpsIndependent(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "areTimelineOpsIndependent(opA, opB) requires 2 arguments");
        return nullptr;
    }
    std::string opA;
    std::string opB;
    if (!readUtf8String(env, argv[0], opA) ||
        !readUtf8String(env, argv[1], opB)) {
        return nullptr;
    }
    UniqueTimelineHandle handle(nt_tl_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    const nt_doc_status_t status = nt_tl_are_ops_independent(
        handle.get(), opA.data(), opA.size(), opB.data(), opB.size());
    return makeResultFromTimelineHandle(env, status, handle.get());
}

// ── Phase 5 Extra Document Cores (sketch/image_document, application, jsscript, game, model3d, text-document) ──

napi_value extraHandleApplyOp(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3] = {nullptr, nullptr, nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiExtraHandleBox* box = unwrapExtraBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyOp(opJson, idSeed, batchOpIndex?) requires at least 2 arguments");
        return nullptr;
    }
    std::string opJson;
    std::string idSeed;
    std::uint64_t batchOpIndex = 0;
    if (!readUtf8String(env, argv[0], opJson) ||
        !readUtf8String(env, argv[1], idSeed) ||
        !readOptionalUint64(env, argc, argv, 2U, 0, batchOpIndex)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_extra_apply_op(
        box->handle.get(),
        opJson.data(), opJson.size(),
        idSeed.data(), idSeed.size(),
        batchOpIndex);
    return makeResultFromExtraHandle(env, status, box->handle.get());
}

napi_value extraHandleApplyBatch(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiExtraHandleBox* box = unwrapExtraBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyBatch(opsJson, idSeed) requires 2 arguments");
        return nullptr;
    }
    std::string opsJson;
    std::string idSeed;
    if (!readUtf8String(env, argv[0], opsJson) ||
        !readUtf8String(env, argv[1], idSeed)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_extra_apply_batch(
        box->handle.get(),
        opsJson.data(), opsJson.size(),
        idSeed.data(), idSeed.size());
    return makeResultFromExtraHandle(env, status, box->handle.get());
}

napi_value extraHandleApplyDelta(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiExtraHandleBox* box = unwrapExtraBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    if (argc < 1U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyDelta(deltaJson) requires 1 argument");
        return nullptr;
    }
    std::string deltaJson;
    if (!readUtf8String(env, argv[0], deltaJson)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_extra_apply_delta(
        box->handle.get(), deltaJson.data(), deltaJson.size());
    return makeResultFromExtraHandle(env, status, box->handle.get());
}

napi_value extraHandleGetSnapshot(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, &argc, argv, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiExtraHandleBox* box = unwrapExtraBox(env, thisArg);
    if (box == nullptr || !box->handle) {
        return makeCallResult(env, NT_DOC_ERR_DISPOSED, kDisposedJson);
    }
    std::int32_t indent = 0;
    if (!readInt32OrDefault(env, argc, argv, 0U, 0, indent)) {
        return nullptr;
    }
    const nt_doc_status_t status = nt_extra_get_snapshot(box->handle.get(), indent);
    return makeResultFromExtraHandle(env, status, box->handle.get());
}

napi_value extraHandleIsDisposed(napi_env env, napi_callback_info info) {
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, nullptr, nullptr, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiExtraHandleBox* box = unwrapExtraBox(env, thisArg);
    const bool disposed = (box == nullptr || !box->handle || nt_extra_is_disposed(box->handle.get()) != 0);
    napi_value result = nullptr;
    (void)napi_get_boolean(env, disposed, &result);
    return result;
}

napi_value extraHandleDispose(napi_env env, napi_callback_info info) {
    napi_value thisArg = nullptr;
    if (napi_get_cb_info(env, info, nullptr, nullptr, &thisArg, nullptr) != napi_ok) {
        return nullptr;
    }
    NapiExtraHandleBox* box = unwrapExtraBox(env, thisArg);
    if (box != nullptr && box->handle) {
        box->handle.reset();
    }
    napi_value undef = nullptr;
    (void)napi_get_undefined(env, &undef);
    return undef;
}

napi_value createExtraHandle(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 1U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "createExtraHandle(kind, initialJson?) requires kind");
        return nullptr;
    }
    std::string kind;
    std::string initialJson;
    if (!readUtf8String(env, argv[0], kind) ||
        !readOptionalUtf8String(env, argc, argv, 1U, initialJson)) {
        return nullptr;
    }
    UniqueExtraHandle rawHandle(nt_extra_create(kind.data(), kind.size()));
    if (!rawHandle) {
        napi_throw_error(env, "ERR_INVALID_KIND", "Unsupported extra document kind or allocation failure");
        return nullptr;
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_extra_init(
            rawHandle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            const std::string errMsg(
                nt_extra_last_output_ptr(rawHandle.get()),
                nt_extra_last_output_len(rawHandle.get()));
            napi_throw_error(env, "ERR_INVALID_DOCUMENT", errMsg.c_str());
            return nullptr;
        }
    }

    napi_value jsHandle = nullptr;
    if (napi_create_object(env, &jsHandle) != napi_ok) {
        return nullptr;
    }
    const napi_property_descriptor methods[] = {
        {"applyOp", nullptr, extraHandleApplyOp, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyBatch", nullptr, extraHandleApplyBatch, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyDelta", nullptr, extraHandleApplyDelta, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"getSnapshot", nullptr, extraHandleGetSnapshot, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"isDisposed", nullptr, extraHandleIsDisposed, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"dispose", nullptr, extraHandleDispose, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    if (napi_define_properties(env, jsHandle, sizeof(methods) / sizeof(methods[0]), methods) != napi_ok) {
        return nullptr;
    }

    auto box = std::make_unique<NapiExtraHandleBox>();
    box->handle = std::move(rawHandle);
    if (napi_wrap(env, jsHandle, box.get(), finalizeExtraHandleBox, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    (void)box.release();
    return jsHandle;
}

napi_value statelessEvaluateExtraOp(napi_env env, napi_callback_info info) {
    size_t argc = 5;
    napi_value argv[5] = {nullptr, nullptr, nullptr, nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 4U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "evaluateExtraOp(kind, initialJson, opJson, idSeed, batchOpIndex?) requires at least 4 arguments");
        return nullptr;
    }
    std::string kind;
    std::string initialJson;
    std::string opJson;
    std::string idSeed;
    std::uint64_t batchOpIndex = 0;
    if (!readUtf8String(env, argv[0], kind) ||
        !readUtf8String(env, argv[1], initialJson) ||
        !readUtf8String(env, argv[2], opJson) ||
        !readUtf8String(env, argv[3], idSeed) ||
        !readOptionalUint64(env, argc, argv, 4U, 0, batchOpIndex)) {
        return nullptr;
    }
    UniqueExtraHandle handle(nt_extra_create(kind.data(), kind.size()));
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_INVALID_ARGUMENT, R"({"ok":false,"error":{"code":"invalid_kind","message":"Unsupported extra document kind"}})");
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_extra_init(handle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            return makeResultFromExtraHandle(env, initStatus, handle.get());
        }
    }
    const nt_doc_status_t status = nt_extra_apply_op(
        handle.get(),
        opJson.data(), opJson.size(),
        idSeed.data(), idSeed.size(),
        batchOpIndex);
    return makeResultFromExtraHandle(env, status, handle.get());
}

napi_value statelessEvaluateExtraBatch(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4] = {nullptr, nullptr, nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 4U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "evaluateExtraBatch(kind, initialJson, opsJson, idSeed) requires 4 arguments");
        return nullptr;
    }
    std::string kind;
    std::string initialJson;
    std::string opsJson;
    std::string idSeed;
    if (!readUtf8String(env, argv[0], kind) ||
        !readUtf8String(env, argv[1], initialJson) ||
        !readUtf8String(env, argv[2], opsJson) ||
        !readUtf8String(env, argv[3], idSeed)) {
        return nullptr;
    }
    UniqueExtraHandle handle(nt_extra_create(kind.data(), kind.size()));
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_INVALID_ARGUMENT, R"({"ok":false,"error":{"code":"invalid_kind","message":"Unsupported extra document kind"}})");
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_extra_init(handle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            return makeResultFromExtraHandle(env, initStatus, handle.get());
        }
    }
    const nt_doc_status_t status = nt_extra_apply_batch(
        handle.get(),
        opsJson.data(), opsJson.size(),
        idSeed.data(), idSeed.size());
    return makeResultFromExtraHandle(env, status, handle.get());
}

napi_value statelessApplyExtraDelta(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3] = {nullptr, nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 3U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyExtraDelta(kind, initialJson, deltaJson) requires 3 arguments");
        return nullptr;
    }
    std::string kind;
    std::string initialJson;
    std::string deltaJson;
    if (!readUtf8String(env, argv[0], kind) ||
        !readUtf8String(env, argv[1], initialJson) ||
        !readUtf8String(env, argv[2], deltaJson)) {
        return nullptr;
    }
    UniqueExtraHandle handle(nt_extra_create(kind.data(), kind.size()));
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_INVALID_ARGUMENT, R"({"ok":false,"error":{"code":"invalid_kind","message":"Unsupported extra document kind"}})");
    }
    if (!initialJson.empty()) {
        const nt_doc_status_t initStatus = nt_extra_init(handle.get(), initialJson.data(), initialJson.size());
        if (initStatus != NT_DOC_OK) {
            return makeResultFromExtraHandle(env, initStatus, handle.get());
        }
    }
    const nt_doc_status_t status = nt_extra_apply_delta(
        handle.get(), deltaJson.data(), deltaJson.size());
    return makeResultFromExtraHandle(env, status, handle.get());
}

napi_value statelessApplyJsonPatch(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyJsonPatch(docJson, patchJson) requires 2 arguments");
        return nullptr;
    }
    std::string docJson;
    std::string patchJson;
    if (!readUtf8String(env, argv[0], docJson) ||
        !readUtf8String(env, argv[1], patchJson)) {
        return nullptr;
    }
    UniqueExtraHandle handle(nt_extra_create("application", 11));
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    const nt_doc_status_t status = nt_extra_apply_json_patch(
        handle.get(), docJson.data(), docJson.size(), patchJson.data(), patchJson.size());
    return makeResultFromExtraHandle(env, status, handle.get());
}

napi_value statelessComputeJsonPatch(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "computeJsonPatch(beforeJson, afterJson) requires 2 arguments");
        return nullptr;
    }
    std::string beforeJson;
    std::string afterJson;
    if (!readUtf8String(env, argv[0], beforeJson) ||
        !readUtf8String(env, argv[1], afterJson)) {
        return nullptr;
    }
    UniqueExtraHandle handle(nt_extra_create("application", 11));
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    const nt_doc_status_t status = nt_extra_compute_json_patch(
        handle.get(), beforeJson.data(), beforeJson.size(), afterJson.data(), afterJson.size());
    return makeResultFromExtraHandle(env, status, handle.get());
}

napi_value statelessApplyUnifiedDiff(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "applyUnifiedDiff(beforeText, diffText) requires 2 arguments");
        return nullptr;
    }
    std::string beforeText;
    std::string diffText;
    if (!readUtf8String(env, argv[0], beforeText) ||
        !readUtf8String(env, argv[1], diffText)) {
        return nullptr;
    }
    UniqueExtraHandle handle(nt_extra_create("text-document", 13));
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    const nt_doc_status_t status = nt_extra_apply_unified_diff(
        handle.get(), beforeText.data(), beforeText.size(), diffText.data(), diffText.size());
    return makeResultFromExtraHandle(env, status, handle.get());
}

napi_value statelessComputeUnifiedDiff(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3] = {nullptr, nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 2U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "computeUnifiedDiff(beforeText, afterText, contextLines?) requires at least 2 arguments");
        return nullptr;
    }
    std::string beforeText;
    std::string afterText;
    std::int32_t contextLines = 3;
    if (!readUtf8String(env, argv[0], beforeText) ||
        !readUtf8String(env, argv[1], afterText) ||
        !readInt32OrDefault(env, argc, argv, 2U, 3, contextLines)) {
        return nullptr;
    }
    UniqueExtraHandle handle(nt_extra_create("text-document", 13));
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    const nt_doc_status_t status = nt_extra_compute_unified_diff(
        handle.get(), beforeText.data(), beforeText.size(), afterText.data(), afterText.size(), contextLines);
    return makeResultFromExtraHandle(env, status, handle.get());
}

napi_value statelessInvertUnifiedDiff(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) {
        return nullptr;
    }
    if (argc < 1U) {
        napi_throw_type_error(env, "ERR_MISSING_ARGS", "invertUnifiedDiff(diffText) requires 1 argument");
        return nullptr;
    }
    std::string diffText;
    if (!readUtf8String(env, argv[0], diffText)) {
        return nullptr;
    }
    UniqueExtraHandle handle(nt_extra_create("text-document", 13));
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, kOomJson);
    }
    const nt_doc_status_t status = nt_extra_invert_unified_diff(
        handle.get(), diffText.data(), diffText.size());
    return makeResultFromExtraHandle(env, status, handle.get());
}

napi_value initAddon(napi_env env, napi_value exports) {
    napi_value abiVersionVal = nullptr;
    napi_value backendVal = nullptr;
    if (napi_create_int32(env, NAPI_VERSION, &abiVersionVal) != napi_ok ||
        napi_create_string_utf8(env, "napi", 4, &backendVal) != napi_ok) {
        return nullptr;
    }
    const napi_property_descriptor props[] = {
        {"abiVersion", nullptr, nullptr, nullptr, nullptr, abiVersionVal, napi_enumerable, nullptr},
        {"backend", nullptr, nullptr, nullptr, nullptr, backendVal, napi_enumerable, nullptr},
        {"createHandle", nullptr, createHandle, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"formatJson", nullptr, statelessFormatJson, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"jsNumber", nullptr, statelessJsNumber, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"mintId", nullptr, statelessMintId, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyOpStateless", nullptr, statelessApplyOp, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"createWorkflowHandle", nullptr, createWorkflowHandle, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"evaluateWorkflowOp", nullptr, statelessEvaluateWorkflowOp, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"evaluateWorkflowBatch", nullptr, statelessEvaluateWorkflowBatch, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyWorkflowDelta", nullptr, statelessApplyWorkflowDelta, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"analyzeCode", nullptr, statelessAnalyzeCode, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"createScriptHandle", nullptr, createScriptHandle, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"evaluateScriptOp", nullptr, statelessEvaluateScriptOp, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"evaluateScriptBatch", nullptr, statelessEvaluateScriptBatch, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyScriptDelta", nullptr, statelessApplyScriptDelta, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"createStoryboardHandle", nullptr, createStoryboardHandle, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"evaluateStoryboardOp", nullptr, statelessEvaluateStoryboardOp, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"evaluateStoryboardBatch", nullptr, statelessEvaluateStoryboardBatch, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyStoryboardDelta", nullptr, statelessApplyStoryboardDelta, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"createTimelineHandle", nullptr, createTimelineHandle, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"evaluateTimelineOp", nullptr, statelessEvaluateTimelineOp, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"evaluateTimelineBatch", nullptr, statelessEvaluateTimelineBatch, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyTimelineDelta", nullptr, statelessApplyTimelineDelta, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"areTimelineOpsIndependent", nullptr, statelessAreTimelineOpsIndependent, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"createExtraHandle", nullptr, createExtraHandle, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"evaluateExtraOp", nullptr, statelessEvaluateExtraOp, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"evaluateExtraBatch", nullptr, statelessEvaluateExtraBatch, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyExtraDelta", nullptr, statelessApplyExtraDelta, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyJsonPatch", nullptr, statelessApplyJsonPatch, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"computeJsonPatch", nullptr, statelessComputeJsonPatch, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"applyUnifiedDiff", nullptr, statelessApplyUnifiedDiff, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"computeUnifiedDiff", nullptr, statelessComputeUnifiedDiff, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"invertUnifiedDiff", nullptr, statelessInvertUnifiedDiff, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    if (napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props) != napi_ok) {
        return nullptr;
    }
    return exports;
}

} // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, initAddon)
