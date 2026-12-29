#include "common/save_json.h"
#include "extras/extras_c_abi.h"

#include <clocale>
#include <cstdint>
#include <iostream>
#include <memory>
#include <string>
#include <string_view>

namespace {

namespace savejson = nodetool::document_cores::savejson;

struct ExtraHandleDeleter {
    void operator()(nt_extra_handle_t* handle) const noexcept {
        nt_extra_destroy(handle);
    }
};

using UniqueExtraHandle = std::unique_ptr<nt_extra_handle_t, ExtraHandleDeleter>;

savejson::Ordered runCommand(UniqueExtraHandle& handle, const savejson::Ordered& cmd) {
    const std::string action = cmd.value("action", std::string{});
    nt_doc_status_t status = NT_DOC_ERR_INVALID_ARGUMENT;

    if (action == "create") {
        const std::string kind = cmd.value("kind", std::string{});
        handle.reset(nt_extra_create(kind.data(), kind.size()));
        savejson::Ordered out = savejson::Ordered::object();
        if (!handle) {
            out["status"] = static_cast<int>(NT_DOC_ERR_INVALID_ARGUMENT);
            out["json"] = R"({"ok":false,"error":{"code":"invalid_kind","message":"Unsupported extra kind"}})";
            return out;
        }
        const std::string initialJson = cmd.value("initialJson", std::string{});
        if (!initialJson.empty()) {
            status = nt_extra_init(handle.get(), initialJson.data(), initialJson.size());
        } else {
            status = NT_DOC_OK;
        }
        const std::string_view jsonOut(nt_extra_last_output_ptr(handle.get()), nt_extra_last_output_len(handle.get()));
        out["status"] = static_cast<int>(status);
        out["json"] = std::string(jsonOut);
        return out;
    }

    if (action == "setLocale") {
        const std::string loc = cmd.value("locale", std::string{"C"});
        const char* applied = std::setlocale(LC_NUMERIC, loc.c_str());
        savejson::Ordered out = savejson::Ordered::object();
        out["status"] = static_cast<int>(NT_DOC_OK);
        out["applied"] = applied != nullptr ? std::string(applied) : std::string{};
        return out;
    }

    if (action == "dispose") {
        nt_extra_dispose(handle.get());
        savejson::Ordered out = savejson::Ordered::object();
        out["status"] = static_cast<int>(NT_DOC_OK);
        out["json"] = R"({"ok":true})";
        out["disposed"] = nt_extra_is_disposed(handle.get()) != 0;
        return out;
    }

    if (action == "init") {
        const std::string initialJson = cmd.value("initialJson", std::string{});
        status = nt_extra_init(handle.get(), initialJson.data(), initialJson.size());
    } else if (action == "applyOp") {
        const std::string opJson = cmd.value("opJson", std::string{});
        const std::string idSeed = cmd.value("idSeed", std::string{});
        const auto batchOpIndex = cmd.value("batchOpIndex", static_cast<std::uint64_t>(0));
        status = nt_extra_apply_op(
            handle.get(),
            opJson.data(), opJson.size(),
            idSeed.data(), idSeed.size(),
            batchOpIndex);
    } else if (action == "applyBatch") {
        const std::string opsJson = cmd.value("opsJson", std::string{});
        const std::string idSeed = cmd.value("idSeed", std::string{});
        status = nt_extra_apply_batch(
            handle.get(),
            opsJson.data(), opsJson.size(),
            idSeed.data(), idSeed.size());
    } else if (action == "applyDelta") {
        const std::string deltaJson = cmd.value("deltaJson", std::string{});
        status = nt_extra_apply_delta(handle.get(), deltaJson.data(), deltaJson.size());
    } else if (action == "getSnapshot") {
        const int indent = cmd.value("indent", 0);
        status = nt_extra_get_snapshot(handle.get(), indent);
    } else if (action == "applyJsonPatch") {
        const std::string docJson = cmd.value("docJson", std::string{});
        const std::string patchJson = cmd.value("patchJson", std::string{});
        status = nt_extra_apply_json_patch(
            handle.get(),
            docJson.data(), docJson.size(),
            patchJson.data(), patchJson.size());
    } else if (action == "computeJsonPatch") {
        const std::string beforeJson = cmd.value("beforeJson", std::string{});
        const std::string afterJson = cmd.value("afterJson", std::string{});
        status = nt_extra_compute_json_patch(
            handle.get(),
            beforeJson.data(), beforeJson.size(),
            afterJson.data(), afterJson.size());
    } else if (action == "applyUnifiedDiff") {
        const std::string beforeText = cmd.value("beforeText", std::string{});
        const std::string diffText = cmd.value("diffText", std::string{});
        status = nt_extra_apply_unified_diff(
            handle.get(),
            beforeText.data(), beforeText.size(),
            diffText.data(), diffText.size());
    } else if (action == "computeUnifiedDiff") {
        const std::string beforeText = cmd.value("beforeText", std::string{});
        const std::string afterText = cmd.value("afterText", std::string{});
        const int contextLines = cmd.value("contextLines", 3);
        status = nt_extra_compute_unified_diff(
            handle.get(),
            beforeText.data(), beforeText.size(),
            afterText.data(), afterText.size(),
            contextLines);
    } else if (action == "invertUnifiedDiff") {
        const std::string diffText = cmd.value("diffText", std::string{});
        status = nt_extra_invert_unified_diff(handle.get(), diffText.data(), diffText.size());
    } else {
        savejson::Ordered errEnv = savejson::Ordered::object();
        errEnv["ok"] = false;
        savejson::Ordered errObj = savejson::Ordered::object();
        errObj["code"] = "unknown_command";
        errObj["message"] = "Unknown CLI command: " + action;
        errEnv["error"] = std::move(errObj);
        savejson::Ordered out = savejson::Ordered::object();
        out["status"] = static_cast<int>(NT_DOC_ERR_INVALID_ARGUMENT);
        out["json"] = savejson::stringify(errEnv, 0);
        return out;
    }

    const std::string_view jsonOut(nt_extra_last_output_ptr(handle.get()), nt_extra_last_output_len(handle.get()));
    savejson::Ordered out = savejson::Ordered::object();
    out["status"] = static_cast<int>(status);
    out["json"] = std::string(jsonOut);
    return out;
}

} // namespace

// Reads a JSON array of extra-core commands from stdin and prints a JSON array
// of {status, json} results to stdout for three-target equivalence tests.
int main() {
    std::string input((std::istreambuf_iterator<char>(std::cin)), std::istreambuf_iterator<char>());
    const auto commands = savejson::Ordered::parse(input);
    if (!commands.is_array()) {
        std::cerr << "Expected JSON array of commands on stdin\n";
        return 2;
    }

    UniqueExtraHandle handle(nt_extra_create("text-document", 13));
    if (!handle) {
        std::cerr << "Failed to create initial extra handle\n";
        return 1;
    }

    savejson::Ordered results = savejson::Ordered::array();
    for (const auto& cmd : commands) {
        results.push_back(runCommand(handle, cmd));
    }
    std::cout << savejson::stringify(results, 0) << '\n';
    return 0;
}
