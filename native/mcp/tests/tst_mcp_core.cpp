// The MCP session core, the line reader and the command catalog.
// Single thread: every provider answers on the test thread.
#include "nodetool/mcp/commands.h"
#include "nodetool/mcp/server.h"

#include <cstdlib>
#include <functional>
#include <iostream>
#include <map>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <variant>
#include <vector>

namespace {

using nodetool::mcp::Json;
namespace mcp = nodetool::mcp;

void require(bool ok, const std::string& message) {
    if (!ok) throw std::runtime_error(message);
}

// Test thread only.
class Captured : public mcp::Transport {
public:
    void send(std::string message) override { messages.push_back(Json::parse(message)); }
    Json take() {
        require(!messages.empty(), "no message was sent");
        Json first = messages.front();
        messages.erase(messages.begin());
        return first;
    }
    std::vector<Json> messages;
};

// Answers tools/list at once, and tools/call when the test releases it. Test thread only.
class FakeTools : public mcp::ToolProvider {
public:
    void listTools(ToolsDone done) override {
        done(Json::array({Json{{"name", "echo"}, {"inputSchema", {{"type", "object"}}}}}));
    }
    void callTool(const std::string& name, Json arguments, CallDone done) override {
        if (name == "throws") throw std::runtime_error("the provider broke");
        if (name == "unknown") {
            done(mcp::RpcError{mcp::rpc::kInvalidParams, "Unknown tool: unknown"});
            return;
        }
        if (name == "now") {
            done(Json{{"content", Json::array({Json{{"type", "text"}, {"text", arguments.dump()}}})}, {"isError", false}});
            return;
        }
        held.emplace_back(std::move(arguments), std::move(done));
    }
    std::vector<std::pair<Json, CallDone>> held;
};

std::string request(const Json& id, const std::string& method, const Json& params = Json::object()) {
    return Json{{"jsonrpc", "2.0"}, {"id", id}, {"method", method}, {"params", params}}.dump();
}

void initializeAgreesOnVersion() {
    FakeTools tools;
    Captured out;
    mcp::Session session({"nodetool-test", "1.2.3", "Read the state first."}, tools, out);
    session.receive(request(1, "initialize", {{"protocolVersion", "2025-03-26"}, {"capabilities", Json::object()}}));
    Json reply = out.take();
    require(reply["id"] == 1, "initialize answers with the request id");
    require(reply["result"]["protocolVersion"] == "2025-03-26", "a known revision is kept");
    require(reply["result"]["serverInfo"]["name"] == "nodetool-test", "serverInfo names the server");
    require(reply["result"]["instructions"] == "Read the state first.", "instructions reach the client");
    require(reply["result"]["capabilities"].contains("tools"), "the tools capability is offered");
    session.receive(request("two", "initialize", {{"protocolVersion", "1999-01-01"}}));
    reply = out.take();
    require(reply["id"] == "two", "a string id is echoed");
    require(reply["result"]["protocolVersion"] == std::string(mcp::kProtocolVersions.front()), "an unknown revision gets the newest");
    require(!session.initialized(), "initialized waits for the notification");
    session.receive(R"({"jsonrpc":"2.0","method":"notifications/initialized"})");
    require(out.messages.empty(), "a notification gets no answer");
    require(session.initialized(), "the notification marks the session");
}

// A server that offers tools/list_changed says so in initialize, and tells
// an initialized client when its list changed. One that does not stays quiet.
void listChangedNotification() {
    FakeTools tools;
    Captured out;
    mcp::Session quiet({"s", "1", {}}, tools, out);
    quiet.receive(request(1, "initialize", {{"protocolVersion", "2025-06-18"}}));
    require(out.take()["result"]["capabilities"]["tools"]["listChanged"] == false, "list_changed is off by default");
    quiet.receive(R"({"jsonrpc":"2.0","method":"notifications/initialized"})");
    quiet.notifyToolsChanged();
    require(out.messages.empty(), "a server without list_changed sends no notification");

    mcp::ServerInfo info{"s", "1", {}};
    info.toolsListChanged = true;
    mcp::Session session(info, tools, out);
    session.notifyToolsChanged();
    require(out.messages.empty(), "no notification before the client initialized");
    session.receive(request(1, "initialize", {{"protocolVersion", "2025-06-18"}}));
    require(out.take()["result"]["capabilities"]["tools"]["listChanged"] == true, "initialize offers list_changed");
    session.receive(R"({"jsonrpc":"2.0","method":"notifications/initialized"})");
    session.notifyToolsChanged();
    require(out.take() == Json{{"jsonrpc", "2.0"}, {"method", "notifications/tools/list_changed"}}, "an initialized client is told");
    session.close();
    session.notifyToolsChanged();
    require(out.messages.empty(), "a closed session sends nothing");
}

void protocolErrors() {
    FakeTools tools;
    Captured out;
    mcp::Session session({"s", "1", {}}, tools, out);
    session.receive("{not json");
    require(out.take()["error"]["code"] == mcp::rpc::kParseError, "bad JSON is a parse error");
    session.receive(R"([{"jsonrpc":"2.0","id":1,"method":"ping"}])");
    require(out.take()["error"]["code"] == mcp::rpc::kInvalidRequest, "a batch is refused");
    session.receive(R"({"jsonrpc":"1.0","id":3,"method":"ping"})");
    Json reply = out.take();
    require(reply["error"]["code"] == mcp::rpc::kInvalidRequest && reply["id"] == 3, "jsonrpc 2.0 is required");
    session.receive(R"({"jsonrpc":"2.0","id":null,"method":"ping"})");
    reply = out.take();
    require(reply["error"]["code"] == mcp::rpc::kInvalidRequest && reply["id"].is_null(), "a null id is refused");
    session.receive(request(4, "prompts/list"));
    require(out.take()["error"]["code"] == mcp::rpc::kMethodNotFound, "an unknown method is named");
    session.receive(request(5, "tools/call", {{"arguments", Json::object()}}));
    require(out.take()["error"]["code"] == mcp::rpc::kInvalidParams, "a call needs a name");
    session.receive(request(6, "tools/call", {{"name", "now"}, {"arguments", Json::array()}}));
    require(out.take()["error"]["code"] == mcp::rpc::kInvalidParams, "arguments must be an object");
    session.receive(R"({"jsonrpc":"2.0","id":7,"method":"ping","params":[1]})");
    require(out.take()["error"]["code"] == mcp::rpc::kInvalidParams, "params must be an object");
    session.receive(R"({"jsonrpc":"2.0","id":8,"result":{}})");
    require(out.messages.empty(), "a response to the server is ignored");
    session.receive(request(9, "ping"));
    reply = out.take();
    require(reply["result"] == Json::object(), "ping answers an empty result");
}

void toolsListAndCall() {
    FakeTools tools;
    Captured out;
    mcp::Session session({"s", "1", {}}, tools, out);
    session.receive(request(1, "tools/list"));
    Json reply = out.take();
    require(reply["result"]["tools"].size() == 1 && reply["result"]["tools"][0]["name"] == "echo", "tools/list wraps the provider's tools");
    session.receive(request(2, "tools/call", {{"name", "now"}}));
    reply = out.take();
    require(reply["result"]["content"][0]["text"] == "{}", "missing arguments are an empty object");
    session.receive(request(3, "tools/call", {{"name", "unknown"}}));
    reply = out.take();
    require(reply["error"]["code"] == mcp::rpc::kInvalidParams, "a provider error is a protocol error");
    session.receive(request(4, "tools/call", {{"name", "throws"}}));
    reply = out.take();
    require(reply["error"]["code"] == mcp::rpc::kInternalError && reply["id"] == 4, "a throwing provider answers an internal error");
    require(session.pending() == 0, "nothing waits after the synchronous calls");
}

void laterAnswersAndCancellation() {
    FakeTools tools;
    Captured out;
    auto session = std::make_unique<mcp::Session>(mcp::ServerInfo{"s", "1", {}}, tools, out);
    session->receive(request(10, "tools/call", {{"name", "slow"}, {"arguments", {{"n", 1}}}}));
    session->receive(request(11, "tools/call", {{"name", "slow"}, {"arguments", {{"n", 2}}}}));
    session->receive(request(10, "tools/call", {{"name", "slow"}}));
    require(out.take()["error"]["code"] == mcp::rpc::kInvalidRequest, "a running id cannot be reused");
    require(session->pending() == 2 && tools.held.size() == 2, "two calls wait");
    session->receive(R"({"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":11}})");
    // Answer the second first: answers keep their own ids.
    tools.held[1].second(Json{{"content", Json::array()}, {"isError", false}});
    require(out.messages.empty(), "a cancelled request gets no answer");
    tools.held[0].second(Json{{"content", Json::array()}, {"isError", false}});
    Json reply = out.take();
    require(reply["id"] == 10 && reply["result"]["isError"] == false, "a later answer reaches the client");
    require(session->pending() == 0, "both waits ended");
    session->receive(request(12, "tools/call", {{"name", "slow"}}));
    auto last = std::move(tools.held.back().second);
    session.reset();
    last(Json{{"content", Json::array()}});
    require(out.messages.empty(), "an answer after the session ended sends nothing");
}

void sessionLimitsPending() {
    FakeTools tools;
    Captured out;
    mcp::Session session({"s", "1", {}}, tools, out);
    for (std::size_t i = 0; i < mcp::Session::kMaxPending; ++i) session.receive(request(static_cast<int>(i), "tools/call", {{"name", "slow"}}));
    require(out.messages.empty(), "the calls up to the limit wait");
    session.receive(request(1000, "tools/call", {{"name", "slow"}}));
    require(out.take()["error"]["code"] == mcp::rpc::kServerBusy, "a call past the limit is refused");
}

void invalidUtf8IsReplaced() {
    const std::string text = mcp::dumpJson(Json("bad \xff byte"));
    require(text.find("\xef\xbf\xbd") != std::string::npos, "invalid UTF-8 becomes U+FFFD");
}

void lineReaderSplits() {
    mcp::LineReader reader(16);
    auto lines = reader.feed("{\"a\":1}\r\n\n{\"b\"");
    require(lines.size() == 1 && lines[0] == "{\"a\":1}", "a CRLF line ends and an empty line is skipped");
    lines = reader.feed(":2}\n");
    require(lines.size() == 1 && lines[0] == "{\"b\":2}", "a line can arrive in parts");
    lines = reader.feed("0123456789abcdefXYZ\nok\n");
    require(lines.size() == 1 && lines[0] == "ok" && reader.dropped() == 1, "an over-long line is dropped whole");
    lines = reader.feed("0123456789");
    lines = reader.feed("abcdefgh\nnext\n");
    require(lines.size() == 1 && lines[0] == "next" && reader.dropped() == 2, "a line too long across parts is dropped");
}

// SVC-PERF-6: LineReader shrinks capacity > 64 KiB after extraction or drop,
// reports oversized lines in stream order, Session::rejectOversized emits -32600,
// and Session::receive moves large params/arguments intact.
void lineReaderShrinksAndReportsOversized() {
    mcp::LineReader reader(std::size_t{256} * 1024);
    const std::string largeValid(std::size_t{200} * 1024, 'x');
    auto events = reader.feedEvents(largeValid + "\n");
    require(events.size() == 1 && !events[0].oversized && events[0].line.size() == largeValid.size(),
            "large valid frame arrives intact");
    require(reader.capacity() <= mcp::LineReader::kRetainCapacity,
            "LineReader releases excess capacity after large valid line");

    // Partial frame exceeding kRetainCapacity, then overflowing maxLine releases buffer immediately.
    const std::string half(std::size_t{200} * 1024, 'a');
    events = reader.feedEvents(half);
    require(events.empty() && reader.buffered() == half.size(), "partial frame buffered");
    events = reader.feedEvents(std::string(std::size_t{100} * 1024, 'b'));
    require(events.empty() && reader.dropped() == 1, "overflow counted immediately");
    require(reader.capacity() <= mcp::LineReader::kRetainCapacity,
            "LineReader releases excess capacity when oversized line starts skipping");
    events = reader.feedEvents("\n{\"ok\":1}\n");
    require(events.size() == 2 && events[0].oversized && !events[1].oversized && events[1].line == "{\"ok\":1}",
            "oversized marker precedes the following line in exact stream order");
    require(reader.capacity() <= mcp::LineReader::kRetainCapacity,
            "LineReader stays compact after oversized line finishes");

    // Session::rejectOversized emits JSON-RPC -32600 and stays quiet after close().
    FakeTools tools;
    Captured out;
    mcp::Session session({"s", "1", {}}, tools, out);
    session.rejectOversized();
    const Json err = out.take();
    require(err["id"].is_null() && err["error"]["code"] == mcp::rpc::kInvalidRequest,
            "rejectOversized emits JSON-RPC -32600 with null id");

    // Large arguments moved through Session::receive arrive intact.
    const std::string payload(std::size_t{512} * 1024, 'z');
    session.receive(request(42, "tools/call", {{"name", "now"}, {"arguments", {{"blob", payload}}}}));
    const Json bigReply = out.take();
    require(bigReply["id"] == 42 && bigReply["result"]["content"][0]["text"].get<std::string>().find(payload) != std::string::npos,
            "large tools/call arguments are moved intact");

    session.close();
    session.rejectOversized();
    require(out.messages.empty(), "rejectOversized sends nothing after close()");
}

Json timelineManifest() {
    return Json::array({
        Json{{"name", "ui_timeline_get_state"},
             {"description", "Read the live timeline before editing. It has every clip."},
             {"parameters",
              {{"type", "object"}, {"properties", {{"timeline_id", {{"type", "string"}}}}}, {"required", {"timeline_id"}}}}},
        Json{{"name", "ui_timeline_run_command"},
             {"description", "Run one editor command."},
             {"parameters",
              {{"type", "object"},
               {"properties", {{"timeline_id", {{"type", "string"}}}, {"command", {{"type", "string"}}}}},
               {"required", {"timeline_id", "command"}}}}},
        Json{{"name", "ui_timeline_generate_clip"}, {"description", "Generate."}},
        Json{{"name", "ui_timeline_new_tool"}},
        Json{{"name", "ui_timeline_get_state"}, {"description", "A repeated entry."}},
        Json{{"name", "ui_timeline_help"}, {"description", "Shadows help()."}},
        Json{{"description", "No name."}},
    });
}

std::optional<mcp::CommandHints> classify(std::string_view name) {
    if (name == "ui_timeline_get_state" || name == "get_asset") return mcp::CommandHints{true, false, false};
    if (name == "ui_timeline_run_command") return mcp::CommandHints{false, true, false};
    if (name == "ui_timeline_generate_clip") return mcp::CommandHints{false, false, true};
    return std::nullopt;
}

void catalogNamesAndMarks() {
    mcp::CommandCatalog catalog;
    catalog.add("timeline", timelineManifest(), "ui_timeline_", classify, "timeline_id");
    catalog.add("assets", Json::array({Json{{"name", "get_asset"}, {"description", "Read one asset. By id."}}}), "", classify, {},
                [](std::string_view tool) { return tool == "get_asset" ? std::string("asset_id") : std::string(); });
    require(catalog.objects() == std::vector<std::string>{"timeline", "assets"}, "objects keep their order");
    require(catalog.commands().size() == 5, "named entries are kept once each, help is skipped");
    require(catalog.unclassified() == std::vector<std::string>{"ui_timeline_new_tool"}, "an unnamed tool is reported");
    const mcp::Command* read = catalog.find("timeline", "get_state");
    require(read != nullptr && read->tool == "ui_timeline_get_state" && read->hints.readOnly, "the prefix leaves the name");
    require(read->parameters["required"] == Json::array() && !read->parameters["properties"].contains("timeline_id"),
            "the defaulted argument leaves the schema");
    const mcp::Command* run = catalog.find("timeline", "run_command");
    require(run->parameters["required"] == Json::array({"command"}), "other required arguments stay");
    const mcp::Command* unknown = catalog.find("timeline", "new_tool");
    require(!unknown->hints.readOnly && unknown->hints.destructive, "an unclassified tool counts as a destructive write");
    require(catalog.find("timeline", "generate_clip")->parameters["type"] == "object", "a missing schema becomes an object");
    require(catalog.find("assets", "get_asset")->positional == "asset_id", "a positional argument is kept");
    require(catalog.find("assets", "get_state") == nullptr, "a command belongs to one object");
    require(catalog.anyOpenWorld(), "a generation reaches out");

    const Json summary = catalog.summary("timeline");
    require(summary.size() == 4, "the summary lists one object");
    require(summary[0] == Json({{"name", "get_state"}, {"summary", "Read the live timeline before editing."}, {"readOnly", true}}),
            "a summary has the first sentence and the read mark");
    require(summary[1]["readOnly"] == false && summary[1]["destructive"] == true, "a write says whether it may remove content");
    require(summary[2]["openWorld"] == true, "a generation is marked");
    const Json one = catalog.describe("assets", "get_asset");
    require(one["name"] == "assets.get_asset" && one["call"] == "assets.get_asset(asset_id)", "describe names the call");
    require(catalog.describe("timeline", "missing").is_null(), "an unknown command describes nothing");
    const Json full = catalog.full();
    require(full["timeline"].size() == 4 && full["assets"].size() == 1, "the full list groups by object");
    require(read->defaulted == "timeline_id" && catalog.find("assets", "get_asset")->defaulted.empty(), "a command keeps its defaulted argument");

    const Json workflowTool = mcp::executeCodeTool(
        {"workflow", "NodeTool Node Editor", "nodetool-node-editor", "workflow_id", "workflow"}, catalog, {});
    require(workflowTool["inputSchema"]["properties"].contains("workflow_id") &&
                !workflowTool["inputSchema"]["properties"].contains("timeline_id"),
            "executeCodeTool uses the surface target argument");
    require(workflowTool["description"].get<std::string>().find("workflow_id") != std::string::npos,
            "executeCodeTool description names the surface target argument");
}

void repliesAndImages() {
    require(mcp::refusalOf(Json{{"ok", false}, {"error", "This timeline is read-only."}}) == "This timeline is read-only.",
            "ok false with an error is refused");
    require(mcp::refusalOf(Json{{"error", "Unsupported"}}) == "Unsupported", "an error text is refused");
    require(mcp::refusalOf(Json{{"error", {{"message", "No such clip."}}}}) == "No such clip.", "an error object gives its message");
    require(mcp::refusalOf(Json{{"ok", false}}) == "The command failed.", "a bare ok false is refused");
    require(!mcp::refusalOf(Json{{"ok", true}, {"error", ""}}), "an empty error is no refusal");
    require(!mcp::refusalOf(Json("done")), "a text reply is no refusal");
    Json value{{"frames", Json::array({Json{{"timeMs", 1000}, {"dataUrl", "data:image/jpeg;base64,QUJD"}}})},
               {"note", "data:text/plain;base64,QUJD"}};
    const Json images = mcp::takeImages(value, 4);
    require(images.size() == 1 && images[0] == Json({{"type", "image"}, {"data", "QUJD"}, {"mimeType", "image/jpeg"}}), "an image moves");
    require(value["frames"][0]["dataUrl"] == "<image 1>" && value["note"] == "data:text/plain;base64,QUJD", "only image data URLs move");
    Json many = Json::array({"data:image/png;base64,AA==", "data:image/png;base64,AA=="});
    require(mcp::takeImages(many, 1).size() == 1 && many[1] == "data:image/png;base64,AA==", "images past the limit stay");
    const Json error = mcp::errorResult("No timeline is open.");
    require(error["isError"] == true && error["content"][0]["text"] == "No timeline is open.", "errorResult is one text block");
    require(mcp::jsonResult(Json{{"a", 1}})["content"][0]["text"] == "{\"a\":1}", "jsonResult is compact JSON");
}

// Offers one resource. Test thread only.
class ResourceTools : public FakeTools {
public:
    Json resources() const override { return Json::array({Json{{"uri", "app://commands"}, {"name", "commands"}}}); }
    Json readResource(const std::string& uri) const override {
        if (uri != "app://commands") return nullptr;
        return Json::array({Json{{"uri", uri}, {"text", "[]"}}});
    }
};

void resourcesAnswer() {
    ResourceTools tools;
    Captured out;
    mcp::Session session({"s", "1", {}}, tools, out);
    session.receive(request(1, "initialize", {{"protocolVersion", "2025-06-18"}}));
    require(out.take()["result"]["capabilities"].contains("resources"), "a provider with resources offers them");
    session.receive(request(2, "resources/list"));
    require(out.take()["result"]["resources"][0]["uri"] == "app://commands", "resources/list lists them");
    session.receive(request(3, "resources/read", {{"uri", "app://commands"}}));
    require(out.take()["result"]["contents"][0]["text"] == "[]", "resources/read reads one");
    session.receive(request(4, "resources/read", {{"uri", "app://other"}}));
    require(out.take()["error"]["code"] == mcp::rpc::kResourceNotFound, "an unknown resource is an error");
    FakeTools plain;
    mcp::Session bare({"s", "1", {}}, plain, out);
    bare.receive(request(5, "initialize", {{"protocolVersion", "2025-06-18"}}));
    require(!out.take()["result"]["capabilities"].contains("resources"), "a provider without resources offers none");
}

bool contains(const std::string& haystack, std::string_view needle) { return haystack.find(needle) != std::string::npos; }

std::string refusal(const std::variant<Json, std::string>& checked) {
    const auto* text = std::get_if<std::string>(&checked);
    require(text != nullptr, "the arguments were refused, not " + (text ? std::string() : std::get<Json>(checked).dump()));
    return *text;
}
Json passed(const std::variant<Json, std::string>& checked) {
    const auto* json = std::get_if<Json>(&checked);
    require(json != nullptr, "the arguments pass, not " + (json ? std::string() : std::get<std::string>(checked)));
    return *json;
}

void argumentsTakeTheDeclaredNames() {
    require(mcp::snakeCase("atMs") == "at_ms" && mcp::snakeCase("clip_id") == "clip_id" && mcp::snakeCase("subrowsExpanded") == "subrows_expanded",
            "snakeCase splits camelCase words");
    require(mcp::snakeCase("timeMS") == "time_ms" && mcp::snakeCase("HTTPServer") == "http_server", "an acronym is one word");
    const Json capture{{"type", "object"},
                       {"properties", {{"atMs", {{"type", "number"}}}, {"width", {{"type", "integer"}}}}},
                       {"additionalProperties", false}};
    const std::string label = "timeline.capture_frame";
    require(passed(mcp::conformArguments(label, capture, Json{{"at_ms", 2000}})) == Json({{"atMs", 2000}}), "snake_case reaches a camelCase name");
    require(passed(mcp::conformArguments(label, capture, Json{{"atMs", 1}, {"width", 64}})) == Json({{"atMs", 1}, {"width", 64}}),
            "the declared names pass as they are");
    require(refusal(mcp::conformArguments(label, capture, Json{{"timeMs", 2000}})) ==
                "timeline.capture_frame does not take timeMs. Its arguments: at_ms, width. Did you mean at_ms?",
            "an unknown argument names the key, the accepted names and the closest one");
    require(refusal(mcp::conformArguments(label, capture, Json{{"atMs", 1}, {"at_ms", 2}})) ==
                "timeline.capture_frame got at_ms twice, as atMs and at_ms. Pass it once.",
            "two spellings of one argument are refused");
    const std::vector<std::string_view> routing{"timeline_id", "project"};
    require(passed(mcp::conformArguments(label, capture, Json{{"timeline_id", "tl"}, {"project", "p"}}, routing)) ==
                Json({{"timeline_id", "tl"}, {"project", "p"}}),
            "the routing arguments pass");
    const std::string three = refusal(mcp::conformArguments(label, capture, Json{{"timeMs", 1}, {"zzzz", 2}, {"widht", 3}}));
    require(three ==
                "timeline.capture_frame does not take timeMs, widht or zzzz. Its arguments: at_ms, width. "
                "Did you mean at_ms for timeMs, width for widht?",
            "every unknown key is named, and a typo gets its match: " + three);
    require(refusal(mcp::conformArguments("timeline.get_state", Json{{"type", "object"}, {"properties", Json::object()}}, Json{{"foo", 1}})) ==
                "timeline.get_state does not take foo. It takes no arguments.",
            "a command without arguments says so");
    const Json move{{"type", "object"}, {"properties", {{"startMs", Json::object()}, {"target", Json::object()}, {"trackId", Json::object()}}}};
    require(refusal(mcp::conformArguments("timeline.move_clip", move, Json{{"clipId", "c1"}})).ends_with("Did you mean target?"),
            "a clip id suggests target");
    require(refusal(mcp::conformArguments("timeline.move_clip", move, Json{{"timeMs", 1}})).ends_with("Did you mean start_ms?"),
            "a time suggests start_ms");
    require(!contains(refusal(mcp::conformArguments("timeline.move_clip", move, Json{{"lane", 1}})), "Did you mean"), "no match, no suggestion");
    const Json one{{"type", "object"}, {"properties", {{"asset_id", Json::object()}}}};
    require(refusal(mcp::conformArguments("assets.get", one, Json{{"id", "a"}})).ends_with("Did you mean asset_id?"), "a lone id match is obvious");
    require(passed(mcp::conformArguments("assets.get", one, Json{{"assetId", "a"}})) == Json({{"asset_id", "a"}}),
            "camelCase reaches a snake_case name");
    const Json open{{"type", "object"}, {"properties", {{"name", Json::object()}}}, {"additionalProperties", true}};
    require(passed(mcp::conformArguments("x.open", open, Json{{"other", 1}})) == Json({{"other", 1}}), "an open schema takes any key");

    // Nested objects: renamed where the schema declares their properties, refused only where it closes them.
    const Json plugin{
        {"type", "object"},
        {"properties",
         {{"parameters",
           {{"type", "array"},
            {"items",
             {{"type", "object"},
              {"properties", {{"displayValue", Json::object()}, {"parameter", Json::object()}, {"value", Json::object()}}},
              {"additionalProperties", false}}}}},
          {"rows", {{"type", "array"}, {"items", {{"type", "object"}}}}},
          {"ops", {{"type", "array"}, {"items", {{"type", "object"}, {"properties", {{"op", Json::object()}}}}}}}}}};
    const Json args{{"parameters", Json::array({Json{{"parameter", "gain"}, {"display_value", "3 dB"}}})},
                    {"rows", Json::array({Json{{"length_steps", 4}}})},
                    {"ops", Json::array({Json{{"op", "add_shot"}, {"after_shot_id", "s1"}}})}};
    const Json nested = passed(mcp::conformArguments("timeline.set_plugin_parameters", plugin, args));
    require(nested["parameters"][0] == Json({{"parameter", "gain"}, {"displayValue", "3 dB"}}), "a declared nested name is reached");
    require(nested["rows"] == args["rows"] && nested["ops"] == args["ops"], "an undeclared or open nested object stays as given");
    require(refusal(mcp::conformArguments("timeline.set_plugin_parameters", plugin,
                                          Json{{"parameters", Json::array({Json{{"parameter", "gain"}, {"amount", 1}}})}})) ==
                "timeline.set_plugin_parameters parameters[0] does not take amount. Its arguments: display_value, parameter, value.",
            "a closed nested object refuses an unknown key");
}

void helpShowsSnakeCase() {
    mcp::CommandCatalog catalog;
    const Json items{{"type", "object"}, {"properties", {{"displayValue", Json::object()}}}, {"required", {"displayValue"}}};
    catalog.add("timeline",
                Json::array({Json{{"name", "ui_timeline_set_plugin_parameters"},
                                  {"parameters",
                                   {{"type", "object"},
                                    {"properties",
                                     {{"effectId", {{"type", "string"}}},
                                      {"timeline_id", {{"type", "string"}}},
                                      {"parameters", {{"type", "array"}, {"items", items}}}}},
                                    {"required", {"effectId"}}}}}}),
                "ui_timeline_", classify, "timeline_id");
    const Json one = catalog.describe("timeline", "set_plugin_parameters");
    const Json& parameters = one["parameters"];
    require(parameters["properties"].contains("effect_id") && !parameters["properties"].contains("effectId"), "help shows snake_case names");
    require(parameters["required"] == Json::array({"effect_id"}), "required names are snake_case");
    require(parameters["properties"]["parameters"]["items"]["properties"].contains("display_value") &&
                parameters["properties"]["parameters"]["items"]["required"] == Json::array({"display_value"}),
            "declared nested names are snake_case");
    require(catalog.find("timeline", "set_plugin_parameters")->parameters["properties"].contains("effectId"), "the catalog keeps the declared names");
}

}  // namespace

int main() try {
    const std::vector<std::pair<const char*, std::function<void()>>> cases{
        {"initializeAgreesOnVersion", initializeAgreesOnVersion},
        {"listChangedNotification", listChangedNotification},
        {"protocolErrors", protocolErrors},
        {"toolsListAndCall", toolsListAndCall},
        {"laterAnswersAndCancellation", laterAnswersAndCancellation},
        {"sessionLimitsPending", sessionLimitsPending},
        {"invalidUtf8IsReplaced", invalidUtf8IsReplaced},
        {"lineReaderSplits", lineReaderSplits},
        {"lineReaderShrinksAndReportsOversized", lineReaderShrinksAndReportsOversized},
        {"catalogNamesAndMarks", catalogNamesAndMarks},
        {"repliesAndImages", repliesAndImages},
        {"resourcesAnswer", resourcesAnswer},
        {"argumentsTakeTheDeclaredNames", argumentsTakeTheDeclaredNames},
        {"helpShowsSnakeCase", helpShowsSnakeCase},
    };
    int failed = 0;
    for (const auto& [name, run] : cases) {
        try {
            run();
            std::cout << "PASS " << name << "\n";
        } catch (const std::exception& error) {
            ++failed;
            std::cout << "FAIL " << name << ": " << error.what() << "\n";
        }
    }
    std::cout << (cases.size() - static_cast<std::size_t>(failed)) << " passed, " << failed << " failed\n";
    return failed == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
} catch (const std::exception& error) {
    std::cout << "FAIL setup: " << error.what() << "\n";
    return EXIT_FAILURE;
}
