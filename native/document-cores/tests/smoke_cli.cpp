#include "common/c_abi.h"
#include "common/save_json.h"

#include <clocale>
#include <cstdint>
#include <iostream>
#include <limits>
#include <string>
#include <string_view>

namespace {

namespace savejson = nodetool::document_cores::savejson;

savejson::Ordered runCommand(nt_doc_handle_t* handle, const savejson::Ordered& cmd) {
    const std::string action = cmd.value("action", std::string{});
    nt_doc_status_t status = NT_DOC_ERR_INVALID_ARGUMENT;

    if (action == "init") {
        const std::string initialJson = cmd.value("initialJson", std::string{});
        status = nt_doc_smoke_init(handle, initialJson.data(), initialJson.size());
    } else if (action == "applyOp") {
        const std::string opJson = cmd.value("opJson", std::string{});
        const std::string idSeed = cmd.value("idSeed", std::string{});
        const auto batchOpIndex = cmd.value("batchOpIndex", static_cast<std::uint64_t>(0));
        status = nt_doc_smoke_apply_op(
            handle, opJson.data(), opJson.size(), idSeed.data(), idSeed.size(), batchOpIndex);
    } else if (action == "getSnapshot") {
        const int indent = cmd.value("indent", 0);
        status = nt_doc_smoke_get_snapshot(handle, indent);
    } else if (action == "mintId") {
        const std::string idSeed = cmd.value("idSeed", std::string{});
        const auto batchOpIndex = cmd.value("batchOpIndex", static_cast<std::uint64_t>(0));
        const auto mintOrdinal = cmd.value("mintOrdinal", static_cast<std::uint64_t>(0));
        status = nt_doc_smoke_mint_id(handle, idSeed.data(), idSeed.size(), batchOpIndex, mintOrdinal);
    } else if (action == "formatJson") {
        const std::string jsonText = cmd.value("jsonText", std::string{});
        const int indent = cmd.value("indent", 0);
        status = nt_doc_smoke_format_json(handle, jsonText.data(), jsonText.size(), indent);
    } else if (action == "jsNumber") {
        double value = 0.0;
        if (cmd.contains("special") && cmd["special"].is_string()) {
            const std::string sp = cmd["special"].get<std::string>();
            if (sp == "NaN") {
                value = std::numeric_limits<double>::quiet_NaN();
            } else if (sp == "Infinity") {
                value = std::numeric_limits<double>::infinity();
            } else if (sp == "-Infinity") {
                value = -std::numeric_limits<double>::infinity();
            } else if (sp == "-0") {
                value = -0.0;
            }
        } else {
            value = cmd.value("value", 0.0);
        }
        status = nt_doc_smoke_js_number(handle, value);
    } else if (action == "dispose") {
        nt_doc_dispose(handle);
        savejson::Ordered out = savejson::Ordered::object();
        out["status"] = static_cast<int>(NT_DOC_OK);
        out["json"] = R"({"ok":true})";
        out["disposed"] = nt_doc_is_disposed(handle) != 0;
        return out;
    } else if (action == "setLocale") {
        const std::string loc = cmd.value("locale", std::string{"C"});
        const char* applied = std::setlocale(LC_NUMERIC, loc.c_str());
        savejson::Ordered out = savejson::Ordered::object();
        out["status"] = static_cast<int>(NT_DOC_OK);
        out["applied"] = applied != nullptr ? std::string(applied) : std::string{};
        return out;
    } else {
        savejson::Ordered errObj = savejson::Ordered::object();
        errObj["code"] = "unknown_action";
        errObj["message"] = "Unknown action: " + savejson::sanitizeUtf8(action);
        savejson::Ordered env = savejson::Ordered::object();
        env["ok"] = false;
        env["error"] = std::move(errObj);

        savejson::Ordered out = savejson::Ordered::object();
        out["status"] = static_cast<int>(NT_DOC_ERR_INVALID_ARGUMENT);
        out["json"] = savejson::stringify(env, 0);
        return out;
    }

    const std::string_view jsonOut(nt_doc_last_output_ptr(handle), nt_doc_last_output_len(handle));
    savejson::Ordered out = savejson::Ordered::object();
    out["status"] = static_cast<int>(status);
    out["json"] = std::string(jsonOut);
    return out;
}

} // namespace

// Reads a JSON array of smoke commands from stdin and prints a JSON array of
// {status, json} results to stdout for cross-target equivalence tests.
int main() {
    std::string input((std::istreambuf_iterator<char>(std::cin)), std::istreambuf_iterator<char>());
    savejson::Ordered commands;
    std::string parseErr;
    if (!savejson::parseStrict(input, commands, parseErr) || !commands.is_array()) {
        std::cerr << "Expected JSON array of commands on stdin\n";
        return 2;
    }

    auto handle = nodetool::document_cores::makeNtDocHandle();
    if (!handle) {
        std::cerr << "Failed to create handle\n";
        return 1;
    }

    savejson::Ordered results = savejson::Ordered::array();
    for (const auto& cmd : commands) {
        results.push_back(runCommand(handle.get(), cmd));
    }
    std::cout << savejson::stringify(results, 0) << '\n';
    return 0;
}
