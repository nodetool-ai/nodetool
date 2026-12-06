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

}  // namespace

int main() try {
    const std::vector<std::pair<const char*, std::function<void()>>> cases{
        {"initializeAgreesOnVersion", initializeAgreesOnVersion},
        {"protocolErrors", protocolErrors},
        {"toolsListAndCall", toolsListAndCall},
        {"laterAnswersAndCancellation", laterAnswersAndCancellation},
        {"sessionLimitsPending", sessionLimitsPending},
        {"invalidUtf8IsReplaced", invalidUtf8IsReplaced},
        {"lineReaderSplits", lineReaderSplits},
        {"catalogNamesAndMarks", catalogNamesAndMarks},
        {"repliesAndImages", repliesAndImages},
        {"resourcesAnswer", resourcesAnswer},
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
