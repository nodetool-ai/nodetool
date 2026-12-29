#include "common/save_json.h"
#include "workflow/workflow_c_abi.h"

#include <clocale>
#include <cstdint>
#include <iostream>
#include <memory>
#include <string>
#include <string_view>

namespace {

namespace savejson = nodetool::document_cores::savejson;

using nodetool::document_cores::workflow::UniqueNtWorkflowHandle;
using nodetool::document_cores::workflow::makeNtWorkflowHandle;

savejson::Ordered runCommand(nt_wf_handle_t* handle, const savejson::Ordered& cmd) {
    const std::string action = cmd.value("action", std::string{});
    nt_doc_status_t status = NT_DOC_ERR_INVALID_ARGUMENT;

    if (action == "init") {
        const std::string initialJson = cmd.value("initialJson", std::string{});
        status = nt_wf_init(handle, initialJson.data(), initialJson.size());
    } else if (action == "applyOp") {
        const std::string opJson = cmd.value("opJson", std::string{});
        const std::string idSeed = cmd.value("idSeed", std::string{});
        const auto batchOpIndex = cmd.value("batchOpIndex", static_cast<std::uint64_t>(0));
        const std::string contractsJson = cmd.value("contractsJson", std::string{});
        status = nt_wf_apply_op(
            handle,
            opJson.data(), opJson.size(),
            idSeed.data(), idSeed.size(),
            batchOpIndex,
            contractsJson.data(), contractsJson.size());
    } else if (action == "applyBatch") {
        const std::string opsJson = cmd.value("opsJson", std::string{});
        const std::string idSeed = cmd.value("idSeed", std::string{});
        const std::string contractsJson = cmd.value("contractsJson", std::string{});
        status = nt_wf_apply_batch(
            handle,
            opsJson.data(), opsJson.size(),
            idSeed.data(), idSeed.size(),
            contractsJson.data(), contractsJson.size());
    } else if (action == "applyDelta") {
        const std::string deltaJson = cmd.value("deltaJson", std::string{});
        status = nt_wf_apply_delta(handle, deltaJson.data(), deltaJson.size());
    } else if (action == "getSnapshot") {
        const int indent = cmd.value("indent", 0);
        status = nt_wf_get_snapshot(handle, indent);
    } else if (action == "analyzeCode") {
        const std::string code = cmd.value("code", std::string{});
        status = nt_wf_analyze_code(handle, code.data(), code.size());
    } else if (action == "dispose") {
        nt_wf_dispose(handle);
        savejson::Ordered out = savejson::Ordered::object();
        out["status"] = static_cast<int>(NT_DOC_OK);
        out["json"] = R"({"ok":true})";
        out["disposed"] = nt_wf_is_disposed(handle) != 0;
        return out;
    } else if (action == "setLocale") {
        const std::string loc = cmd.value("locale", std::string{"C"});
        const char* applied = std::setlocale(LC_NUMERIC, loc.c_str());
        savejson::Ordered out = savejson::Ordered::object();
        out["status"] = static_cast<int>(NT_DOC_OK);
        out["applied"] = applied != nullptr ? std::string(applied) : std::string{};
        return out;
    } else {
        // Return a fresh structured error immediately instead of leaking stale handle output (ASTRA-DOC-CPP-166).
        savejson::Ordered errEnv = savejson::Ordered::object();
        errEnv["ok"] = false;
        savejson::Ordered err = savejson::Ordered::object();
        err["code"] = "unknown_action";
        err["message"] = "Unknown command action: " + savejson::sanitizeUtf8(action);
        errEnv["error"] = std::move(err);
        savejson::Ordered out = savejson::Ordered::object();
        out["status"] = static_cast<int>(NT_DOC_ERR_INVALID_ARGUMENT);
        out["json"] = savejson::stringify(errEnv, 0);
        return out;
    }

    const std::string_view jsonOut(nt_wf_last_output_ptr(handle), nt_wf_last_output_len(handle));
    savejson::Ordered out = savejson::Ordered::object();
    out["status"] = static_cast<int>(status);
    out["json"] = std::string(jsonOut);
    return out;
}

} // namespace

// Reads a JSON array of workflow commands from stdin and prints a JSON array of
// {status, json} results to stdout for cross-target equivalence tests.
int main() {
    std::string input((std::istreambuf_iterator<char>(std::cin)), std::istreambuf_iterator<char>());
    savejson::Ordered commands;
    std::string parseErr;
    if (!savejson::parseStrict(input, commands, parseErr, savejson::kMaxJsonDepth) || !commands.is_array()) {
        std::cerr << "Expected JSON array of commands on stdin\n";
        return 2;
    }

    UniqueNtWorkflowHandle handle = makeNtWorkflowHandle();
    if (!handle) {
        std::cerr << "Failed to create workflow handle\n";
        return 1;
    }

    savejson::Ordered results = savejson::Ordered::array();
    for (const auto& cmd : commands) {
        results.push_back(runCommand(handle.get(), cmd));
    }
    std::cout << savejson::stringify(results, 0) << '\n';
    return 0;
}
