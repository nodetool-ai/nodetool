// Provider sidecar tests against loopback fake vendors. No live vendor calls.
// tst_providers <case>: stream, tool, cancel, models, grants, then,
// agent_tool_error, agent_approve, agent_deny, agent_approval_cancel,
// responses, web_fetch_no_key, then_destroy, concurrent_hosts, check_key,
// no_sidecar, sidecar_exits, redirect_key, key_redacted,
// cancel_order, stalled_child, control_no_start, control_write_fails,
// list_models_throw, malformed_lines, invalid_utf8, then_destroy_host,
// web_fetch_limit, concurrent_usage, stdout_closed, inherit_fds. The sidecar
// runs with "node" on PATH, or NODETOOL_NODE.
#include "fake_vendor_server.h"
#include "nodetool/providers/providers.h"

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <deque>
#include <filesystem>
#include <fstream>
#include <functional>
#include <future>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>

#if !defined(_WIN32)
#include <fcntl.h>
#include <poll.h>
#include <unistd.h>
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

struct Setup {
    std::map<std::string, std::string> baseUrls;
    bool loopbackPublic = false;
    bool grantChat = true;
    std::string script = NODETOOL_PROVIDER_SIDECAR_SCRIPT;
    std::map<std::string, std::string> keys{{"OPENAI_API_KEY", kKey}, {"ANTHROPIC_API_KEY", kKey}};
};

std::unique_ptr<ProviderHost> openHost(const Setup& s) {
    ProviderOptions options;
    options.sidecarScript = s.script;
    if (const char* node = std::getenv("NODETOOL_NODE")) options.node = node;
    options.baseUrls = s.baseUrls;
    options.secrets = std::make_shared<MapSecrets>(s.keys);
    options.publicPolicy.anyUrlForTests = s.loopbackPublic;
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
        for (int i = 0; i < 500 && !(closed = server.closedAt()); ++i) std::this_thread::sleep_for(2ms);
        require(closed.has_value(), "vendor never saw the socket close");
        const double closeMs = ms(closed.value_or(cancelAt) - cancelAt);
        require(closeMs <= 1000, "socket closed " + std::to_string(closeMs) + " ms after cancel");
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

// Cancel while an approval is open ends the turn; the fetch never runs and
// the sidecar runs the next turn.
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
    auto again = host->runTurn(turn("say hi", {}));
    auto got = collectTurn(again);
    require(!got.error && got.text == "Hello world", "the sidecar did not run the next turn: " + (got.error ? got.error->message : got.text));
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
    auto t = turn("say hi", {});
    t.model = "gpt-5-fake-a";
    auto turnStream = host->runTurn(std::move(t));
    auto turned = collectTurn(turnStream);
    require(!turned.error && turned.text == "Hello world", "responses turn: " + (turned.error ? turned.error->message : turned.text));
    std::cout << "responses ok\n";
}

// A2R2-1: Native QuickJS sandbox loader preloads the private capability bridge
// before any mounted JS package or capability facade evaluates, so neither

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

// web_fetch never sends a provider key. Under the safeFetch rule an http
// loopback URL is refused.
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

// A missing sidecar script ends each call with an error, and no call waits.
void testNoSidecar() {
    auto host = openHost({.baseUrls = {{"openai", "http://127.0.0.1:9"}}, .script = "/nonexistent/provider-sidecar.mjs"});
    auto stream = host->chat(request("openai", "say hi"));
    auto got = collect(stream);
    require(got.error && got.error->message.find("did not start") != std::string::npos,
            "chat: " + (got.error ? got.error->message : got.text));
    auto models = host->listModels(Capability::Chat).wait();
    require(!models, "listModels answered without a sidecar");
    std::cout << "no sidecar ok\n";
}

// A sidecar that exits ends its open calls with an error. The next call starts
// a new one.
void testSidecarExits() {
    const auto script = std::filesystem::temp_directory_path() / "tst_providers_exits.mjs";
    {
        std::ofstream out(script);
        out << "process.exit(0);\n";
    }
    auto host = openHost({.baseUrls = {{"openai", "http://127.0.0.1:9"}}, .script = script.string()});
    for (int i = 0; i < 2; ++i) {
        auto stream = host->chat(request("openai", "say hi"));
        auto got = collect(stream);
        require(got.error && (got.error->message.find("exited") != std::string::npos ||
                              got.error->message.find("not running") != std::string::npos),
                "chat " + std::to_string(i) + ": " + (got.error ? got.error->message : got.text));
    }
    host.reset();
    std::filesystem::remove(script);
    std::cout << "sidecar exits ok\n";
}


// Runs `fn` on its own thread. A step that does not end within `limit` fails
// the case at once: its thread cannot be joined, so the process exits
// without unwinding.
void within(std::chrono::milliseconds limit, const std::string& what, const std::function<void()>& fn) {
    auto done = std::make_shared<std::promise<void>>();
    auto finished = done->get_future();
    std::thread worker([fn, done] { // NOLINT(clang-analyzer-cplusplus.NewDeleteLeaks): libc++ std::function storage owned by the thread's closure
        try {
            fn();
            done->set_value();
        } catch (...) {
            done->set_exception(std::current_exception());
        }
    });
    if (finished.wait_for(limit) != std::future_status::ready) {
        std::cerr << "FAIL: " << what << " did not end within " << limit.count() << " ms\n";
        std::cerr.flush();
        std::_Exit(1);
    }
    worker.join();
    finished.get();
}

// A sidecar script of a case, removed with the object.
class Script {
public:
    Script(const std::string& name, const std::string& text)
        : m_path(std::filesystem::temp_directory_path() / ("tst_providers_" + name + ".mjs")) {
        std::ofstream out(m_path);
        out << text;
    }
    Script(const Script&) = delete;
    Script& operator=(const Script&) = delete;
    ~Script() {
        std::error_code ec;
        std::filesystem::remove(m_path, ec);
    }
    std::string path() const { return m_path.string(); }
private:
    std::filesystem::path m_path;
};

bool fileExists(const std::filesystem::path& p) {
    std::error_code ec;
    return std::filesystem::exists(p, ec);
}

bool sawKey(const fake_vendor::Server& server) {
    return std::ranges::any_of(server.requests(), [](const fake_vendor::Request& r) {
        return std::ranges::any_of(r.headers, [](const auto& h) { return h.second.find(kKey) != std::string::npos; }) ||
               r.path.find(kKey) != std::string::npos;
    });
}

// P2: a vendor redirect to another origin never carries the key there.
void testRedirectKey() {
    fake_vendor::Server other(fake_vendor::Dialect::Anthropic);
    fake_vendor::Server vendor(fake_vendor::Dialect::Anthropic, other.origin());
    auto host = openHost({{{"anthropic", vendor.origin()}}});
    auto checked = host->checkKey("ANTHROPIC_API_KEY").wait();
    require(!checked, "a redirected key check passed");
    auto stream = host->chat(request("anthropic", "say hi"));
    auto got = collect(stream);
    require(got.error.has_value(), "a redirected chat ended ok: " + got.text);
    require(!vendor.requests().empty(), "the vendor saw no request");
    require(!sawKey(other), "the key reached the redirect target");
    std::cout << "redirect key ok: " << checked.error().message << "\n";
}

#if !defined(_WIN32)
// This process's stderr, which a sidecar started meanwhile inherits, goes to
// a file until text() restores it.
class StderrCapture {
public:
    StderrCapture() : m_path(std::filesystem::temp_directory_path() / "tst_providers_stderr.txt") {
        std::fflush(stderr);
        m_saved = ::dup(2);
        const int fd = ::open(m_path.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0600);
        require(m_saved >= 0 && fd >= 0, "cannot capture stderr");
        ::dup2(fd, 2);
        ::close(fd);
    }
    StderrCapture(const StderrCapture&) = delete;
    StderrCapture& operator=(const StderrCapture&) = delete;
    ~StderrCapture() { restore(); }
    std::string text() {
        restore();
        std::ifstream in(m_path);
        return {std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>()};
    }
private:
    void restore() {
        if (m_saved < 0) return;
        std::fflush(stderr);
        ::dup2(m_saved, 2);
        ::close(m_saved);
        m_saved = -1;
        std::error_code ec;
        if (m_removeLater) std::filesystem::remove(m_path, ec);
    }
    std::filesystem::path m_path;
    int m_saved = -1;
    bool m_removeLater = false;
};
#endif

// P3: a vendor error that quotes the key reaches neither the error nor stderr.
void testKeyRedacted() {
#if !defined(_WIN32)
    std::optional<StderrCapture> capture(std::in_place);
#endif
    std::string message;
    {
        fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
        auto host = openHost({{{"openai", server.origin()}}});
        auto stream = host->chat(request("openai", "SCENARIO:echo-key"));
        auto got = collect(stream);
        require(got.error.has_value(), "the 401 chat ended ok");
        message = got.error ? got.error->message : std::string();
        require(server.requests().back().header("authorization").find(kKey) != std::string::npos, "the key was not sent");
        host.reset();
    }
#if !defined(_WIN32)
    const std::string logged = capture->text();
    capture.reset();
    require(logged.find(kKey) == std::string::npos, "the key reached stderr: " + logged);
#endif
    require(message.find(kKey) == std::string::npos, "the key reached the error: " + message);
    std::cout << "key redacted ok: " << message << "\n";
}

// P4: a cancel that lands while the Work lane sends the turn still stops it.
// A long prompt makes the send slow, so most cancels land in that window.
void testCancelOrder() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({{{"openai", server.origin()}}});
    // Start the sidecar first.
    {
        auto warm = host->runTurn(turn("say hi", {}));
        auto got = collectTurn(warm);
        require(!got.error, "warm-up turn failed");
    }
    const std::string padding(std::size_t{2} * 1024U * 1024U, '"');
    for (int i = 0; i < 40; ++i) {
        auto stream = host->runTurn(turn("SCENARIO:slow " + padding, {}));
        std::this_thread::sleep_for(std::chrono::microseconds(100 * (i % 20)));
        stream.cancel();
    }
    // A turn that the sidecar runs after its cancel streams on for 30 s.
    int last = -1;
    for (int i = 0; i < 40; ++i) {
        std::this_thread::sleep_for(250ms);
        const int now = server.streamedChunks();
        if (now == last) break;
        last = now;
    }
    const int settled = server.streamedChunks();
    std::this_thread::sleep_for(500ms);
    require(server.streamedChunks() == settled,
            "a cancelled turn kept streaming: " + std::to_string(server.streamedChunks() - settled) + " chunks in 500 ms");
    std::cout << "cancel order ok\n";
}

// P5: a child that stops reading its stdin blocks neither cancel nor close.
void testStalledChild() {
    Script script("stalled", "setInterval(() => {}, 1000);\n");
    auto host = openHost({.baseUrls = {{"openai", "http://127.0.0.1:9"}}, .script = script.path()});
    auto r = request("openai", std::string(std::size_t{16} * 1024U * 1024U, 'x'));
    auto stream = std::make_shared<ChatStream>(host->chat(std::move(r)));
    std::this_thread::sleep_for(500ms);
    within(1000ms, "cancel with a stalled child", [&] { stream->cancel(); });
    within(6000ms, "closing the host with a stalled child", [&] { host.reset(); });
    stream.reset();
    std::cout << "stalled child ok\n";
}

// P6: approve, toolResult and cancel never start a sidecar.
void testControlNoStart() {
    const auto marker = std::filesystem::temp_directory_path() / "tst_providers_started";
    std::error_code ec;
    std::filesystem::remove(marker, ec);
    std::string markerPath = marker.generic_string();
    Script script("marker", "import { writeFileSync } from \"node:fs\";\nwriteFileSync(" +
                                std::string("\"") + markerPath + "\", \"started\");\nprocess.stdin.resume();\n");
    auto host = openHost({.baseUrls = {{"openai", "http://127.0.0.1:9"}}, .script = script.path()});
    (void)host->answerApproval(7, "1", true);
    (void)host->answerHostTool(7, "host:7:1", "null", false);
    std::this_thread::sleep_for(1000ms);
    const bool started = fileExists(marker);
    host.reset();
    std::filesystem::remove(marker, ec);
    require(!started, "an answer started the sidecar");
    std::cout << "control no start ok\n";
}

// P6: a failed approve write ends the turn instead of dropping its handler.
// The sidecar exits after the approval request, so its stdin closes, while a
// process it started keeps its stdout open for 1.5 s.
void testControlWriteFails() {
    Script script("stdin_closes", R"js(import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.op !== "call" || m.method !== "turn") return;
  spawn(process.execPath, ["-e", "setTimeout(() => {}, 1500)"], { stdio: ["ignore", "inherit", "inherit"] }).unref();
  const data = JSON.stringify({ kind: "approvalRequest", approvalId: "1", name: "web_fetch", args: "{}" });
  process.stdout.write(JSON.stringify({ op: "emit", id: m.id, data }) + "\n", () => process.exit(0));
});
)js");
    auto host = openHost({.baseUrls = {{"openai", "http://127.0.0.1:9"}}, .script = script.path()});
    auto stream = host->runTurn(turn("say hi", {}));
    std::optional<Error> error;
    within(10000ms, "the turn after a failed approve write", [&] {
        for (;;) {
            auto next = stream.next();
            if (!next) { error = next.error(); return; }
            if (next.value().empty()) return;
            for (const auto& c : next.value()) {
                if (c.kind == ChatChunk::Kind::ApprovalRequest) {
                    std::this_thread::sleep_for(300ms);
                    (void)host->answerApproval(c.approval.turnId, c.approval.id, true);
                }
            }
        }
    });
    require(error.has_value(), "the turn ended ok");
    std::cout << "control write fails ok: " << (error ? error->message : std::string()) << "\n";
}

// P8: a provider that throws while it is made still ends listModels.
void testListModelsThrow() {
    fake_vendor::Server openai(fake_vendor::Dialect::OpenAI);
    fake_vendor::Server anthropic(fake_vendor::Dialect::Anthropic);
    auto host = openHost({.baseUrls = {{"openai", openai.origin()}, {"anthropic", anthropic.origin()}},
                          .keys = {{"OPENAI_API_KEY", kKey}, {"ANTHROPIC_API_KEY", "   "}}});
    Result<std::vector<ModelInfo>> models = Error{Errc::Internal, "not run", {}};
    within(15000ms, "listModels with a provider that throws", [&] { models = host->listModels(Capability::Chat).wait(); });
    require(models.has_value(), "listModels failed: " + (models ? "" : models.error().message));
    require(std::ranges::any_of(models.value(), [](const ModelInfo& m) { return m.providerId == "openai"; }),
            "the openai models are missing");
    std::cout << "list models throw ok: " << models.value().size() << " models\n";
}

// P9: lines of the wrong shape end the call they name with an error.
void testMalformedLines() {
    Script script("malformed", R"js(import { createInterface } from "node:readline";
let n = 0;
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.op !== "call") return;
  const out = (o) => process.stdout.write((typeof o === "string" ? o : JSON.stringify(o)) + "\n");
  n += 1;
  out("[1,2]");
  out({ op: 5, id: m.id });
  out({ op: "end", id: "x" });
  if (n === 1) out({ op: "emit", id: m.id, data: 7 });
  else if (n === 2) out({ op: "emit", id: m.id, data: JSON.stringify({ kind: "text", text: 5 }) });
  else if (n === 3) out({ op: "end", id: m.id, data: JSON.stringify({ ok: true, inputTokens: "many" }) });
  else {
    out({ op: "emit", id: m.id, data: JSON.stringify({ kind: "text", text: "fine" }) });
    out({ op: "end", id: m.id, data: JSON.stringify({ ok: true }) });
  }
});
)js");
    auto host = openHost({.baseUrls = {{"openai", "http://127.0.0.1:9"}}, .script = script.path()});
    for (int i = 0; i < 3; ++i) {
        auto stream = host->chat(request("openai", "say hi"));
        Collected got;
        within(10000ms, "a malformed call", [&] { got = collect(stream); });
        require(got.error.has_value(), "malformed call " + std::to_string(i) + " ended ok");
    }
    auto stream = host->chat(request("openai", "say hi"));
    auto got = collect(stream);
    require(!got.error && got.text == "fine", "the call after the malformed lines: " + (got.error ? got.error->message : got.text));
    std::cout << "malformed lines ok\n";
}

// P9: invalid UTF-8 in a prompt or a key never throws out of the host.
void testInvalidUtf8() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    {
        auto host = openHost({.baseUrls = {{"openai", server.origin()}}});
        std::optional<ChatStream> stream;
        try {
            stream.emplace(host->chat(request("openai", "say hi \xff\xfe")));
        } catch (const std::exception& e) {
            require(false, std::string("chat threw: ") + e.what());
        }
        auto got = collect(*stream);
        require(!got.error && got.text == "Hello world", "chat: " + (got.error ? got.error->message : got.text));
        try {
            (void)host->answerApproval(1, "bad-\xff", true);
        } catch (const std::exception& e) {
            require(false, std::string("answerApproval threw: ") + e.what());
        }
    }
    // A key is read on the Work lane, where a throw ends the app. A key with
    // invalid bytes cannot go into a header, so the call ends with an error.
    auto host = openHost({.baseUrls = {{"openai", server.origin()}},
                          .keys = {{"OPENAI_API_KEY", "sk-bad-\xff\xfe"}, {"ANTHROPIC_API_KEY", kKey}}});
    auto stream = host->chat(request("openai", "say hi"));
    std::optional<Collected> got;
    within(10000ms, "a chat with an invalid key", [&] { got = collect(stream); });
    std::optional<std::string> failure;
    if (got && got->error) failure = got->error->message;
    require(failure.has_value(), "a chat with an invalid key ended ok");
    std::cout << "invalid utf8 ok: " << failure.value_or("") << "\n";
}

// Thread-safe: runs each function at once on the posting thread.
class InlineReceiver final : public Receiver {
public:
    void post(std::function<void()> fn) override { fn(); }
    std::thread::id callbackThread() const noexcept override { return std::this_thread::get_id(); }
};

// P11: a continuation that runs on the sidecar's reader thread may close the host.
void testThenDestroyHost() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    for (int which = 0; which < 2; ++which) {
        auto host = openHost({{{"openai", server.origin()}}});
        std::promise<void> closed;
        auto future = closed.get_future();
        auto on = std::make_shared<InlineReceiver>();
        Task task;
        if (which == 0) {
            task = host->listModels(Capability::Chat).then(on, [&](Result<std::vector<ModelInfo>>) {
                host.reset();
                closed.set_value();
            });
        } else {
            task = host->chat(request("openai", "say hi")).then(on, [](std::span<const ChatChunk>) {},
                                                               [&](Result<ChatEnd>) {
                host.reset();
                closed.set_value();
            });
        }
        require(future.wait_for(15s) == std::future_status::ready, "the continuation did not run");
    }
    std::cout << "then destroy host ok\n";
}

// P13: web_fetch stops reading a large body at its limit.
void testWebFetchLimit() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    server.releaseBulk();
    auto host = openHost({.baseUrls = {{"openai", server.origin()}}, .loopbackPublic = true});
    auto stream = host->runTurn(turn("SCENARIO:agent-bulk", {GuestTool::WebFetch}));
    auto got = collectTurn(stream);
    require(!got.error, "turn failed: " + (got.error ? got.error->message : ""));
    require(got.results.size() == 1 && !got.results[0].isError, "web_fetch failed");
    require(got.results[0].resultJson.find(R"(\"truncated\":true)") != std::string::npos ||
                got.results[0].resultJson.find(R"("truncated":true)") != std::string::npos,
            "the body was not cut");
    std::size_t last = 0;
    for (int i = 0; i < 30; ++i) {
        std::this_thread::sleep_for(100ms);
        const std::size_t now = server.bulkBytesSent();
        if (now == last && now != 0) break;
        last = now;
    }
    const std::size_t sent = server.bulkBytesSent();
    require(sent < fake_vendor::kBulkBytes, "web_fetch read the whole body: " + std::to_string(sent) + " bytes");
    std::cout << "web fetch limit ok: the vendor sent " << sent << " bytes\n";
}

// P14: two turns that overlap each count their own tokens.
void testConcurrentUsage() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({.baseUrls = {{"openai", server.origin()}}, .loopbackPublic = true});
    auto a = webTurn("SCENARIO:agent-web", {GuestTool::WebFetch});
    a.model = "gpt-5-fake-a";
    auto first = host->runTurn(std::move(a));
    std::optional<ApprovalRequestChunk> open;
    while (!open) {
        auto next = first.next();
        require(next.has_value() && !next.value().empty(), "turn a ended before its approval request");
        for (const auto& c : next.value()) {
            if (c.kind == ChatChunk::Kind::ApprovalRequest) open = c.approval;
        }
    }
    auto b = turn("say hi", {});
    b.model = "gpt-5-fake-a";
    auto second = host->runTurn(std::move(b));
    auto gotB = collectTurn(second);
    require(!gotB.error, "turn b failed");
    const auto endB = second.end();
    require(host->answerApproval(open->turnId, open->id, true).has_value(), "answerApproval failed");
    auto gotA = collectTurn(first);
    require(!gotA.error, "turn a failed: " + (gotA.error ? gotA.error->message : ""));
    const auto endA = first.end();
    require(endA.has_value() && endB.has_value(), "an end is missing");
    const auto tokens = [](const ChatEnd& e) { return std::to_string(e.inputTokens) + "/" + std::to_string(e.outputTokens); };
    require(endB.value().inputTokens == 5 && endB.value().outputTokens == 2, "turn b counted " + tokens(endB.value()));
    require(endA.value().inputTokens == 10 && endA.value().outputTokens == 4, "turn a counted " + tokens(endA.value()));
    std::cout << "concurrent usage ok\n";
}

// P16: a child that closes its stdout ends its calls at once.
void testStdoutClosed() {
    Script script("stdout_closes", R"js(import { closeSync } from "node:fs";
closeSync(1);
process.stdin.resume();
process.stdin.on("end", () => process.exit(0));
)js");
    auto host = openHost({.baseUrls = {{"openai", "http://127.0.0.1:9"}}, .script = script.path()});
    const auto startedAt = Clock::now();
    auto stream = host->chat(request("openai", "say hi"));
    auto got = collect(stream);
    const double elapsed = ms(Clock::now() - startedAt);
    require(got.error.has_value(), "the chat ended ok");
    require(elapsed < 1500, "the chat ended " + std::to_string(elapsed) + " ms after it started");
    std::cout << "stdout closed ok: " << elapsed << " ms\n";
}

// P7: a descriptor that the app leaves inheritable never reaches the sidecar.
void testInheritFds() {
#if defined(_WIN32)
    std::cout << "inherit fds skipped on Windows\n";
#else
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    int fds[2] = {-1, -1};
    require(::pipe(fds) == 0, "pipe failed");
    auto host = openHost({{{"openai", server.origin()}}});
    auto stream = host->chat(request("openai", "say hi"));
    auto got = collect(stream);
    require(!got.error, "chat failed");
    // The sidecar still runs. The read end sees the end only when no process
    // holds the write end.
    ::close(fds[1]);
    pollfd p{fds[0], POLLIN, 0};
    const int ready = ::poll(&p, 1, 1000);
    char c = 0;
    const bool ended = ready == 1 && ::read(fds[0], &c, 1) == 0;
    host.reset();
    ::close(fds[0]);
    require(ended, "the sidecar holds a descriptor of the app");
    std::cout << "inherit fds ok\n";
#endif
}

// NET-3: Exceptions from SecretSource::read during listModels, checkKey, chat, and runTurn
// must settle the Op/ChatStream with Errc::Internal instead of crashing or stranding waiters.
void testSecretSourceThrow() {
    // Thread-safe: stateless throwing SecretSource.
    class ThrowingSecrets final : public SecretSource {
    public:
        std::optional<std::string> read(std::string_view) override {
            throw std::runtime_error("keychain locked");
        }
    };

    ProviderOptions options;
    options.sidecarScript = NODETOOL_PROVIDER_SIDECAR_SCRIPT;
    if (const char* node = std::getenv("NODETOOL_NODE")) options.node = node;
    options.baseUrls = {{"openai", "http://127.0.0.1:9"}};
    options.secrets = std::make_shared<ThrowingSecrets>();
    ProviderGrants grants;
    grants.providerIds = {"openai"};
    grants.providerChat = true;
    auto opened = providers::open(std::move(options), std::move(grants));
    require(opened.has_value(), "open failed");
    auto host = std::move(opened).value();

    const auto models = host->listModels(Capability::Chat).wait();
    require(!models && models.error().code == Errc::Internal &&
                models.error().message.find("keychain locked") != std::string::npos,
            "listModels did not settle with Errc::Internal on SecretSource throw");

    const auto checked = host->checkKey("OPENAI_API_KEY").wait();
    require(!checked && checked.error().code == Errc::Internal &&
                checked.error().message.find("keychain locked") != std::string::npos,
            "checkKey did not settle with Errc::Internal on SecretSource throw");

    auto chatStream = host->chat(request("openai", "say hi"));
    const auto chatGot = collect(chatStream);
    require(chatGot.error && chatGot.error->code == Errc::Internal &&
                chatGot.error->message.find("keychain locked") != std::string::npos,
            "chat did not settle with Errc::Internal on SecretSource throw");

    auto turnStream = host->runTurn(turn("say hi", {}));
    const auto turnGot = collectTurn(turnStream);
    require(turnGot.error && turnGot.error->code == Errc::Internal &&
                turnGot.error->message.find("keychain locked") != std::string::npos,
            "runTurn did not settle with Errc::Internal on SecretSource throw");

    std::cout << "secret source throw ok\n";
}

// NET-8 (providers): A throwing Receiver::post must not leave ChatState::posted stuck true
// or stall subsequent chunk/completion delivery.
void testThrowingReceiverPost() {
    fake_vendor::Server server(fake_vendor::Dialect::OpenAI);
    auto host = openHost({{{"openai", server.origin()}}});

    // 1) Transient throw on first post: subsequent schedule() retries and delivers all buffered chunks + end.
    {
        // Thread-safe: throws on first post(), then executes inline on subsequent posts.
        class FlakyReceiver final : public Receiver {
        public:
            void post(std::function<void()> fn) override {
                if (calls.fetch_add(1) == 0) {
                    throw std::runtime_error("transient receiver post failure");
                }
                fn();
            }
            std::thread::id callbackThread() const noexcept override { return std::this_thread::get_id(); }
            std::atomic<int> calls{0};
        };

        auto rx = std::make_shared<FlakyReceiver>();
        std::mutex mu;
        std::string text;
        std::promise<Result<ChatEnd>> donePromise;
        auto doneFuture = donePromise.get_future();

        auto task = host->chat(request("openai", "say hi")).then(
            rx,
            [&](std::span<const ChatChunk> batch) {
                std::lock_guard lock(mu);
                for (const auto& c : batch) {
                    if (c.kind == ChatChunk::Kind::Text) text += c.text;
                }
            },
            [&](Result<ChatEnd> end) { donePromise.set_value(std::move(end)); });

        require(doneFuture.wait_for(15s) == std::future_status::ready,
                "ChatState stalled after transient Receiver::post throw");
        const auto end = doneFuture.get();
        require(end.has_value(),
                "chat end failed after transient throw: " + (end.has_value() ? std::string() : end.error().message));
        require(text == "Hello world", "buffered chunks lost after transient throw: '" + text + "'");
        require(rx->calls.load() >= 2, "FlakyReceiver should have been called more than once");
        require(!task.pending(), "task should not be pending after completion");
    }

    // 2) Permanent throw on every post: stream ends cleanly, silences, and drops callback captures.
    {
        // Thread-safe: always throws on post().
        class BrokenReceiver final : public Receiver {
        public:
            void post(std::function<void()>) override {
                calls.fetch_add(1);
                throw std::runtime_error("broken receiver");
            }
            std::thread::id callbackThread() const noexcept override { return std::this_thread::get_id(); }
            std::atomic<int> calls{0};
        };

        auto rx = std::make_shared<BrokenReceiver>();
        auto captured = std::make_shared<int>(42);
        std::weak_ptr<int> weakCaptured = captured;
        auto task = host->chat(request("openai", "say hi")).then(
            rx,
            [held = captured](std::span<const ChatChunk>) { (void)held; },
            [held = std::move(captured)](Result<ChatEnd>) { (void)held; });
        captured.reset();

        const auto deadline = Clock::now() + 15s;
        while (Clock::now() < deadline && task.pending()) {
            std::this_thread::sleep_for(10ms);
        }
        require(!task.pending(), "task stayed pending after terminal Receiver::post throw");
        require(weakCaptured.expired(), "callback captures leaked after terminal Receiver::post throw");
        require(rx->calls.load() >= 1, "BrokenReceiver was never called");
    }

    std::cout << "throwing receiver post ok\n";
}

} // namespace

int main(int argc, char** argv) try {
    const std::string which = argc > 1 ? argv[1] : "all";
    const std::map<std::string, void (*)()> cases{
        {"stream", testStream}, {"tool", testTool}, {"cancel", testCancel}, {"models", testModels},
        {"grants", testGrants}, {"then", testThen}, {"agent_tool_error", testAgentToolError},
        {"agent_approve", testAgentApprove}, {"agent_deny", testAgentDeny},
        {"agent_approval_cancel", testAgentApprovalCancel}, {"responses", testResponses},
        {"web_fetch_no_key", testWebFetchNoKey}, {"then_destroy", testThenDestroy},
        {"concurrent_hosts", testConcurrentHosts}, {"check_key", testCheckKey}, {"no_sidecar", testNoSidecar},
        {"sidecar_exits", testSidecarExits}, {"redirect_key", testRedirectKey},
        {"key_redacted", testKeyRedacted}, {"cancel_order", testCancelOrder}, {"stalled_child", testStalledChild},
        {"control_no_start", testControlNoStart}, {"control_write_fails", testControlWriteFails},
        {"list_models_throw", testListModelsThrow}, {"malformed_lines", testMalformedLines},
        {"invalid_utf8", testInvalidUtf8}, {"then_destroy_host", testThenDestroyHost},
        {"web_fetch_limit", testWebFetchLimit}, {"concurrent_usage", testConcurrentUsage},
        {"stdout_closed", testStdoutClosed}, {"inherit_fds", testInheritFds},
        {"secret_source_throw", testSecretSourceThrow},
        {"throwing_receiver_post", testThrowingReceiverPost}};
    try {
        if (which == "all") {
            for (const auto& [name, fn] : cases) fn();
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
