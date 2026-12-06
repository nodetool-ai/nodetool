#include <nodetool/protocol/generated/application_validators.h>
#include <nodetool/protocol/generated/assets_validators.h>
#include <nodetool/protocol/generated/jobs_validators.h>
#include <nodetool/protocol/generated/jsscript_validators.h>
#include <nodetool/protocol/generated/messages_validators.h>
#include <nodetool/protocol/generated/projects_validators.h>
#include <nodetool/protocol/generated/scripts_validators.h>
#include <nodetool/protocol/generated/sketch_validators.h>
#include <nodetool/protocol/generated/storyboards_validators.h>
#include <nodetool/protocol/generated/threads_validators.h>
#include <nodetool/protocol/generated/timeline_validators.h>
#include <nodetool/protocol/generated/workflows_validators.h>
#include <nodetool/protocol/refs.h>
#include <nodetool/protocol/validation.h>

#include <cstdio>
#include <cstdlib>
#include <exception>
#include <iostream>
#include <string>

namespace {

using nodetool::protocol::JsValue;
using nodetool::protocol::ValidationResult;

std::optional<ValidationResult> dispatchValidate(const std::string& mod, const std::string& name, const JsValue& val) {
    using namespace nodetool::protocol;
    if (mod == "assets") {
        if (name == "assetResponse") return assets::validate_assetResponse(val);
        if (name == "listOutput") return assets::validate_listOutput(val);
    } else if (mod == "jobs") {
        if (name == "jobResponse") return jobs::validate_jobResponse(val);
        if (name == "listOutput") return jobs::validate_listOutput(val);
    } else if (mod == "threads") {
        if (name == "threadResponse") return threads::validate_threadResponse(val);
        if (name == "listOutput") return threads::validate_listOutput(val);
    } else if (mod == "messages") {
        if (name == "messageResponse") return messages::validate_messageResponse(val);
        if (name == "listOutput") return messages::validate_listOutput(val);
    } else if (mod == "projects") {
        if (name == "projectResponse") return projects::validate_projectResponse(val);
        if (name == "projectListOutput") return projects::validate_projectListOutput(val);
    } else if (mod == "timeline") {
        if (name == "timelineDocument") return timeline::validate_timelineDocument(val);
        if (name == "timelineSequenceResponse") return timeline::validate_timelineSequenceResponse(val);
        if (name == "timelineSequenceListItem") return timeline::validate_timelineSequenceListItem(val);
        if (name == "timelineListOutput") return timeline::validate_timelineListOutput(val);
        if (name == "patchTimelineInput") return timeline::validate_patchTimelineInput(val);
        if (name == "timelineUpdateInput") return timeline::validate_timelineUpdateInput(val);
        if (name == "timelineUpdateOutput") return timeline::validate_timelineUpdateOutput(val);
    } else if (mod == "workflows") {
        if (name == "graph") return workflows::validate_graph(val);
        if (name == "workflowResponse") return workflows::validate_workflowResponse(val);
        if (name == "updateInput") return workflows::validate_updateInput(val);
        if (name == "updateOutput") return workflows::validate_updateOutput(val);
        if (name == "autosaveInput") return workflows::validate_autosaveInput(val);
        if (name == "autosaveOutput") return workflows::validate_autosaveOutput(val);
        if (name == "listOutput") return workflows::validate_listOutput(val);
    } else if (mod == "scripts") {
        if (name == "scriptDocument") return scripts::validate_scriptDocument(val);
        if (name == "scriptResponse") return scripts::validate_scriptResponse(val);
        if (name == "scriptListItem") return scripts::validate_scriptListItem(val);
        if (name == "scriptListOutput") return scripts::validate_scriptListOutput(val);
        if (name == "patchScriptInput") return scripts::validate_patchScriptInput(val);
        if (name == "scriptUpdateInput") return scripts::validate_scriptUpdateInput(val);
        if (name == "scriptUpdateOutput") return scripts::validate_scriptUpdateOutput(val);
    } else if (mod == "storyboards") {
        if (name == "storyboardDocument") return storyboards::validate_storyboardDocument(val);
        if (name == "storyboardResponse") return storyboards::validate_storyboardResponse(val);
        if (name == "storyboardListItem") return storyboards::validate_storyboardListItem(val);
        if (name == "storyboardListOutput") return storyboards::validate_storyboardListOutput(val);
        if (name == "patchStoryboardInput") return storyboards::validate_patchStoryboardInput(val);
        if (name == "storyboardUpdateInput") return storyboards::validate_storyboardUpdateInput(val);
        if (name == "storyboardUpdateOutput") return storyboards::validate_storyboardUpdateOutput(val);
    } else if (mod == "sketch") {
        if (name == "imageDocumentData") return sketch::validate_imageDocumentData(val);
        if (name == "imageDocumentResponse") return sketch::validate_imageDocumentResponse(val);
        if (name == "imageDocumentListItem") return sketch::validate_imageDocumentListItem(val);
        if (name == "imageDocumentListOutput") return sketch::validate_imageDocumentListOutput(val);
        if (name == "patchImageDocumentInput") return sketch::validate_patchImageDocumentInput(val);
        if (name == "imageDocumentUpdateInput") return sketch::validate_imageDocumentUpdateInput(val);
        if (name == "imageDocumentUpdateOutput") return sketch::validate_imageDocumentUpdateOutput(val);
    } else if (mod == "jsscript") {
        if (name == "jsScriptDocument") return jsscript::validate_jsScriptDocument(val);
        if (name == "jsScriptResponse") return jsscript::validate_jsScriptResponse(val);
        if (name == "jsScriptListItem") return jsscript::validate_jsScriptListItem(val);
        if (name == "jsScriptListOutput") return jsscript::validate_jsScriptListOutput(val);
        if (name == "patchJsScriptInput") return jsscript::validate_patchJsScriptInput(val);
        if (name == "jsScriptUpdateInput") return jsscript::validate_jsScriptUpdateInput(val);
        if (name == "jsScriptUpdateOutput") return jsscript::validate_jsScriptUpdateOutput(val);
    } else if (mod == "application") {
        if (name == "applicationDocument") return application::validate_applicationDocument(val);
        if (name == "applicationResponse") return application::validate_applicationResponse(val);
        if (name == "applicationListItem") return application::validate_applicationListItem(val);
        if (name == "applicationListOutput") return application::validate_applicationListOutput(val);
        if (name == "patchApplicationInput") return application::validate_patchApplicationInput(val);
        if (name == "applicationUpdateInput") return application::validate_applicationUpdateInput(val);
        if (name == "applicationUpdateOutput") return application::validate_applicationUpdateOutput(val);
    }
    return std::nullopt;
}

} // namespace

int main() try {
    std::ios::sync_with_stdio(false);
    std::cin.tie(nullptr);

    std::string line;
    while (std::getline(std::cin, line)) {
        if (line.empty()) continue;
        const auto req = nlohmann::json::parse(line, nullptr, false);
        if (req.is_discarded() || !req.is_object()) {
            std::cout << nlohmann::json{{"error", "invalid json request"}}.dump() << "\n";
            std::cout.flush();
            continue;
        }
        const std::string op = req.value("op", "");
        if (op == "refsOf") {
            const std::string text = req.value("text", "");
            const auto refs = nodetool::protocol::refsOf(text);
            std::cout << nlohmann::json{{"refs", refs}}.dump() << "\n";
        } else if (op == "validate") {
            const std::string mod = req.value("module", "");
            const std::string name = req.value("name", "");
            const bool hasInput = req.value("hasInput", true);
            JsValue val = std::nullopt;
            if (hasInput && req.contains("input")) {
                val = req["input"];
            }
            auto res = dispatchValidate(mod, name, val);
            if (!res.has_value()) {
                std::cout << nlohmann::json{{"error", "unknown target " + mod + "." + name}}.dump() << "\n";
            } else if (res->success) {
                nlohmann::json out = {{"success", true}};
                if (res->data.has_value()) {
                    out["hasData"] = true;
                    out["data"] = *res->data;
                } else {
                    out["hasData"] = false;
                }
                std::cout << out.dump() << "\n";
            } else {
                nlohmann::json out = {
                    {"success", false},
                    {"issues", res->issuesJson()},
                };
                if (const auto unk = nodetool::protocol::unknownFieldPaths(res->issues)) {
                    out["unknownFields"] = *unk;
                }
                std::cout << out.dump() << "\n";
            }
        } else {
            std::cout << nlohmann::json{{"error", "unknown op"}}.dump() << "\n";
        }
        std::cout.flush();
    }
    return EXIT_SUCCESS;
} catch (const std::exception& e) {
    std::fprintf(stderr, "protocol_parity_cli: uncaught exception: %s\n", e.what());
    return EXIT_FAILURE;
} catch (...) {
    std::fputs("protocol_parity_cli: uncaught exception\n", stderr);
    return EXIT_FAILURE;
}
