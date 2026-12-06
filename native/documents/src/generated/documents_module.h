// Generated from native/graph-runner/guest/modules/documents/manifest.json.
// T17 will point scripts/generate-service-modules.mjs directly at this path.

#pragma once

#include <nodetool/core/result.h>

#include <array>
#include <string>
#include <string_view>

namespace nodetool::documents::modules::documents {

inline constexpr std::string_view kName = "documents";
inline constexpr int kVersion = 5;
inline constexpr int kHostApi = 1;

inline constexpr std::array<std::string_view, 11> kProcedures = {
    "migrate",
    "save",
    "load",
    "settings.list",
    "settings.update",
    "settings.toolRules",
    "settings.setToolRule",
    "threads.create",
    "threads.update",
    "threads.delete",
    "messages.create",
};

constexpr bool hasProcedure(std::string_view name) {
    for (auto p : kProcedures) {
        if (p == name) return true;
    }
    return false;
}

// Each takes the procedure's input as JSON and posts it to the instance's
// lane. Instance::call(procedure, json, priority) returns Op<Bytes>.
// call, write
template<class Instance> Op<Bytes> migrate(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("migrate", std::move(input), priority);
}
// call, write
template<class Instance> Op<Bytes> save(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("save", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> load(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("load", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> settingsList(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("settings.list", std::move(input), priority);
}
// call, write
template<class Instance> Op<Bytes> settingsUpdate(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("settings.update", std::move(input), priority);
}
// call, read
template<class Instance> Op<Bytes> settingsToolRules(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("settings.toolRules", std::move(input), priority);
}
// call, write
template<class Instance> Op<Bytes> settingsSetToolRule(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("settings.setToolRule", std::move(input), priority);
}
// call, write
template<class Instance> Op<Bytes> threadsCreate(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("threads.create", std::move(input), priority);
}
// call, write
template<class Instance> Op<Bytes> threadsUpdate(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("threads.update", std::move(input), priority);
}
// call, write
template<class Instance> Op<Bytes> threadsDelete(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("threads.delete", std::move(input), priority);
}
// call, write
template<class Instance> Op<Bytes> messagesCreate(Instance& instance, std::string input, Priority priority = Priority::Default) {
    return instance.call("messages.create", std::move(input), priority);
}

} // namespace nodetool::documents::modules::documents
