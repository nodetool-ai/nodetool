// Provider sidecar tests against loopback fake vendors. No live vendor calls.
// tst_providers <case>: stream, tool, cancel, models, grants, then,
// agent_tool_error, agent_approve, agent_deny, agent_approval_cancel,
// responses, web_fetch_no_key, then_destroy, concurrent_hosts, check_key,
// no_sidecar, sidecar_exits. The sidecar runs with "node" on PATH, or NODETOOL_NODE.
#include "fake_vendor_server.h"
#include "nodetool/providers/providers.h"

#include <algorithm>
#include <cstdint>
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
    bool grantChat = true;
    std::string script = NODETOOL_PROVIDER_SIDECAR_SCRIPT;
};

std::unique_ptr<ProviderHost> openHost(const Setup& s) {
    ProviderOptions options;
    options.sidecarScript = s.script;
    if (const char* node = std::getenv("NODETOOL_NODE")) options.node = node;
    options.baseUrls = s.baseUrls;
    options.secrets = std::make_shared<MapSecrets>(std::map<std::string, std::string>{
        {"OPENAI_API_KEY", kKey}, {"ANTHROPIC_API_KEY", kKey}});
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
        {"sidecar_exits", testSidecarExits}};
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
