#include "common/save_json.h"
#include "timeline/timeline_c_abi.h"

#include <clocale>
#include <cstdint>
#include <iostream>
#include <memory>
#include <string>
#include <string_view>

namespace {

namespace savejson = nodetool::document_cores::savejson;

struct TimelineHandleDeleter {
    void operator()(nt_tl_handle_t* handle) const noexcept {
        nt_tl_destroy(handle);
    }
};

using UniqueTimelineHandle = std::unique_ptr<nt_tl_handle_t, TimelineHandleDeleter>;

savejson::Ordered runCommand(nt_tl_handle_t* handle, const savejson::Ordered& cmd) {
    const std::string action = cmd.value("action", std::string{});
    nt_doc_status_t status = NT_DOC_ERR_INVALID_ARGUMENT;

    if (action == "init") {
        const std::string initialJson = cmd.value("initialJson", std::string{});
        status = nt_tl_init(handle, initialJson.data(), initialJson.size());
    } else if (action == "applyOp") {
        const std::string opJson = cmd.value("opJson", std::string{});
        const std::string idSeed = cmd.value("idSeed", std::string{});
        const auto batchOpIndex = cmd.value("batchOpIndex", static_cast<std::uint64_t>(0));
        status = nt_tl_apply_op(
            handle,
            opJson.data(), opJson.size(),
            idSeed.data(), idSeed.size(),
            batchOpIndex);
    } else if (action == "applyBatch") {
        const std::string opsJson = cmd.value("opsJson", std::string{});
        const std::string idSeed = cmd.value("idSeed", std::string{});
        status = nt_tl_apply_batch(
            handle,
            opsJson.data(), opsJson.size(),
            idSeed.data(), idSeed.size());
    } else if (action == "applyDelta") {
        const std::string deltaJson = cmd.value("deltaJson", std::string{});
        status = nt_tl_apply_delta(handle, deltaJson.data(), deltaJson.size());
    } else if (action == "getSnapshot") {
        const int indent = cmd.value("indent", 0);
        status = nt_tl_get_snapshot(handle, indent);
    } else if (action == "areIndependent") {
        const std::string opA = cmd.value("opA", std::string{});
        const std::string opB = cmd.value("opB", std::string{});
        status = nt_tl_are_ops_independent(
            handle,
            opA.data(), opA.size(),
            opB.data(), opB.size());
    } else if (action == "dispose") {
        nt_tl_dispose(handle);
        savejson::Ordered out = savejson::Ordered::object();
        out["status"] = static_cast<int>(NT_DOC_OK);
        out["json"] = R"({"ok":true})";
        out["disposed"] = nt_tl_is_disposed(handle) != 0;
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
        savejson::Ordered detail = savejson::Ordered::object();
        detail["code"] = "unknown_command";
        detail["message"] = "Unknown CLI action: " + action;
        err["error"] = std::move(detail);
        savejson::Ordered out = savejson::Ordered::object();
        out["status"] = static_cast<int>(NT_DOC_ERR_INVALID_ARGUMENT);
        out["json"] = savejson::stringify(err, 0);
        return out;
    }

    const std::string_view jsonOut(nt_tl_last_output_ptr(handle), nt_tl_last_output_len(handle));
    savejson::Ordered out = savejson::Ordered::object();
    out["status"] = static_cast<int>(status);
    out["json"] = std::string(jsonOut);
    return out;
}

} // namespace

// Reads a JSON array of timeline commands from stdin and prints a JSON array of
// {status, json} results to stdout for cross-target equivalence tests.
int main() {
    std::string input((std::istreambuf_iterator<char>(std::cin)), std::istreambuf_iterator<char>());
    const auto commands = savejson::Ordered::parse(input);
    if (!commands.is_array()) {
        std::cerr << "Expected JSON array of commands on stdin\n";
        return 2;
    }

    UniqueTimelineHandle handle(nt_tl_create());
    if (!handle) {
        std::cerr << "Failed to create timeline handle\n";
        return 1;
    }

    savejson::Ordered results = savejson::Ordered::array();
    for (const auto& cmd : commands) {
        results.push_back(runCommand(handle.get(), cmd));
    }
    std::cout << savejson::stringify(results, 0) << '\n';
    return 0;
}
