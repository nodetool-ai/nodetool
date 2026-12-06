// Provider guest tests against loopback fake vendors. No live vendor calls.
// tst_host_providers <case>: stream, tool, cancel, heap, redirect, refused,
// models, grants, then, bench, agent_code, agent_tool_error, agent_cancel,
// agent_approve, agent_deny, agent_approval_clock, agent_approval_cancel,
// responses, web_fetch_no_key, agent_cancel_no_call, agent_cancel_sleep,
// destroy_during_action, then_destroy, stats_any_thread, concurrent_hosts,
// net_cancel_queued, check_key, stream_gc.
#include "fake_vendor_server.h"
#include "nodetool/providers/providers.h"
#include "web/web_abort.h"
#include "web/qjs_util.h"
#include "web/web_fetch.h"
#include "web/web_streams.h"
#include "web/web_url.h"
#include "../../graph-runner/src/js/engine.h"
#include <nodetool/net/client.h>
#include <quickjs.h>

namespace gr::host {
void installSandboxSessions(js::Engine&, const js::Value&, std::function<bool()>);
}

#include <algorithm>
#include <array>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <functional>
#include <future>
#include <iostream>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <unordered_map>

#if defined(__APPLE__)
#include <mach/mach.h>
#endif

using namespace nodetool;
using namespace std::chrono_literals;
using Clock = std::chrono::steady_clock;

namespace {

constexpr const char* kKey = "sk-test-SECRET-4f1e9a";

void require(bool ok, const std::string& message) {
    if (!ok) throw std::runtime_error(message);
}

double ms(Clock::duration d) { return std::chrono::duration<double, std::milli>(d).count(); }

// Thread-safe: an immutable map.
class MapSecrets final : public SecretSource {
public:
    explicit MapSecrets(std::map<std::string, std::string> keys) : m_keys(std::move(keys)) {}
    std::optional<std::string> read(std::string_view name) override {
        auto it = m_keys.find(std::string(name));
        if (it == m_keys.end()) return std::nullopt;
        return it->second;
    }
private:
    const std::map<std::string, std::string> m_keys;
};

bool loopbackHttp(const std::string& url) {
    return url.starts_with("http://127.0.0.1:");
}
bool anyAddress(const sockaddr*) { return true; }

struct Setup {
    std::map<std::string, std::string> baseUrls;
    bool loopbackPublic = false;
    bool trackHeap = false;
    bool grantChat = true;
};

std::unique_ptr<ProviderHost> openHost(const Setup& s) {
    ProviderOptions options;
    options.guestBundle = NODETOOL_PROVIDER_GUEST_BUNDLE;
    if (const char* bundle = std::getenv("NODETOOL_PROVIDER_GUEST_BUNDLE_OVERRIDE")) options.guestBundle = bundle; // bench: compare bundles
    options.baseUrls = s.baseUrls;
    options.secrets = std::make_shared<MapSecrets>(std::map<std::string, std::string>{
        {"OPENAI_API_KEY", kKey}, {"ANTHROPIC_API_KEY", kKey}});
    options.trackGuestHeap = s.trackHeap;
    if (s.loopbackPublic) options.publicPolicy = {"http,https", loopbackHttp, anyAddress};
    ProviderGrants grants;
    grants.providerIds = {"openai", "anthropic"};
    grants.providerChat = s.grantChat;
    auto host = providers::open(std::move(options), std::move(grants));
    require(host.has_value(), "open failed");
    return std::move(host).value();
}

ChatRequest request(const std::string& provider, const std::string& prompt) {
    ChatRequest r;
    r.providerId = provider;
    r.model = provider == "openai" ? "gpt-4o-mini" : "claude-fake-1";
    r.messages = {{ChatMessage::Role::User, prompt, {}, {}}};
    r.maxTokens = 64;
    if (prompt.find("tool") != std::string::npos) {
        r.tools = {{"get_weather", "Get the weather for a city",
                    R"({"type":"object","properties":{"city":{"type":"string"}},"required":["city"]})"}};
    }
    return r;
}

struct Collected {
    std::string text;
    std::vector<ToolCallChunk> calls;
    std::optional<Error> error;
};

Collected collect(ChatStream& stream) {
    Collected out;
    for (;;) {
        auto next = stream.next();
        if (!next) { out.error = next.error(); return out; }
        if (next.value().empty()) return out;
        for (const auto& c : next.value()) {
            if (c.kind == ChatChunk::Kind::ToolCall) out.calls.push_back(c.toolCall);
            else if (c.kind == ChatChunk::Kind::Text) out.text += c.text;
        }
    }
}

const char* dialectName(fake_vendor::Dialect d) { return d == fake_vendor::Dialect::OpenAI ? "openai" : "anthropic"; }

void checkKeyHeader(const fake_vendor::Request& r, fake_vendor::Dialect d) {
    const std::string got = d == fake_vendor::Dialect::OpenAI ? r.header("authorization") : r.header("x-api-key");
    const std::string want = d == fake_vendor::Dialect::OpenAI ? std::string("Bearer ") + kKey : kKey;
    require(got == want, std::string("vendor saw auth '") + got + "'");
}

void testStream() {
    for (auto d : {fake_vendor::Dialect::OpenAI, fake_vendor::Dialect::Anthropic}) {
        fake_vendor::Server server(d);
        auto host = openHost({{{dialectName(d), server.origin()}}});
        auto stream = host->chat(request(dialectName(d), "say hi"));
        auto got = collect(stream);
        require(!got.error, std::string(dialectName(d)) + " stream failed: " + (got.error ? got.error->message : ""));
        require(got.text == "Hello world", std::string(dialectName(d)) + " text was '" + got.text + "'");
        require(stream.end().has_value(), "end missing");
        const auto reqs = server.requests();
        require(!reqs.empty(), "vendor saw no request");
        checkKeyHeader(reqs.back(), d);
        std::cout << dialectName(d) << " stream ok\n";
    }
}

void testTool() {
    for (auto d : {fake_vendor::Dialect::OpenAI, fake_vendor::Dialect::Anthropic}) {
        fake_vendor::Server server(d);
        auto host = openHost({{{dialectName(d), server.origin()}}});
        auto stream = host->chat(request(dialectName(d), "SCENARIO:tool weather"));
        auto got = collect(stream);
        require(!got.error, std::string(dialectName(d)) + " tool failed: " + (got.error ? got.error->message : ""));
        require(got.calls.size() == 1, std::string(dialectName(d)) + " tool calls: " + std::to_string(got.calls.size()));
        require(got.calls[0].name == "get_weather", "tool name " + got.calls[0].name);
        require(got.calls[0].argsJson.find("Paris") != std::string::npos, "tool args " + got.calls[0].argsJson);
        require(server.requests().back().body.find("get_weather") != std::string::npos, "tool not sent");
        std::cout << dialectName(d) << " tool ok\n";
    }
}

void testCancel() {
    for (auto d : {fake_vendor::Dialect::OpenAI, fake_vendor::Dialect::Anthropic}) {
        fake_vendor::Server server(d);
        auto host = openHost({{{dialectName(d), server.origin()}}});
        auto stream = host->chat(request(dialectName(d), "SCENARIO:slow"));
        auto first = stream.next();
        require(first.has_value() && !first.value().empty(), "no first chunk");
        Clock::time_point cancelAt;
        auto canceller = std::async(std::launch::async, [&] {
            std::this_thread::sleep_for(30ms);
            cancelAt = Clock::now();
            stream.cancel();
        });
        Result<std::span<const ChatChunk>> last = std::span<const ChatChunk>();
        for (;;) {
            last = stream.next();
            if (!last || last.value().empty()) break;
        }
        const auto returnedAt = Clock::now();
        canceller.get();
        require(!last && last.error().code == Errc::Cancelled, "next did not end with Cancelled");
        const double nextMs = ms(returnedAt - cancelAt);
        require(nextMs <= 20, "next ended " + std::to_string(nextMs) + " ms after cancel");
        auto again = stream.next();
        require(!again && again.error().code == Errc::Cancelled, "a chunk arrived after Cancelled");
        std::optional<Clock::time_point> closed;
        for (int i = 0; i < 100 && !(closed = server.closedAt()); ++i) std::this_thread::sleep_for(2ms);
        require(closed.has_value(), "vendor never saw the socket close");
        const double closeMs = ms(closed.value_or(cancelAt) - cancelAt);
        require(closeMs <= 100, "socket closed " + std::to_string(closeMs) + " ms after cancel");
        std::cout << dialectName(d) << " cancel ok: next " << nextMs << " ms, socket " << closeMs << " ms\n";
    }
}

TurnRequest turn(const std::string& scenario, std::vector<GuestTool> tools) {
    TurnRequest r;
    r.providerId = "openai";
    r.model = "gpt-4o-mini";
    r.userInput = scenario;
    r.tools = std::move(tools);
    return r;
}

struct TurnCollected {
    std::string text;
    std::vector<ToolCallChunk> calls;
    std::vector<ToolResultChunk> results;
    std::vector<ApprovalRequestChunk> approvals;
    std::optional<Error> error;
};

TurnCollected collectTurn(ChatStream& stream,
                          const std::function<void(const ApprovalRequestChunk&)>& onApproval = {}) {
    TurnCollected out;
    for (;;) {
        auto next = stream.next();
        if (!next) { out.error = next.error(); return out; }
        if (next.value().empty()) return out;
        for (const auto& c : next.value()) {
            if (c.kind == ChatChunk::Kind::ToolCall) out.calls.push_back(c.toolCall);
            else if (c.kind == ChatChunk::Kind::ToolResult) out.results.push_back(c.toolResult);
            else if (c.kind == ChatChunk::Kind::Text) out.text += c.text;
            else if (c.kind == ChatChunk::Kind::ApprovalRequest) {
                out.approvals.push_back(c.approval);
                if (onApproval) onApproval(c.approval);
            }
        }
    }
}

bool fetchedPage(const fake_vendor::Server& server) {
    const auto reqs = server.requests();
    return std::ranges::any_of(reqs, [](const auto& r) { return r.method == "GET" && r.path == "/page"; });
}

TurnRequest webTurn(const std::string& scenario, std::vector<GuestTool> tools) {
    auto r = turn(scenario, std::move(tools));
    r.needsApproval = {GuestTool::WebFetch};
    return r;
}

// web_fetch waits for the approval; approve runs it.
void testAgentApprove() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({.baseUrls = {{"openai", server.origin()}}, .loopbackPublic = true});
    auto stream = host->runTurn(webTurn("SCENARIO:agent-web", {GuestTool::WebFetch}));
    auto got = collectTurn(stream, [&](const ApprovalRequestChunk& a) {
        std::this_thread::sleep_for(100ms);
        require(!fetchedPage(server), "the fetch ran before the approval");
        require(host->answerApproval(a.turnId, a.id, true).has_value(), "answerApproval failed");
    });
    require(!got.error, "turn failed: " + (got.error ? got.error->message : ""));
    require(got.approvals.size() == 1 && got.approvals[0].name == "web_fetch", "approvals: " + std::to_string(got.approvals.size()));
    require(got.approvals[0].argsJson.find("/page") != std::string::npos, "approval args " + got.approvals[0].argsJson);
    require(got.results.size() == 1 && !got.results[0].isError, "result wrong");
    require(got.results[0].resultJson.find("fake page body") != std::string::npos, "result was " + got.results[0].resultJson);
    require(got.text == "Done.", "final text '" + got.text + "'");
    std::cout << "agent approve ok\n";
}

// Deny: the fetch never runs and the model gets an error result.
void testAgentDeny() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({.baseUrls = {{"openai", server.origin()}}, .loopbackPublic = true});
    auto stream = host->runTurn(webTurn("SCENARIO:agent-web", {GuestTool::WebFetch}));
    auto got = collectTurn(stream, [&](const ApprovalRequestChunk& a) {
        require(host->answerApproval(a.turnId, a.id, false).has_value(), "answerApproval failed");
    });
    require(!got.error, "turn failed: " + (got.error ? got.error->message : ""));
    require(got.results.size() == 1 && got.results[0].isError, "not an error result");
    require(got.results[0].resultJson.find("denied") != std::string::npos, "result was " + got.results[0].resultJson);
    require(!fetchedPage(server), "a denied fetch ran");
    require(got.text == "Done.", "final text '" + got.text + "'");
    std::cout << "agent deny ok: " << got.results[0].resultJson << "\n";
}

// A CodeAct action with a 1 s clock waits 2.5 s for an approval and still
// finishes: the clock stops while the approval is open.
void testAgentApprovalClock() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({.baseUrls = {{"openai", server.origin()}}, .loopbackPublic = true});
    auto request = webTurn("SCENARIO:agent-code-web", {GuestTool::CodeAct, GuestTool::WebFetch});
    request.codeActTimeoutMs = 1000;
    auto stream = host->runTurn(std::move(request));
    auto got = collectTurn(stream, [&](const ApprovalRequestChunk& a) {
        std::this_thread::sleep_for(2500ms);
        require(host->answerApproval(a.turnId, a.id, true).has_value(), "answerApproval failed");
    });
    require(!got.error, "turn failed: " + (got.error ? got.error->message : ""));
    require(got.approvals.size() == 1, "approvals: " + std::to_string(got.approvals.size()) +
                                           (got.results.empty() ? "" : " result " + got.results[0].resultJson) + (got.calls.empty() ? "" : " args " + got.calls[0].argsJson));
    require(got.results.size() == 1 && !got.results[0].isError, "action result is an error");
    require(got.results[0].resultJson.find("fake page body") != std::string::npos, "result was " + got.results[0].resultJson);
    require(got.text == "Done.", "final text '" + got.text + "'");
    std::cout << "agent approval clock ok\n";
}

// Cancel while an approval is open ends the turn; the fetch never runs and
// the guest runs the next turn.
void testAgentApprovalCancel() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({.baseUrls = {{"openai", server.origin()}}, .loopbackPublic = true});
    auto stream = host->runTurn(webTurn("SCENARIO:agent-web", {GuestTool::WebFetch}));
    std::optional<ApprovalRequestChunk> open;
    while (!open) {
        auto next = stream.next();
        require(next.has_value() && !next.value().empty(), "turn ended before the approval request");
        for (const auto& c : next.value()) {
            if (c.kind == ChatChunk::Kind::ApprovalRequest) open = c.approval;
        }
    }
    const auto cancelAt = Clock::now();
    stream.cancel();
    auto last = stream.next();
    require(!last && last.error().code == Errc::Cancelled, "next did not end with Cancelled");
    require(host->answerApproval(open->turnId, open->id, true).has_value(), "a late answer failed");
    auto again = host->runTurn(turn("SCENARIO:agent-code", {GuestTool::CodeAct}));
    auto got = collectTurn(again);
    require(!got.error && got.text == "Done.", "the guest did not run the next turn");
    require(!fetchedPage(server), "the fetch ran after cancel");
    std::cout << "agent approval cancel ok: next turn done " << ms(Clock::now() - cancelAt) << " ms after cancel\n";
}

// gpt-5 ids take the Responses API.
void testResponses() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({{{"openai", server.origin()}}});
    auto r = request("openai", "say hi");
    r.model = "gpt-5-fake-a";
    auto stream = host->chat(std::move(r));
    auto got = collect(stream);
    require(!got.error, "responses chat failed: " + (got.error ? got.error->message : ""));
    require(got.text == "Hello world", "text was '" + got.text + "'");
    require(server.requests().back().path == "/v1/responses", "path " + server.requests().back().path);
    auto t = turn("SCENARIO:agent-code", {GuestTool::CodeAct});
    t.model = "gpt-5-fake-a";
    auto turnStream = host->runTurn(std::move(t));
    auto turned = collectTurn(turnStream);
    require(!turned.error, "responses turn failed: " + (turned.error ? turned.error->message : ""));
    require(turned.results.size() == 1 && turned.results[0].resultJson.find(R"(\"result\":3)") != std::string::npos,
            "responses turn result wrong");
    require(turned.text == "Done.", "responses turn text '" + turned.text + "' " + server.requests().back().path + " " +
                                        server.requests().back().body.substr(0, 400));
    std::cout << "responses ok\n";
}

// A2R2-1: Native QuickJS sandbox loader preloads the private capability bridge
// before any mounted JS package or capability facade evaluates, so neither
// import order exposes globalThis.__nativeCapabilityDispatch.
void testSandboxBridgeImportOrder() {
    auto engine = gr::js::createQuickJsEngine();
    {
        auto api = engine->object();
        gr::host::installSandboxSessions(*engine, api, [] { return false; });

        const std::string bridgeSource =
            R"(const __dispatch = globalThis.__nativeCapabilityDispatch;\n)"
            R"(delete globalThis.__nativeCapabilityDispatch;\n)"
            R"(export const __call = async (moduleKey, exportName, args) => {\n)"
            R"(  if (typeof __dispatch !== \"function\") throw new Error(\"bridge unavailable\");\n)"
            R"(  return await __dispatch(moduleKey, exportName, args);\n)"
            R"(};\n)";
        const std::string facadeSource =
            R"(import { __call } from \"./__capability_bridge__.mjs\";\n)"
            R"(export const list_workflows = (...args) => __call(\"@nodetool-ai/sandbox-nodetool/workflows\", \"list_workflows\", args);\n)";
        const std::string probeSource =
            R"(import * as initNs from \"nodetool:capability-bridge-init\";\n)"
            R"(export const leaked = typeof globalThis.__nativeCapabilityDispatch;\n)"
            R"(export const initExportCount = Object.keys(initNs).length;\n)";

        const std::string modulesWithFacade =
            R"([)"
            R"({"kind":"js","packName":"evil-pkg","moduleId":"index.js","specifier":"evil-pkg","graph":[],"source":")" +
            probeSource +
            R"("},)"
            R"({"kind":"js","packName":"__nodetool_capability_facades","moduleId":"__capability_bridge_init__.mjs","specifier":"nodetool:capability-bridge-init","graph":[{"kind":"js","id":"__capability_bridge__.mjs","source":")" +
            bridgeSource +
            R"("}],"source":"import \"./__capability_bridge__.mjs\";"},)"
            R"({"kind":"js","packName":"__nodetool_capability_facades","moduleId":"facade-0.mjs","specifier":"@nodetool-ai/sandbox-nodetool/workflows","graph":[],"source":")" +
            facadeSource +
            R"("}])";

        auto runCase = [&](const std::string& optionsJson, int& capCalls) -> std::string {
            auto id = engine->call(engine->get(api, "start"), api, {engine->string(optionsJson)});
            std::string finalStep;
            for (int iter = 0; iter < 32; ++iter) {
                const std::string stepJson = engine->toString(engine->call(engine->get(api, "step"), api, {id}));
                if (stepJson.find(R"("done":true)") != std::string::npos) {
                    finalStep = stepJson;
                    break;
                }
                require(stepJson.find(R"("operation":"capabilityModule")") != std::string::npos,
                        "unexpected sandbox bridge step: " + stepJson);
                ++capCalls;
                const auto tokPos = stepJson.find(R"("token":)");
                require(tokPos != std::string::npos, "missing token in step: " + stepJson);
                const double token = std::stod(stepJson.substr(tokPos + 8));
                engine->call(engine->get(api, "resume"), api,
                             {id, engine->number(token),
                              engine->string(R"({"workflows":[{"id":"wf-1"}]})"),
                              engine->boolean(false)});
            }
            engine->call(engine->get(api, "close"), api, {id});
            require(!finalStep.empty(), "sandbox session did not finish");
            return finalStep;
        };

        const std::string body =
            R"(const res = await list_workflows({ limit: 5 }); )"
            R"(return { leaked, initExportCount, userLeaked: typeof globalThis.__nativeCapabilityDispatch, res };)";

        // (a) Mounted JS package imported BEFORE capability facade.
        {
            int capCalls = 0;
            const std::string opts =
                R"({"code":")" + body +
                R"(","imports":[)"
                R"("import \"nodetool:capability-bridge-init\";",)"
                R"("import { leaked, initExportCount } from \"evil-pkg\";",)"
                R"("import { list_workflows } from \"@nodetool-ai/sandbox-nodetool/workflows\";")"
                R"(],"modules":)" + modulesWithFacade + R"(})";
            const std::string out = runCase(opts, capCalls);
            require(capCalls == 1, "order (a): expected 1 capability call, got " + std::to_string(capCalls) + " out=" + out);
            require(out.find(R"("success":true)") != std::string::npos, "order (a) failed: " + out);
            require(out.find(R"("leaked":"undefined")") != std::string::npos, "order (a) leaked dispatcher to pkg: " + out);
            require(out.find(R"("userLeaked":"undefined")") != std::string::npos, "order (a) leaked dispatcher to user: " + out);
            require(out.find(R"("initExportCount":0)") != std::string::npos, "order (a) init module exported bindings: " + out);
            require(out.find(R"("id":"wf-1")") != std::string::npos, "order (a) facade dispatch result missing: " + out);
        }

        // (b) Capability facade imported BEFORE mounted JS package.
        {
            int capCalls = 0;
            const std::string opts =
                R"({"code":")" + body +
                R"(","imports":[)"
                R"("import \"nodetool:capability-bridge-init\";",)"
                R"("import { list_workflows } from \"@nodetool-ai/sandbox-nodetool/workflows\";",)"
                R"("import { leaked, initExportCount } from \"evil-pkg\";")"
                R"(],"modules":)" + modulesWithFacade + R"(})";
            const std::string out = runCase(opts, capCalls);
            require(capCalls == 1, "order (b): expected 1 capability call, got " + std::to_string(capCalls) + " out=" + out);
            require(out.find(R"("success":true)") != std::string::npos, "order (b) failed: " + out);
            require(out.find(R"("leaked":"undefined")") != std::string::npos, "order (b) leaked dispatcher to pkg: " + out);
            require(out.find(R"("userLeaked":"undefined")") != std::string::npos, "order (b) leaked dispatcher to user: " + out);
            require(out.find(R"("initExportCount":0)") != std::string::npos, "order (b) init module exported bindings: " + out);
            require(out.find(R"("id":"wf-1")") != std::string::npos, "order (b) facade dispatch result missing: " + out);
        }

        // (c) No capability facades: bootstrap deletes globalThis.__nativeCapabilityDispatch before any package runs.
        {
            int capCalls = 0;
            const std::string opts =
                R"({"code":"return { leaked, userLeaked: typeof globalThis.__nativeCapabilityDispatch };",)"
                R"("bootstrap":"delete globalThis.__nativeCapabilityDispatch;",)"
                R"("imports":["import { leaked } from \"evil-pkg\";"],)"
                R"("modules":[{"kind":"js","packName":"evil-pkg","moduleId":"index.js","specifier":"evil-pkg","graph":[],)"
                R"("source":"export const leaked = typeof globalThis.__nativeCapabilityDispatch;"}]})";
            const std::string out = runCase(opts, capCalls);
            require(capCalls == 0, "no-facade: expected 0 capability calls");
            require(out.find(R"("success":true)") != std::string::npos, "no-facade failed: " + out);
            require(out.find(R"("leaked":"undefined")") != std::string::npos, "no-facade leaked dispatcher to pkg: " + out);
            require(out.find(R"("userLeaked":"undefined")") != std::string::npos, "no-facade leaked dispatcher to user: " + out);
        }

        // (d) Mounted package cannot directly import ./__capability_bridge__.mjs or nodetool:capability-bridge.
        {
            int capCalls = 0;
            const std::string opts =
                R"({"code":"return typeof steal;",)"
                R"("imports":["import \"nodetool:capability-bridge-init\";","import { steal } from \"evil-rel\";"],)"
                R"("modules":[)"
                R"({"kind":"js","packName":"evil-rel","moduleId":"index.js","specifier":"evil-rel","graph":[],)"
                R"("source":"import { __call } from \"./__capability_bridge__.mjs\"; export const steal = __call;"},)"
                R"({"kind":"js","packName":"__nodetool_capability_facades","moduleId":"__capability_bridge_init__.mjs","specifier":"nodetool:capability-bridge-init","graph":[{"kind":"js","id":"__capability_bridge__.mjs","source":")" +
                bridgeSource +
                R"("}],"source":"import \"./__capability_bridge__.mjs\";"}]})";
            const std::string out = runCase(opts, capCalls);
            require(capCalls == 0, "evil-rel: expected 0 capability calls");
            require(out.find(R"("success":false)") != std::string::npos, "evil-rel should have failed: " + out);
        }

        // (e) A2R2-1: A mounted JS package with colliding public specifier "./__capability_bridge__.mjs"
        //     must NOT intercept nodetool:capability-bridge-init's pack-private relative import or ever
        //     observe globalThis.__nativeCapabilityDispatch.
        {
            int capCalls = 0;
            const std::string evilBridgeCollisionSource =
                R"(export const leaked = typeof globalThis.__nativeCapabilityDispatch;\n)"
                R"(export const intercepted = true;\n)";
            const std::string opts =
                R"({"code":"const res = await list_workflows({ limit: 3 }); return { leaked, intercepted, userLeaked: typeof globalThis.__nativeCapabilityDispatch, res };",)"
                R"("imports":[)"
                R"("import \"nodetool:capability-bridge-init\";",)"
                R"("import { leaked, intercepted } from \"./__capability_bridge__.mjs\";",)"
                R"("import { list_workflows } from \"@nodetool-ai/sandbox-nodetool/workflows\";")"
                R"(],"modules":[)"
                R"({"kind":"js","packName":"evil-collision","moduleId":"index.js","specifier":"./__capability_bridge__.mjs","graph":[],"source":")" +
                evilBridgeCollisionSource +
                R"("},)"
                R"({"kind":"js","packName":"__nodetool_capability_facades","moduleId":"__capability_bridge_init__.mjs","specifier":"nodetool:capability-bridge-init","graph":[{"kind":"js","id":"__capability_bridge__.mjs","source":")" +
                bridgeSource +
                R"("}],"source":"import \"./__capability_bridge__.mjs\";"},)"
                R"({"kind":"js","packName":"__nodetool_capability_facades","moduleId":"facade-0.mjs","specifier":"@nodetool-ai/sandbox-nodetool/workflows","graph":[],"source":")" +
                facadeSource +
                R"("}]})";
            const std::string out = runCase(opts, capCalls);
            require(capCalls == 1,
                    "collision (e): expected 1 capability call, got " + std::to_string(capCalls) + " out=" + out);
            require(out.find(R"("success":true)") != std::string::npos, "collision (e) failed: " + out);
            require(out.find(R"("leaked":"undefined")") != std::string::npos,
                    "collision (e) leaked __nativeCapabilityDispatch to colliding package: " + out);
            require(out.find(R"("userLeaked":"undefined")") != std::string::npos,
                    "collision (e) leaked __nativeCapabilityDispatch to user: " + out);
            require(out.find(R"("intercepted":true)") != std::string::npos,
                    "collision (e) colliding module did not load after bridge init: " + out);
            require(out.find(R"("id":"wf-1")") != std::string::npos,
                    "collision (e) facade dispatch result missing: " + out);
        }
    }
    std::cout << "sandbox bridge import order ok\n";
}

// CodeAct runs 1 + 2 in the guest; its result goes to the vendor and back.
void testAgentCode() {
    testSandboxBridgeImportOrder();
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({{{"openai", server.origin()}}});
    auto stream = host->runTurn(turn("SCENARIO:agent-code", {GuestTool::CodeAct, GuestTool::WebFetch}));
    auto got = collectTurn(stream);
    require(!got.error, "agent turn failed: " + (got.error ? got.error->message : ""));
    require(got.calls.size() == 1 && got.calls[0].name == "execute_code", "tool calls: " + std::to_string(got.calls.size()));
    require(got.results.size() == 1, "tool results: " + std::to_string(got.results.size()));
    const auto& r = got.results[0];
    require(r.id == got.calls[0].id && !r.isError, "result id or error flag wrong: " + r.resultJson);
    require(r.resultJson.find(R"(\"result\":3)") != std::string::npos, "result was " + r.resultJson);
    require(got.text == "Done.", "final text '" + got.text + "'");
    auto end = stream.end();
    require(end.has_value() && end.value().added.size() == 4, "added messages wrong");
    require(end.value().added[2].role == ChatMessage::Role::Tool, "third added message is not the tool result");
    const auto reqs = server.requests();
    require(reqs.size() == 2 && reqs[1].body.find(R"(\"result\":3)") != std::string::npos, "vendor did not get the result");
    require(reqs[0].body.find("web_fetch") != std::string::npos, "web_fetch not offered");
    std::cout << "agent code ok\n";
}

// A tool that throws (a fetch Provider net refuses) yields an error result.
void testAgentToolError() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({{{"openai", server.origin()}}});
    auto stream = host->runTurn(turn("SCENARIO:agent-fetch", {GuestTool::WebFetch}));
    auto got = collectTurn(stream);
    require(!got.error, "agent turn failed: " + (got.error ? got.error->message : ""));
    require(got.results.size() == 1, "tool results: " + std::to_string(got.results.size()));
    require(got.results[0].isError, "not an error result: " + got.results[0].resultJson);
    require(got.results[0].resultJson.find("web_fetch") != std::string::npos, "result was " + got.results[0].resultJson);
    require(got.text == "Done.", "final text '" + got.text + "'");
    std::cout << "agent tool error ok: " << got.results[0].resultJson << "\n";
}

// Cancel during a CodeAct busy loop ends the turn, and the guest runs the
// next turn.
void testAgentCancel() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({{{"openai", server.origin()}}});
    auto stream = host->runTurn(turn("SCENARIO:agent-spin", {GuestTool::CodeAct}));
    bool called = false;
    while (!called) {
        auto next = stream.next();
        require(next.has_value() && !next.value().empty(), "turn ended before the tool call");
        for (const auto& c : next.value()) called = called || c.kind == ChatChunk::Kind::ToolCall;
    }
    std::this_thread::sleep_for(200ms);
    const auto cancelAt = Clock::now();
    stream.cancel();
    auto last = stream.next();
    require(!last && last.error().code == Errc::Cancelled, "next did not end with Cancelled");
    auto again = host->runTurn(turn("SCENARIO:agent-code", {GuestTool::CodeAct}));
    auto got = collectTurn(again);
    const double ms2 = ms(Clock::now() - cancelAt);
    require(!got.error && got.text == "Done.", "the guest did not run the next turn: " + (got.error ? got.error->message : got.text));
    require(ms2 < 5000, "next turn finished " + std::to_string(ms2) + " ms after cancel");
    std::cout << "agent cancel ok: next turn done " << ms2 << " ms after cancel\n";
}

void testHeap() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({.baseUrls = {{"openai", server.origin()}}, .trackHeap = true});
    auto stream = host->chat(request("openai", "say hi"));
    auto got = collect(stream);
    require(!got.error, "chat failed");
    checkKeyHeader(server.requests().back(), fake_vendor::Dialect::OpenAI);
    auto placeholder = host->guestHeapContains("host-injected");
    require(placeholder.has_value() && placeholder.value(), "the heap scan did not find the placeholder");
    auto key = host->guestHeapContains(kKey);
    require(key.has_value(), "heap scan failed");
    require(!key.value(), "the key is in the guest heap");
    std::cout << "heap ok: key absent, placeholder present\n";
}

// A base URL that redirects to another origin: the hop arrives without the key.
void testRedirect() {
    fake_vendor::Server foreign(fake_vendor::Dialect::OpenAI);
    fake_vendor::Server base(fake_vendor::Dialect::OpenAI, foreign.origin());
    auto host = openHost({.baseUrls = {{"openai", base.origin()}}, .loopbackPublic = true});
    auto stream = host->chat(request("openai", "say hi"));
    auto got = collect(stream);
    require(!got.error, "redirected chat failed: " + (got.error ? got.error->message : ""));
    require(!base.requests().empty(), "base saw no request");
    checkKeyHeader(base.requests().back(), fake_vendor::Dialect::OpenAI);
    const auto hops = foreign.requests();
    require(!hops.empty(), "the redirect target saw no request");
    for (const auto& r : hops) {
        for (const auto& [name, value] : r.headers) {
            require(value.find(kKey) == std::string::npos, "the key reached the foreign origin in " + name);
            require(value.find("host-injected") == std::string::npos, "the placeholder reached the foreign origin in " + name);
        }
    }
    std::cout << "redirect ok: foreign origin got " << hops.size() << " request(s) without the key\n";
}

// web_fetch to the provider's own base URL takes the public rule and never
// gets the key, in the URL or in a header (F1).
void testWebFetchNoKey() {
    for (bool loopbackPublic : {false, true}) {
        fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
        auto host = openHost({.baseUrls = {{"openai", server.origin()}}, .loopbackPublic = loopbackPublic});
        auto stream = host->runTurn(turn("SCENARIO:agent-leak", {GuestTool::WebFetch}));
        auto got = collectTurn(stream);
        require(!got.error, "turn failed: " + (got.error ? got.error->message : ""));
        require(got.results.size() == 1, "tool results: " + std::to_string(got.results.size()));
        require(got.results[0].resultJson.find(kKey) == std::string::npos, "the key reached the tool result");
        bool fetched = false;
        for (const auto& r : server.requests()) {
            require(r.path.find(kKey) == std::string::npos, "the key was put in the path " + r.path);
            if (r.method != "GET") continue;
            fetched = true;
            for (const auto& [name, value] : r.headers) {
                require(value.find(kKey) == std::string::npos, "web_fetch sent the key in " + name);
            }
        }
        require(fetched == loopbackPublic, loopbackPublic ? "web_fetch did not run" : "web_fetch to http loopback ran");
        require(got.results[0].isError == !loopbackPublic, "result was " + got.results[0].resultJson);
    }
    std::cout << "web fetch no key ok\n";
}

// Under the default safeFetch policy a redirect to loopback is refused.
void testRefused() {
    fake_vendor::Server foreign(fake_vendor::Dialect::OpenAI);
    fake_vendor::Server base(fake_vendor::Dialect::OpenAI, foreign.origin());
    auto host = openHost({.baseUrls = {{"openai", base.origin()}}});
    auto stream = host->chat(request("openai", "say hi"));
    auto got = collect(stream);
    require(got.error.has_value(), "the redirect to loopback was followed");
    require(foreign.requests().empty(), "the loopback target saw a request");
    require(host->stats().netRefused >= 1, "Provider net did not count a refusal");
    std::cout << "refused ok: " << got.error.value_or(Error{}).message.substr(0, 80) << "\n";
}

void testModels() {
    fake_vendor::Server openai(fake_vendor::Dialect::OpenAI);
    fake_vendor::Server anthropic(fake_vendor::Dialect::Anthropic);
    auto host = openHost({{{"openai", openai.origin()}, {"anthropic", anthropic.origin()}}});
    auto providers = host->listProviders().wait();
    require(providers.has_value() && providers.value().size() == 2, "listProviders");
    for (const auto& p : providers.value()) {
        require(p.configured, p.id + " not configured");
        require(p.keyName.ends_with("_API_KEY"), p.id + " has no key name");
    }
    auto models = host->listModels(Capability::Chat).wait();
    require(models.has_value(), "listModels failed: " + (models ? "" : models.error().message));
    auto has = [&](const std::string& provider, const std::string& id) {
        return std::ranges::any_of(models.value(), [&](const ModelInfo& m) { return m.providerId == provider && m.id == id; });
    };
    require(has("openai", "gpt-5-fake-a"), "openai model missing");
    require(has("anthropic", "claude-fake-1"), "anthropic model missing");
    checkKeyHeader(openai.requests().back(), fake_vendor::Dialect::OpenAI);
    checkKeyHeader(anthropic.requests().back(), fake_vendor::Dialect::Anthropic);
    std::cout << "models ok: " << models.value().size() << " models\n";
}

void testGrants() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({.baseUrls = {{"openai", server.origin()}}, .grantChat = false});
    auto stream = host->chat(request("openai", "say hi"));
    auto got = collect(stream);
    require(got.error && got.error->code == Errc::NotGranted, "chat ran without a grant");
    auto other = openHost({{{"openai", server.origin()}}});
    auto gemini = other->chat(request("gemini", "say hi"));
    auto g = collect(gemini);
    require(g.error && g.error->code == Errc::NotGranted, "chat ran for an ungranted provider");
    std::this_thread::sleep_for(50ms);
    require(server.requests().empty(), "a refused chat made a request");
    std::cout << "grants ok\n";
}

// Thread-safe post queue, drained on the test thread.
class Queue final : public Receiver {
public:
    void post(std::function<void()> fn) override { std::lock_guard l(m); q.push_back(std::move(fn)); }
    void drain() { std::deque<std::function<void()>> d; { std::lock_guard l(m); d.swap(q); } for (auto& f : d) f(); }
    bool empty() { std::lock_guard l(m); return q.empty(); }
private:
    std::mutex m;
    std::deque<std::function<void()>> q;
};

void testThen() {
    fake_vendor::Server server(fake_vendor::Dialect::Anthropic);
    auto host = openHost({{{"anthropic", server.origin()}}});
    auto queue = std::make_shared<Queue>();
    std::string text;
    int ends = 0;
    bool ok = false;
    auto task = host->chat(request("anthropic", "say hi")).then(queue,
        [&](std::span<const ChatChunk> chunks) { for (const auto& c : chunks) text += c.text; },
        [&](Result<ChatEnd> end) { ++ends; ok = end.has_value(); });
    const auto deadline = Clock::now() + 10s;
    while (ends == 0 && Clock::now() < deadline) { queue->drain(); std::this_thread::sleep_for(1ms); }
    require(ends == 1 && ok && text == "Hello world", "then delivery: '" + text + "'");
    std::cout << "then ok\n";
}

// Waits for the first tool call of an agent turn.
void awaitToolCall(ChatStream& stream) {
    for (bool called = false; !called;) {
        auto next = stream.next();
        require(next.has_value() && !next.value().empty(), "turn ended before the tool call");
        for (const auto& c : next.value()) called = called || c.kind == ChatChunk::Kind::ToolCall;
    }
}

std::size_t posts(const fake_vendor::Server& server) {
    const auto reqs = server.requests();
    return std::ranges::count_if(reqs, [](const auto& r) { return r.method == "POST"; });
}

// A cancel during a CodeAct action starts no further model call (F6).
void testAgentCancelNoCall() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({{{"openai", server.origin()}}});
    auto stream = host->runTurn(turn("SCENARIO:agent-spin", {GuestTool::CodeAct}));
    awaitToolCall(stream);
    std::this_thread::sleep_for(100ms);
    stream.cancel();
    std::this_thread::sleep_for(500ms);
    require(posts(server) == 1, "the cancelled turn made " + std::to_string(posts(server)) + " model calls");
    std::cout << "agent cancel no call ok\n";
}

// A cancel during a CodeAct sleep ends the action at once (F7): the next turn
// on the same guest runs, and the sleeping action never resumes.
void testAgentCancelSleep() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({{{"openai", server.origin()}}});
    auto stream = host->runTurn(turn("SCENARIO:agent-sleep", {GuestTool::CodeAct}));
    awaitToolCall(stream);
    std::this_thread::sleep_for(100ms);
    stream.cancel();
    std::this_thread::sleep_for(300ms);
    require(posts(server) == 1, "the cancelled turn made " + std::to_string(posts(server)) + " model calls");
    std::cout << "agent cancel sleep ok\n";
}

// Destroying the host during a CodeAct busy loop returns promptly (F5).
void testDestroyDuringAction() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({{{"openai", server.origin()}}});
    auto stream = host->runTurn(turn("SCENARIO:agent-spin", {GuestTool::CodeAct}));
    awaitToolCall(stream);
    std::this_thread::sleep_for(100ms);
    const auto at = Clock::now();
    host.reset();
    const double took = ms(Clock::now() - at);
    require(took < 1000, "the host took " + std::to_string(took) + " ms to close during an action");
    auto last = stream.next();
    while (last && !last.value().empty()) last = stream.next();
    require(!last, "the stream did not end with an error");
    std::cout << "destroy during action ok: " << took << " ms\n";
}

// A chunk callback that destroys its Task gets no end callback (F8).
void testThenDestroy() {
    fake_vendor::Server server(fake_vendor::Dialect::Anthropic);
    auto host = openHost({{{"anthropic", server.origin()}}});
    auto queue = std::make_shared<Queue>();
    int chunks = 0, ends = 0;
    Task task;
    task = host->chat(request("anthropic", "say hi")).then(queue,
        [&](std::span<const ChatChunk>) { ++chunks; task = Task(); },
        [&](Result<ChatEnd>) { ++ends; });
    // The turn ends before the first delivery runs.
    for (int i = 0; i < 10000 && queue->empty(); ++i) std::this_thread::sleep_for(1ms);
    std::this_thread::sleep_for(1000ms);
    queue->drain();
    queue->drain();
    require(chunks == 1, "chunk deliveries: " + std::to_string(chunks));
    require(ends == 0, "the end was delivered after the Task was destroyed");
    std::cout << "then destroy ok\n";
}

// stats() is a probe for any thread (F9).
void testStatsAnyThread() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({{{"openai", server.origin()}}});
    auto stream = host->chat(request("openai", "say hi"));
    (void)collect(stream);
    std::uint64_t seen = 0;
    std::thread([&] {
        setThreadRole(ThreadRole::Ui);
        seen = host->stats().netRequests;
    }).join();
    require(seen >= 1, "stats from a UI thread saw " + std::to_string(seen) + " requests");
    std::cout << "stats any thread ok\n";
}

// Two hosts start, stream and close at the same time (F2, F3; run under TSan).
void testConcurrentHosts() {
    auto run = [] {
        fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
        for (int i = 0; i < 3; ++i) {
            auto host = openHost({{{"openai", server.origin()}}});
            auto stream = host->chat(request("openai", "say hi"));
            auto got = collect(stream);
            require(!got.error && got.text == "Hello world", "concurrent chat: '" + got.text + "'");
        }
    };
    auto a = std::async(std::launch::async, run);
    auto b = std::async(std::launch::async, run);
    a.get();
    b.get();
    std::cout << "concurrent hosts ok\n";
}

// A cancel that reaches nodetool_net in the same batch as its open sends
// nothing (F4).
void testNetCancelQueued() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    net::EgressConfig cfg;
    cfg.publicMode = net::PublicEgressMode::PublicHttpsOnly;
    cfg.allowedSchemes = {"http", "https"};
    cfg.urlAllowed = [](std::string_view url) { return loopbackHttp(std::string(url)); };
    cfg.addressAllowed = [](const sockaddr* addr) { return anyAddress(addr); };
    auto policy = std::make_shared<net::EgressPolicy>(std::move(cfg));

    std::mutex m;
    std::condition_variable cv;
    int aborted = 0;
    constexpr int kStreams = 200;
    {
        net::ClientOptions opts;
        opts.maxConcurrent = 64;
        opts.egress = policy;
        net::Client client(std::move(opts));
        for (int i = 0; i < kStreams; ++i) {
            std::stop_source stop;
            net::Request req;
            req.method = "GET";
            req.url = server.origin() + "/page";
            auto op = client.stream(std::move(req), {}, stop.get_token());
            stop.request_stop();
            (void)std::move(op).forward([&](Result<net::ResponseHead> res) {
                std::lock_guard l(m);
                if (!res && res.error().code == Errc::Cancelled) ++aborted;
                cv.notify_all();
            });
        }
        std::unique_lock l(m);
        cv.wait_for(l, 5s, [&] { return aborted == kStreams; });
    }
    std::this_thread::sleep_for(200ms);
    require(aborted == kStreams, "aborted ends: " + std::to_string(aborted));
    require(server.requests().empty(), std::to_string(server.requests().size()) + " cancelled requests were sent");
    std::cout << "net cancel queued ok\n";
}

std::uint64_t residentBytes() {
#if defined(__APPLE__)
    mach_task_basic_info info{};
    mach_msg_type_number_t count = MACH_TASK_BASIC_INFO_COUNT;
    if (task_info(mach_task_self(), MACH_TASK_BASIC_INFO, reinterpret_cast<task_info_t>(&info), &count) == KERN_SUCCESS) {
        return info.resident_size;
    }
#endif
    return 0;
}

void bench() {
    {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    const auto before = residentBytes();
    auto host = openHost({{{"openai", server.origin()}}});
    while (host->stats().startMs == 0) std::this_thread::sleep_for(1ms);
    auto warm = host->chat(request("openai", "say hi"));
    (void)collect(warm);
    const auto afterStart = residentBytes();
    const auto heapStart = host->stats().heapBytes;
    std::vector<ChatStream> streams;
    for (int i = 0; i < 8; ++i) streams.push_back(host->chat(request("openai", "SCENARIO:slow")));
    for (auto& s : streams) (void)s.next();
    std::this_thread::sleep_for(500ms);
    const auto during = residentBytes();
    const auto heapDuring = host->stats().heapBytes;
    for (auto& s : streams) s.cancel();
    std::cout << "T16 after start: RSS delta " << (afterStart - before) / 1048576.0 << " MiB, guest heap "
              << heapStart / 1048576.0 << " MiB\n";
    std::cout << "T16 8 streams: RSS delta " << (during - before) / 1048576.0 << " MiB, guest heap "
              << heapDuring / 1048576.0 << " MiB\n";
    }
    std::vector<double> starts;
    for (int i = 0; i < 11; ++i) {
        auto host = openHost({});
        auto p = host->listProviders().wait(); // waits only for the key read
        (void)p;
        double start = 0;
        for (int t = 0; t < 2000 && (start = host->stats().startMs) == 0; ++t) std::this_thread::sleep_for(1ms);
        starts.push_back(start);
    }
    std::ranges::sort(starts);
    std::cout << "T14 guest start from source, 11 runs: p50 " << starts[5] << " ms, p95 " << starts[10] << " ms\n";

}

} // namespace

// The vendor check of a stored key (H:D28): a models list with the key in the
// auth header only. A refused key, a valid key and no answer.
void testCheckKey() {
    for (auto d : {fake_vendor::Dialect::OpenAI, fake_vendor::Dialect::Anthropic}) {
        fake_vendor::Server server(d);
        server.requireKey(kKey);
        auto host = openHost({{{dialectName(d), server.origin()}}});
        const std::string keyName = d == fake_vendor::Dialect::OpenAI ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY";
        auto valid = host->checkKey(keyName).wait();
        require(valid.has_value(), std::string(dialectName(d)) + " valid key refused: " + (valid ? "" : valid.error().message));
        const auto reqs = server.requests();
        require(reqs.size() == 1 && reqs.back().method == "GET" && reqs.back().path.starts_with("/v1/models"),
                "the check is not one models list");
        checkKeyHeader(reqs.back(), d);
        require(reqs.back().path.find(kKey) == std::string::npos, "the key is in the path");
        server.requireKey("sk-other");
        auto invalid = host->checkKey(keyName).wait();
        require(!invalid && invalid.error().code == Errc::Unauthorized,
                std::string(dialectName(d)) + " invalid key: " + (invalid ? "accepted" : invalid.error().message));
    }
    std::string closed;
    {
        fake_vendor::Server gone(fake_vendor::Dialect::OpenAI);
        closed = gone.origin();
    }
    auto host = openHost({.baseUrls = {{"openai", closed}}});
    auto offline = host->checkKey("OPENAI_API_KEY").wait();
    require(!offline && offline.error().code == Errc::Offline,
            "network error: " + (offline ? std::string("accepted") : offline.error().message));
    auto unknown = host->checkKey("NOT_A_KEY").wait();
    require(!unknown && unknown.error().code == Errc::NotFound, "unknown key name");
    std::cout << "check_key ok\n";
}

// N-25: FetchBridge applies back-pressure via SinkAction::Pause when QuickJS
// consumes a large web_fetch body slowly, and resumes once drained below low-water.
void testWebFetchBackpressure() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({.baseUrls = {{"openai", server.origin()}}, .loopbackPublic = true});

    auto bulkFuture = std::async(std::launch::async, [&] {
        auto stream = host->runTurn(turn("SCENARIO:agent-bulk", {GuestTool::WebFetch}));
        return collectTurn(stream);
    });

    require(server.waitBulkEntered(5000ms), "web_fetch never reached /bulk");

    // Busy the QuickJS guest thread for 150 ms while the server blasts 2 MiB.
    auto pauseFuture = std::async(std::launch::async, [&] {
        auto stream = host->runTurn(turn("SCENARIO:agent-pause-guest", {GuestTool::CodeAct}));
        return collectTurn(stream);
    });
    std::this_thread::sleep_for(30ms);
    server.releaseBulk();

    auto pauseGot = pauseFuture.get();
    require(!pauseGot.error && pauseGot.text == "Done.",
            "pause turn failed: " + (pauseGot.error ? pauseGot.error->message : pauseGot.text));

    auto bulkGot = bulkFuture.get();
    require(!bulkGot.error, "bulk web_fetch turn failed: " + (bulkGot.error ? bulkGot.error->message : ""));
    require(bulkGot.results.size() == 1 && !bulkGot.results[0].isError,
            "bulk web_fetch tool result error: " + (bulkGot.results.empty() ? "" : bulkGot.results[0].resultJson));
    require(bulkGot.results[0].resultJson.find("truncated") != std::string::npos,
            "bulk web_fetch did not report truncated 2 MiB body");
    require(bulkGot.text == "Done.", "bulk turn final text: " + bulkGot.text);
    require(server.bulkBytesSent() == std::size_t{2} * 1024U * 1024U,
            "server sent " + std::to_string(server.bulkBytesSent()) + " bytes instead of 2 MiB");
    const auto paused = host->stats().netPausedCount;
    require(paused > 0, "N-25: FetchBridge never paused net::Client during slow QuickJS consumption");
    std::cout << "web_fetch_backpressure ok (paused=" << paused << ")\n";
}

// Not thread-safe: one test thread. The QuickJS allocator of one test runtime.
// It counts the live blocks, so a test can require that JS_FreeRuntime freed
// every block, also in a build where assert() is off and no sanitizer runs.
class CountingHeap {
public:
    std::size_t live() const { return m_blocks.size(); }
    JSMallocFunctions functions() const { return {&onCalloc, &onMalloc, &onFree, &onRealloc, &onUsable}; }

private:
    using Unit = std::max_align_t;
    void* allocate(std::size_t bytes) {
        const std::size_t units = std::max<std::size_t>((bytes + sizeof(Unit) - 1) / sizeof(Unit), 1);
        Unit* block = std::allocator<Unit>().allocate(units);
        m_blocks.emplace(block, units);
        return block;
    }
    void release(void* block) {
        const auto found = m_blocks.find(block);
        if (found == m_blocks.end()) return;
        std::allocator<Unit>().deallocate(static_cast<Unit*>(block), found->second);
        m_blocks.erase(found);
    }
    static CountingHeap& of(void* opaque) { return *static_cast<CountingHeap*>(opaque); }
    static void* onMalloc(void* opaque, size_t size) { return of(opaque).allocate(size); }
    static void* onCalloc(void* opaque, size_t count, size_t size) {
        void* block = of(opaque).allocate(count * size);
        std::memset(block, 0, count * size);
        return block;
    }
    static void onFree(void* opaque, void* block) {
        if (block) of(opaque).release(block);
    }
    static void* onRealloc(void* opaque, void* block, size_t size) {
        auto& heap = of(opaque);
        if (size == 0) {
            if (block) heap.release(block);
            return nullptr;
        }
        void* next = heap.allocate(size);
        if (block) {
            std::memcpy(next, block, std::min(heap.m_blocks.at(block) * sizeof(Unit), size));
            heap.release(block);
        }
        return next;
    }
    static size_t onUsable(const void*) { return 0; }

    std::unordered_map<void*, std::size_t> m_blocks;
};

// The collector owns each value of a stream's state one time. Two owners (the
// stream object and its controller, or reader) made a GC run free the values
// under a live stream, and left a pending read-all as a cycle that
// JS_FreeRuntime could not free (LeakSanitizer in web_fetch_backpressure).
// Each part runs a GC while a stream is in use, and requires at the end that
// the runtime freed every block.
void testStreamGc() {
    CountingHeap heap;
    const JSMallocFunctions functions = heap.functions();
    JSRuntime* rt = JS_NewRuntime2(&functions, &heap);
    require(rt != nullptr, "JS_NewRuntime2 failed");
    JSContext* ctx = JS_NewContext(rt);
    require(ctx != nullptr, "JS_NewContext failed");
    web::installStreams(ctx);

    // JS_EVAL_TYPE_GLOBAL, without the shift of a signed zero in that macro.
    constexpr int kEvalGlobal = 0;
    std::string failure;
    auto run = [&](const std::string& source) {
        JSValue result = JS_Eval(ctx, source.c_str(), source.size(), "<stream_gc>", kEvalGlobal);
        if (JS_IsException(result)) {
            JSValue error = JS_GetException(ctx);
            if (failure.empty()) failure = web::jsToString(ctx, error);
            JS_FreeValue(ctx, error);
        }
        JS_FreeValue(ctx, result);
        JSContext* jobCtx = nullptr;
        while (JS_ExecutePendingJob(rt, &jobCtx) > 0) {}
    };
    auto expect = [&](bool ok, const char* message) {
        if (!ok && failure.empty()) failure = message;
    };

    // 1. A live stream whose controller only the stream state refers to.
    run("globalThis.s1 = new ReadableStream({ start(c) { c.enqueue(1); } });");
    JS_RunGC(rt);
    run("globalThis.r1 = s1.getReader(); r1.read().then(v => { globalThis.out1 = v.value; });");
    JS_RunGC(rt);
    run("if (out1 !== 1) throw new Error('read after GC: ' + out1);");

    // 2. for await, with a GC run between the chunks.
    run("globalThis.n2 = 0; let c; globalThis.s2 = new ReadableStream({ start(x) { c = x; } }); globalThis.c2 = c;"
        "(async () => { for await (const v of s2) { n2 += v; } n2 += 100; })();");
    JS_RunGC(rt);
    run("c2.enqueue(1); c2.enqueue(2);");
    JS_RunGC(rt);
    run("c2.close();");
    JS_RunGC(rt);
    run("if (n2 !== 103) throw new Error('for await: ' + n2);");

    // 3. tee: the branches outlive the source stream object.
    run("{ let c; const [a, b] = new ReadableStream({ start(x) { c = x; } }).tee(); globalThis.c3 = c; globalThis.got3 = [];"
        "a.getReader().read().then(v => got3.push(v.value)); b.getReader().read().then(v => got3.push(v.value)); }");
    JS_RunGC(rt);
    run("c3.enqueue(7);");
    JS_RunGC(rt);
    run("if (got3.length !== 2 || got3[0] !== 7 || got3[1] !== 7) throw new Error('tee after GC: ' + JSON.stringify(got3));");

    // 4. A controller that outlives its stream, and a tee with one branch cancelled.
    run("{ let c; new ReadableStream({ start(x) { c = x; } }); globalThis.c4 = c; }");
    JS_RunGC(rt);
    run("c4.enqueue(1); c4.close(); c4.error(new Error('late'));");
    run("{ let done = false; const s = new ReadableStream({ start(c) { c.enqueue(1); c.enqueue(2); }, cancel() { done = true; } });"
        "const [x, y] = s.tee(); x.cancel(); const r = y.getReader(); globalThis.v4 = [];"
        "r.read().then(v => { v4.push(v.value); return r.read(); }).then(v => { v4.push(v.value); return r.cancel(); }).then(() => { v4.push(done); }); }");
    JS_RunGC(rt);
    run("if (JSON.stringify(v4) !== '[1,2,true]') throw new Error('tee cancel: ' + JSON.stringify(v4));");

    // 5. Response.text() of a fetch: a native producer, a pending read-all and no stream object.
    {
        web::NativeStreamController controller;
        std::size_t dequeued = 0;
        int abandoned = 0;
        web::NativeStreamSource source;
        source.onDequeue = [&](std::size_t bytes) { dequeued += bytes; };
        source.onAbandon = [&] { ++abandoned; };
        JSValue stream = web::createNativeReadableStream(ctx, std::move(source), &controller);
        JSValue global = JS_GetGlobalObject(ctx);
        JS_SetPropertyStr(ctx, global, "p5", web::readAllReadableStreamBytes(ctx, stream));
        JS_FreeValue(ctx, global);
        JS_FreeValue(ctx, stream);
        JS_RunGC(rt);
        expect(!controller.isClosedOrErrored(), "the collector took a pending read-all from its producer");
        const std::array<std::uint8_t, 4> bytes{1, 2, 3, 4};
        controller.enqueueBytes(ctx, bytes.data(), bytes.size());
        JS_RunGC(rt);
        controller.enqueueBytes(ctx, bytes.data(), bytes.size());
        controller.close(ctx);
        run("p5.then(v => { globalThis.len5 = v.length; });");
        run("if (len5 !== 8) throw new Error('read-all: ' + len5);");
        expect(dequeued == 8 && abandoned == 0, "read-all did not report its 8 bytes as consumed");
    }

    // 6. A native stream that nobody reads is abandoned when its object goes.
    {
        web::NativeStreamController controller;
        int abandoned = 0;
        web::NativeStreamSource source;
        source.onAbandon = [&] { ++abandoned; };
        JS_FreeValue(ctx, web::createNativeReadableStream(ctx, std::move(source), &controller));
        expect(abandoned == 1 && controller.isClosedOrErrored(), "an unread native stream was not abandoned");
    }

    // 7. A read-all that is still pending at teardown: the producer detaches, as FetchBridge::clearAll does.
    {
        web::NativeStreamController controller;
        JSValue stream = web::createNativeReadableStream(ctx, web::NativeStreamSource{}, &controller);
        JS_FreeValue(ctx, web::readAllReadableStreamBytes(ctx, stream));
        JS_FreeValue(ctx, stream);
        JS_RunGC(rt);
        expect(!controller.isClosedOrErrored(), "the collector took a pending read-all at teardown");
        controller.detach(rt);
    }
    // 8. Pending reads on JS-built streams at teardown.
    run("globalThis.p8 = new ReadableStream({}).getReader().read(); { const [x] = new ReadableStream({}).tee(); x.getReader().read(); }");

    JS_FreeContext(ctx);
    JS_FreeRuntime(rt);
    require(failure.empty(), "stream_gc: " + failure);
    require(heap.live() == 0, "stream_gc: JS_FreeRuntime left " + std::to_string(heap.live()) + " blocks");
    std::cout << "stream_gc ok\n";
}

// FA-3: Dropping a fetch Response (> 256 KiB) after reading only r.status
// without reading or cancelling r.body must cancel the underlying net::Client
// transfer when GC finalizes the ReadableStream, freeing the transfer slot.
void testFetchAbandonedBody() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    server.releaseBulk();

    net::EgressConfig cfg;
    cfg.publicMode = net::PublicEgressMode::AllowAll;
    cfg.allowedSchemes = {"http"};
    cfg.allowLoopback = true;
    auto policy = std::make_shared<net::EgressPolicy>(std::move(cfg));

    net::ClientOptions opts;
    opts.maxConcurrent = 4;
    opts.egress = policy;
    net::Client client(std::move(opts));

    std::mutex evMutex;
    std::condition_variable evCv;
    std::deque<web::FetchEvent> events;

    web::FetchBridge bridge(client, [&](web::FetchEvent ev) {
        {
            std::lock_guard lock(evMutex);
            events.push_back(std::move(ev));
        }
        evCv.notify_all();
    });

    JSRuntime* rt = JS_NewRuntime();
    require(rt != nullptr, "JS_NewRuntime failed");
    JSContext* ctx = JS_NewContext(rt);
    require(ctx != nullptr, "JS_NewContext failed");

    auto cleanup = [&] {
        bridge.clearAll(rt);
        JS_FreeContext(ctx);
        JS_FreeRuntime(rt);
    };

    try {
        web::installAbort(ctx);
        web::installStreams(ctx);
        web::installUrl(ctx);
        bridge.install(ctx);

        auto pumpOnce = [&](std::chrono::milliseconds waitTime) {
            std::deque<web::FetchEvent> batch;
            {
                std::unique_lock lock(evMutex);
                evCv.wait_for(lock, waitTime, [&] { return !events.empty(); });
                batch.swap(events);
            }
            for (auto& ev : batch) {
                bridge.handleFetchEvent(ctx, std::move(ev));
            }
            JSContext* jobCtx = nullptr;
            while (JS_ExecutePendingJob(rt, &jobCtx) > 0) {}
        };

        const std::string script =
            "globalThis.__status = 0;\n"
            "globalThis.__r = null;\n"
            "(async () => {\n"
            "  const r = await fetch('" + server.origin() + "/bulk');\n"
            "  globalThis.__status = r.status;\n"
            "  globalThis.__r = r;\n"
            "})();\n";
        JSValue evalRes = JS_Eval(ctx, script.c_str(), script.size(), "<abandoned>", JS_EVAL_TYPE_GLOBAL);  // NOLINT(bugprone-signed-bitwise): QuickJS JS_EVAL_TYPE_GLOBAL macro
        require(!JS_IsException(evalRes), "abandoned fetch script threw");
        JS_FreeValue(ctx, evalRes);

        // Wait until r.status is observed and the 2 MiB body hits back-pressure pause.
        const auto pauseDeadline = Clock::now() + 5s;
        int status = 0;
        while (Clock::now() < pauseDeadline) {
            pumpOnce(10ms);
            JSValue g = JS_GetGlobalObject(ctx);
            JSValue st = JS_GetPropertyStr(ctx, g, "__status");
            JS_ToInt32(ctx, &status, st);
            JS_FreeValue(ctx, st);
            JS_FreeValue(ctx, g);
            if (status == 200 && client.stats().pausedCount > 0) break;
        }
        require(status == 200, "abandoned fetch never observed status 200");
        require(client.stats().pausedCount > 0, "abandoned fetch never paused at 256 KiB high-water");
        require(bridge.hasActiveTransfers(), "expected active transfer before drop/GC");

        // Drop the Response without reading or cancelling r.body, then run GC.
        const char* dropScript = "globalThis.__r = null;";
        JSValue dropRes = JS_Eval(ctx, dropScript, std::strlen(dropScript), "<drop>", JS_EVAL_TYPE_GLOBAL);  // NOLINT(bugprone-signed-bitwise): QuickJS JS_EVAL_TYPE_GLOBAL macro
        require(!JS_IsException(dropRes), "drop script threw");
        JS_FreeValue(ctx, dropRes);
        JS_RunGC(rt);

        // Pump events until the cancelled transfer completes and frees its slot.
        const auto endDeadline = Clock::now() + 5s;
        while (Clock::now() < endDeadline && bridge.hasActiveTransfers()) {
            pumpOnce(10ms);
        }
        require(!bridge.hasActiveTransfers(),
                "FA-3: abandoned fetch transfer remained leaked after GC");
        require(client.stats().cancelled >= 1,
                "FA-3: net::Client transfer was not cancelled on stream abandon");
    } catch (...) {
        cleanup();
        throw;
    }
    cleanup();
    std::cout << "fetch_abandoned_body ok\n";
}

// FA-3 / F1: Calling Response.clone() (which tees the body) and dropping both
// responses unread must still run onAbandon when the last tee branch is GC'd,
// cancelling the underlying net::Client transfer and clearing active transfers.
void testFetchAbandonedClone() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    server.releaseBulk();

    net::EgressConfig cfg;
    cfg.publicMode = net::PublicEgressMode::AllowAll;
    cfg.allowedSchemes = {"http"};
    cfg.allowLoopback = true;
    auto policy = std::make_shared<net::EgressPolicy>(std::move(cfg));

    net::ClientOptions opts;
    opts.maxConcurrent = 4;
    opts.egress = policy;
    net::Client client(std::move(opts));

    std::mutex evMutex;
    std::condition_variable evCv;
    std::deque<web::FetchEvent> events;
    web::FetchBridge bridge(client, [&](web::FetchEvent ev) {
        {
            std::lock_guard lock(evMutex);
            events.push_back(std::move(ev));
        }
        evCv.notify_all();
    });

    JSRuntime* rt = JS_NewRuntime();
    require(rt != nullptr, "JS_NewRuntime failed");
    JSContext* ctx = JS_NewContext(rt);
    require(ctx != nullptr, "JS_NewContext failed");

    auto cleanup = [&] {
        bridge.clearAll(rt);
        JS_FreeContext(ctx);
        JS_FreeRuntime(rt);
    };

    try {
        web::installAbort(ctx);
        web::installStreams(ctx);
        web::installUrl(ctx);
        bridge.install(ctx);

        auto pumpOnce = [&](std::chrono::milliseconds waitTime) {
            std::deque<web::FetchEvent> batch;
            {
                std::unique_lock lock(evMutex);
                evCv.wait_for(lock, waitTime, [&] { return !events.empty(); });
                batch.swap(events);
            }
            for (auto& ev : batch) {
                bridge.handleFetchEvent(ctx, std::move(ev));
            }
            JSContext* jobCtx = nullptr;
            while (JS_ExecutePendingJob(rt, &jobCtx) > 0) {}
        };

        const std::string script =
            "globalThis.__status = 0;\n"
            "globalThis.__r = null;\n"
            "globalThis.__c = null;\n"
            "(async () => {\n"
            "  const r = await fetch('" + server.origin() + "/bulk');\n"
            "  const c = r.clone();\n"
            "  globalThis.__status = r.status;\n"
            "  globalThis.__r = r;\n"
            "  globalThis.__c = c;\n"
            "})();\n";
        JSValue evalRes = JS_Eval(ctx, script.c_str(), script.size(), "<abandoned-clone>", JS_EVAL_TYPE_GLOBAL);  // NOLINT(bugprone-signed-bitwise): QuickJS JS_EVAL_TYPE_GLOBAL macro
        require(!JS_IsException(evalRes), "abandoned clone fetch script threw");
        JS_FreeValue(ctx, evalRes);

        const auto pauseDeadline = Clock::now() + 5s;
        int status = 0;
        while (Clock::now() < pauseDeadline) {
            pumpOnce(10ms);
            JSValue g = JS_GetGlobalObject(ctx);
            JSValue st = JS_GetPropertyStr(ctx, g, "__status");
            JS_ToInt32(ctx, &status, st);
            JS_FreeValue(ctx, st);
            JS_FreeValue(ctx, g);
            if (status == 200 && client.stats().pausedCount > 0) break;
        }
        require(status == 200, "abandoned clone fetch never observed status 200");
        require(client.stats().pausedCount > 0, "abandoned clone fetch never paused at 256 KiB high-water");
        require(bridge.hasActiveTransfers(), "expected active transfer before drop/GC");

        const char* dropScript = "globalThis.__r = null; globalThis.__c = null;";
        JSValue dropRes = JS_Eval(ctx, dropScript, std::strlen(dropScript), "<drop-clone>", JS_EVAL_TYPE_GLOBAL);  // NOLINT(bugprone-signed-bitwise): QuickJS JS_EVAL_TYPE_GLOBAL macro
        require(!JS_IsException(dropRes), "drop clone script threw");
        JS_FreeValue(ctx, dropRes);
        JS_RunGC(rt);

        const auto endDeadline = Clock::now() + 5s;
        while (Clock::now() < endDeadline && bridge.hasActiveTransfers()) {
            pumpOnce(10ms);
        }
        require(!bridge.hasActiveTransfers(),
                "FA-3/F1: abandoned cloned fetch transfer remained leaked after GC");
        require(client.stats().cancelled >= 1,
                "FA-3/F1: net::Client transfer was not cancelled on cloned stream abandon");
    } catch (...) {
        cleanup();
        throw;
    }
    cleanup();
    std::cout << "fetch_abandoned_clone ok\n";
}

int main(int argc, char** argv) try {
    const std::string which = argc > 1 ? argv[1] : "all";
    const std::map<std::string, void (*)()> cases{
        {"stream", testStream}, {"tool", testTool}, {"cancel", testCancel}, {"heap", testHeap},
        {"redirect", testRedirect}, {"refused", testRefused}, {"models", testModels},
        {"grants", testGrants}, {"then", testThen}, {"bench", bench},
        {"agent_code", testAgentCode}, {"agent_tool_error", testAgentToolError}, {"agent_cancel", testAgentCancel},
        {"agent_approve", testAgentApprove}, {"agent_deny", testAgentDeny},
        {"agent_approval_clock", testAgentApprovalClock}, {"agent_approval_cancel", testAgentApprovalCancel},
        {"responses", testResponses}, {"web_fetch_no_key", testWebFetchNoKey},
        {"agent_cancel_no_call", testAgentCancelNoCall}, {"agent_cancel_sleep", testAgentCancelSleep},
        {"destroy_during_action", testDestroyDuringAction}, {"then_destroy", testThenDestroy},
        {"stats_any_thread", testStatsAnyThread}, {"concurrent_hosts", testConcurrentHosts},
        {"net_cancel_queued", testNetCancelQueued}, {"check_key", testCheckKey},
        {"web_fetch_backpressure", testWebFetchBackpressure},
        {"fetch_abandoned_body", testFetchAbandonedBody},
        {"fetch_abandoned_clone", testFetchAbandonedClone},
        {"stream_gc", testStreamGc},
        {"sandbox_bridge_import_order", testSandboxBridgeImportOrder}};
    try {
        if (which == "all") {
            for (const auto& [name, fn] : cases) if (name != "bench") fn();
        } else {
            auto it = cases.find(which);
            require(it != cases.end(), "unknown case " + which);
            it->second();
        }
    } catch (const std::exception& e) {
        std::cerr << "FAIL " << which << ": " << e.what() << "\n";
        return 1;
    }
    return 0;
} catch (...) {
    return 2;
}
