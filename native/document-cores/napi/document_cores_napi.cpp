#define NAPI_VERSION 8
#include <node_api.h>

#include "common/c_abi.h"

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

using UniqueDocHandle = std::unique_ptr<nt_doc_handle_t, DocHandleDeleter>;

// Owned by the JS handle wrapper via napi_wrap and reclaimed by finalizeHandleBox.
// Thread affinity: Node-API JavaScript main/worker isolate thread only.
struct NapiHandleBox {
    UniqueDocHandle handle;
};

constexpr std::string_view kDisposedJson =
    R"({"ok":false,"error":{"code":"handle_disposed","message":"Document handle has been disposed"}})";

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

void finalizeHandleBox(napi_env /*env*/, void* finalizeData, void* /*finalizeHint*/) {
    std::unique_ptr<NapiHandleBox> owned(static_cast<NapiHandleBox*>(finalizeData));
}

NapiHandleBox* unwrapBox(napi_env env, napi_value thisArg) {
    void* raw = nullptr;
    if (napi_unwrap(env, thisArg, &raw) != napi_ok) {
        return nullptr;
    }
    return static_cast<NapiHandleBox*>(raw);
}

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
    if (!readUtf8String(env, argv[0], opJson) || !readUtf8String(env, argv[1], idSeed)) {
        return nullptr;
    }
    std::uint64_t batchOpIndex = 0;
    if (argc >= 3U) {
        napi_valuetype type = napi_undefined;
        if (napi_typeof(env, argv[2], &type) == napi_ok && type != napi_undefined && type != napi_null) {
            if (!readNonNegativeUint64(env, argv[2], batchOpIndex)) {
                return nullptr;
            }
        }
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
        // Idempotent release of C++ handle state and memory immediately on dispose().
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
    bool hasInitialJson = false;
    if (argc >= 1U) {
        napi_valuetype type = napi_undefined;
        if (napi_typeof(env, argv[0], &type) != napi_ok) {
            return nullptr;
        }
        if (type != napi_undefined && type != napi_null) {
            if (!readUtf8String(env, argv[0], initialJson)) {
                return nullptr;
            }
            hasInitialJson = true;
        }
    }

    UniqueDocHandle rawHandle(nt_doc_create());
    if (!rawHandle) {
        napi_throw_error(env, "ERR_OUT_OF_MEMORY", "Failed to allocate native document handle");
        return nullptr;
    }
    if (hasInitialJson) {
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
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, R"({"ok":false,"error":{"code":"out_of_memory","message":"Allocation failed"}})");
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
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, R"({"ok":false,"error":{"code":"out_of_memory","message":"Allocation failed"}})");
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
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, R"({"ok":false,"error":{"code":"out_of_memory","message":"Allocation failed"}})");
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
    if (!readUtf8String(env, argv[0], initialJson) ||
        !readUtf8String(env, argv[1], opJson) ||
        !readUtf8String(env, argv[2], idSeed)) {
        return nullptr;
    }
    std::uint64_t batchOpIndex = 0;
    if (argc >= 4U) {
        napi_valuetype type = napi_undefined;
        if (napi_typeof(env, argv[3], &type) == napi_ok && type != napi_undefined && type != napi_null) {
            if (!readNonNegativeUint64(env, argv[3], batchOpIndex)) {
                return nullptr;
            }
        }
    }
    UniqueDocHandle handle(nt_doc_create());
    if (!handle) {
        return makeCallResult(env, NT_DOC_ERR_OUT_OF_MEMORY, R"({"ok":false,"error":{"code":"out_of_memory","message":"Allocation failed"}})");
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
    };
    if (napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props) != napi_ok) {
        return nullptr;
    }
    return exports;
}

} // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, initAddon)
