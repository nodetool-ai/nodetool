// Generated from native/graph-runner/guest/modules/reads/manifest.json.
// T17 will point scripts/generate-service-modules.mjs directly at this path.

#pragma once

#include <nodetool/core/result.h>

#include <array>
#include <string>
#include <string_view>

namespace nodetool::rows::modules::reads {

inline constexpr std::string_view kName = "reads";
inline constexpr int kVersion = 1;
inline constexpr int kHostApi = 1;

inline constexpr std::array<std::string_view, 33> kProcedures = {
    "documents.load",
    "assets.get",
    "assets.getMany",
    "assets.list",
    "workflows.get",
    "workflows.getMany",
    "workflows.list",
    "jobs.get",
    "jobs.getMany",
    "jobs.list",
    "threads.get",
    "threads.getMany",
    "threads.list",
    "messages.get",
    "messages.getMany",
    "messages.list",
    "projects.get",
    "projects.getMany",
    "projects.list",
    "scripts.get",
    "scripts.getMany",
    "scripts.list",
    "storyboards.get",
    "storyboards.getMany",
    "storyboards.list",
    "imageDocuments.get",
    "imageDocuments.getMany",
    "imageDocuments.list",
    "timelines.get",
    "timelines.getMany",
    "timelines.list",
    "versions.list",
    "workspaces.folders",
};

constexpr bool hasProcedure(std::string_view name) {
    for (auto p : kProcedures) {
        if (p == name) return true;
    }
    return false;
}

// Each takes the procedure's input as JSON and posts it to the instance's
// lane. Instance::call(procedure, json, priority) returns Op<Bytes>.
// call, read
template<class Instance> Op<Bytes> documentsLoad(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("documents.load", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> assetsGet(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("assets.get", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> assetsGetMany(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("assets.getMany", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> assetsList(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("assets.list", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> workflowsGet(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("workflows.get", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> workflowsGetMany(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("workflows.getMany", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> workflowsList(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("workflows.list", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> jobsGet(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("jobs.get", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> jobsGetMany(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("jobs.getMany", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> jobsList(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("jobs.list", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> threadsGet(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("threads.get", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> threadsGetMany(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("threads.getMany", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> threadsList(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("threads.list", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> messagesGet(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("messages.get", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> messagesGetMany(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("messages.getMany", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> messagesList(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("messages.list", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> projectsGet(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("projects.get", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> projectsGetMany(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("projects.getMany", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> projectsList(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("projects.list", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> scriptsGet(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("scripts.get", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> scriptsGetMany(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("scripts.getMany", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> scriptsList(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("scripts.list", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> storyboardsGet(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("storyboards.get", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> storyboardsGetMany(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("storyboards.getMany", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> storyboardsList(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("storyboards.list", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> imageDocumentsGet(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("imageDocuments.get", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> imageDocumentsGetMany(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("imageDocuments.getMany", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> imageDocumentsList(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("imageDocuments.list", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> timelinesGet(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("timelines.get", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> timelinesGetMany(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("timelines.getMany", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> timelinesList(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("timelines.list", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> versionsList(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("versions.list", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> workspacesFolders(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("workspaces.folders", std::move(input), priority);
}

} // namespace nodetool::rows::modules::reads
