#pragma once

#include "nodetool/mcp/server.h"

#include <chrono>
#include <cstddef>
#include <functional>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

// An app's commands as the async methods of guest objects, such as
// `timeline.get_state()` or `assets.get(id)`. A namespace comes from a client
// tool manifest, the list a native editor gives its chat session: each entry
// has a tool name, a description and a JSON Schema under `parameters`. A
// command is a tool name without the namespace's prefix: ui_timeline_get_state
// is `timeline.get_state`. Qt-free.
namespace nodetool::mcp {

// How a command changes the app. help() reports it, and the client's model
// reads it before it writes. Value.
struct CommandHints {
    // The command reads and changes nothing.
    bool readOnly = false;
    // A change may remove or replace content. Every change is one undo entry.
    bool destructive = true;
    // The command reaches past the app, such as a paid generation.
    bool openWorld = false;
};

// One command. Value.
struct Command {
    std::string object;       // the guest global, such as "timeline"
    std::string name;         // the method, such as "get_state"
    std::string tool;         // the host tool, such as "ui_timeline_get_state"
    std::string description;
    // An object schema, without the defaulted argument. Its names are the
    // host's: help() shows them in snake_case.
    Json parameters;
    // The argument the host fills, such as "timeline_id". A call may still pass it.
    std::string defaulted;
    // The argument that a first argument which is not an object fills, such
    // as "asset_id" for `assets.get(id)`. Empty: the call takes an object.
    std::string positional;
    CommandHints hints;
    bool classified = false;  // false: no rule named it, and it got the hints of a destructive write
};

// The commands of an app's guest objects. Built on one thread, then
// immutable, so any thread may read it.
class CommandCatalog {
public:
    // The hints of a host tool, or nothing when no rule names it.
    using Classify = std::function<std::optional<CommandHints>(std::string_view tool)>;
    // The positional argument of a host tool, or empty.
    using Positional = std::function<std::string(std::string_view tool)>;

    // Adds the tools of `manifest` as the methods of `object`. A tool whose
    // name starts with `prefix` loses it. Entries without a string name, a
    // repeated name and the name "help" are skipped. `defaulted` names an
    // argument the host fills, such as "timeline_id": it leaves the schema.
    void add(std::string_view object, const Json& manifest, std::string_view prefix, const Classify& classify,
             std::string_view defaulted = {}, const Positional& positional = {});

    const std::vector<Command>& commands() const { return m_commands; }
    // The guest objects in the order they were added.
    const std::vector<std::string>& objects() const { return m_objects; }
    const Command* find(std::string_view object, std::string_view name) const;
    // The commands of one object with their first sentence and their hints.
    Json summary(std::string_view object) const;
    // One command in full: description, parameters in snake_case and hints. Null when unknown.
    Json describe(std::string_view object, std::string_view name) const;
    // Every command in full, grouped by object, for the commands resource.
    Json full() const;
    // The tools that no rule named.
    std::vector<std::string> unclassified() const;
    // True when a command reaches past the app.
    bool anyOpenWorld() const;

private:
    std::vector<Command> m_commands;
    std::vector<std::string> m_objects;
};

// The limits of one execute_code call. Value.
struct CodeLimits {
    // From the start of the call to its result, the waits for commands included.
    std::chrono::milliseconds deadline{30000};
    std::size_t memoryBytes = std::size_t{128} * 1024 * 1024;
    std::size_t codeBytes = std::size_t{256} * 1024;
    // The JSON text of the returned value, after its images moved out.
    std::size_t resultBytes = std::size_t{64} * 1024;
    // Image data URLs in the returned value that become image blocks.
    std::size_t images = 4;
    std::size_t logBytes = std::size_t{16} * 1024;
    // Commands that wait for their reply at one time.
    std::size_t callsInFlight = 32;
    // After a stop, how long the result waits for commands the app already runs.
    std::chrono::milliseconds stopGrace{5000};
};

// How the app shows itself to the guest and to the client. Value.
struct CodeSurface {
    // The guest object the description names first, such as "timeline" or "workflow".
    std::string primary;
    // The app in the tool description, such as "NodeTool Timeline".
    std::string appTitle;
    // The scheme of the commands resource, such as "nodetool-timeline".
    std::string resourceScheme;
    // The target document routing argument and noun, such as "timeline_id"/"timeline" or "workflow_id"/"workflow".
    std::string targetArg = "timeline_id";
    std::string targetNoun = "timeline";
};

inline constexpr std::string_view kExecuteCodeTool = "execute_code";

// The execute_code tool object for tools/list.
Json executeCodeTool(const CodeSurface& surface, const CommandCatalog& catalog, const CodeLimits& limits);
// <scheme>://commands
std::string commandsResourceUri(const CodeSurface& surface);

// The snake_case spelling of a name: "atMs" is "at_ms", "timeMS" is
// "time_ms". A snake_case name stays as it is.
std::string snakeCase(std::string_view name);

// A copy of an object schema with snake_case property names, in `required`
// and in the nested objects whose properties it declares. For help().
Json snakeCaseSchema(const Json& schema);

// Checks the arguments of one call against the object schema of its command
// or tool, and gives each key the name the schema declares. The snake_case
// and the camelCase spelling of a declared name both reach it, at the top
// level and in the nested objects (and arrays of objects) whose properties
// the schema declares. `routing` names arguments that the host itself reads,
// such as "project": they pass as they are.
//
// A top-level key that matches no name refuses the call, unless the schema
// sets additionalProperties to true or a schema. A nested key refuses only
// when its object sets additionalProperties to false. The refusal, prefixed
// with `label` such as "timeline.capture_frame", names each unknown key, the
// accepted names in snake_case, and the closest name when one is an obvious
// match: "timeline.capture_frame does not take timeMs. Its arguments: at_ms,
// width. Did you mean at_ms?". Two spellings of one name also refuse.
std::variant<Json, std::string> conformArguments(std::string_view label, const Json& schema, Json arguments,
                                                 std::span<const std::string_view> routing = {});

// The first sentence of a description.
std::string firstSentence(std::string_view text);

// A CallToolResult with isError and one text block.
Json errorResult(std::string_view message);
// A CallToolResult with one text block of compact JSON.
Json jsonResult(const Json& value);

// Moves each image data URL ("data:image/...;base64,...") in `value` into an
// MCP image block and leaves "<image N>" in its place. Stops moving at
// `maxImages`.
Json takeImages(Json& value, std::size_t maxImages);

// The message of a command reply that refuses: an `error` text or object, or
// `ok: false`. Nothing for any other reply.
std::optional<std::string> refusalOf(const Json& reply);

}  // namespace nodetool::mcp
