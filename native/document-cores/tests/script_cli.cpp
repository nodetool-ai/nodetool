#include "common/save_json.h"
#include "script/script_c_abi.h"

#include <clocale>
#include <cstdint>
#include <iostream>
#include <memory>
#include <string>
#include <string_view>

namespace {

namespace savejson = nodetool::document_cores::savejson;
using nodetool::document_cores::script::makeNtScriptHandle;

savejson::Ordered runCommand(nt_script_handle_t* handle, const savejson::Ordered& cmd) {
    const std::string action = cmd.value("action", std::string{});
    nt_doc_status_t status = NT_DOC_ERR_INVALID_ARGUMENT;

    if (action == "init") {
        const std::string initialJson = cmd.value("initialJson", std::string{});
        status = nt_script_init(handle, initialJson.data(), initialJson.size());
    } else if (action == "applyOp") {
        const std::string opJson = cmd.value("opJson", std::string{});
        const std::string idSeed = cmd.value("idSeed", std::string{});
        const auto batchOpIndex = cmd.value("batchOpIndex", static_cast<std::uint64_t>(0));
        status = nt_script_apply_op(
            handle,
            opJson.data(), opJson.size(),
            idSeed.data(), idSeed.size(),
            batchOpIndex);
    } else if (action == "applyOpCompact") {
        const std::string opJson = cmd.value("opJson", std::string{});
        const std::string idSeed = cmd.value("idSeed", std::string{});
        const auto batchOpIndex = cmd.value("batchOpIndex", static_cast<std::uint64_t>(0));
        status = nt_script_apply_op_compact(
            handle,
            opJson.data(), opJson.size(),
            idSeed.data(), idSeed.size(),
            batchOpIndex);
    } else if (action == "applyBatch") {
        const std::string opsJson = cmd.value("opsJson", std::string{});
        const std::string idSeed = cmd.value("idSeed", std::string{});
        status = nt_script_apply_batch(
            handle,
            opsJson.data(), opsJson.size(),
            idSeed.data(), idSeed.size());
    } else if (action == "applyBatchCompact") {
        const std::string opsJson = cmd.value("opsJson", std::string{});
        const std::string idSeed = cmd.value("idSeed", std::string{});
        status = nt_script_apply_batch_compact(
            handle,
            opsJson.data(), opsJson.size(),
            idSeed.data(), idSeed.size());
    } else if (action == "applyDelta") {
        const std::string deltaJson = cmd.value("deltaJson", std::string{});
        status = nt_script_apply_delta(handle, deltaJson.data(), deltaJson.size());
    } else if (action == "applyDeltaCompact") {
        const std::string deltaJson = cmd.value("deltaJson", std::string{});
        status = nt_script_apply_delta_compact(handle, deltaJson.data(), deltaJson.size());
    } else if (action == "getSnapshot") {
        const int indent = cmd.value("indent", 0);
        status = nt_script_get_snapshot(handle, indent);
    } else if (action == "dispose") {
        nt_script_dispose(handle);
        savejson::Ordered out = savejson::Ordered::object();
        out["status"] = static_cast<int>(NT_DOC_OK);
        out["json"] = R"({"ok":true})";
        out["disposed"] = nt_script_is_disposed(handle) != 0;
        return out;
    } else if (action == "setLocale") {
        const std::string loc = cmd.value("locale", std::string{"C"});
        const char* applied = std::setlocale(LC_NUMERIC, loc.c_str());
        savejson::Ordered out = savejson::Ordered::object();
        out["status"] = static_cast<int>(NT_DOC_OK);
        out["applied"] = applied != nullptr ? std::string(applied) : std::string{};
        return out;
    } else {
        savejson::Ordered err = savejson::Ordered::object();
        err["ok"] = false;
        savejson::Ordered details = savejson::Ordered::object();
        details["code"] = "unknown_action";
        details["message"] = "Unknown script CLI action: " + savejson::sanitizeUtf8(action);
        err["error"] = std::move(details);
        savejson::Ordered out = savejson::Ordered::object();
        out["status"] = static_cast<int>(NT_DOC_ERR_INVALID_ARGUMENT);
        out["json"] = savejson::stringify(err, 0);
        return out;
    }

    const std::string_view jsonOut(nt_script_last_output_ptr(handle), nt_script_last_output_len(handle));
    savejson::Ordered out = savejson::Ordered::object();
    out["status"] = static_cast<int>(status);
    out["json"] = std::string(jsonOut);
    return out;
}

} // namespace

// Reads a JSON array of script commands from stdin and prints a JSON array of
// {status, json} results to stdout for cross-target equivalence tests.
int main() {
    std::string input((std::istreambuf_iterator<char>(std::cin)), std::istreambuf_iterator<char>());
    savejson::Ordered commands;
    std::string parseErr;
    if (!savejson::parseStrict(input, commands, parseErr) || !commands.is_array()) {
        std::cerr << "Expected JSON array of commands on stdin\n";
        return 2;
    }

    auto handle = makeNtScriptHandle();
    if (!handle) {
        std::cerr << "Failed to create script handle\n";
        return 1;
    }

    savejson::Ordered results = savejson::Ordered::array();
    for (const auto& cmd : commands) {
        results.push_back(runCommand(handle.get(), cmd));
    }
    std::cout << savejson::stringify(results, 0) << '\n';
    return 0;
}
