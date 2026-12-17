// A loopback HTTP/1.1 server that answers like an OpenAI-compatible or an
// Anthropic-style endpoint. The OpenAI dialect serves Chat Completions and,
// for gpt-5 model ids, the Responses API (POST /v1/responses). The prompt
// text picks the scenario:
//   SCENARIO:tool  one tool call (get_weather, {"city":"Paris"})
//   SCENARIO:slow  text chunks every 10 ms for 30 s, for cancel tests
//   anything else  "Hello" + " world"
//   SCENARIO:echo-key  401 whose message quotes the auth header it received
// GET /page answers "fake page body", for web_fetch. GET /bulk answers
// kBulkBytes after releaseBulk.
// With requireKey set, GET /v1/models answers 401 to any other key.
// With `redirectTo` set, every request gets a 307 to that origin.
//
// Thread-safe: the accept thread and one thread per connection share the
// request log under `m_mutex`. The destructor closes the listener and joins.
#pragma once

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>
#endif

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <thread>
#include <tuple>
#include <vector>

namespace fake_vendor {

#ifdef _WIN32
using NativeSocket = SOCKET;
inline constexpr NativeSocket kInvalidSocket = INVALID_SOCKET;

class WinsockGuard {
public:
    WinsockGuard() {
        WSADATA data{};
        if (::WSAStartup(MAKEWORD(2, 2), &data) != 0) {
            throw std::runtime_error("fake vendor: WSAStartup failed");
        }
    }
    ~WinsockGuard() { (void)::WSACleanup(); }
    WinsockGuard(const WinsockGuard&) = delete;
    WinsockGuard& operator=(const WinsockGuard&) = delete;
};

inline void closeNativeSocket(NativeSocket fd) noexcept {
    if (fd != kInvalidSocket) ::closesocket(fd);
}
inline int pollNativeSocket(NativeSocket fd, short events, int timeoutMs) noexcept {
    WSAPOLLFD p{};
    p.fd = fd;
    p.events = events;
    return ::WSAPoll(&p, 1, timeoutMs);
}
inline int sendNativeSocket(NativeSocket fd, const char* data, std::size_t len, int flags) noexcept {
    return ::send(fd, data, static_cast<int>(len), flags);
}
inline int recvNativeSocket(NativeSocket fd, char* data, std::size_t len, int flags) noexcept {
    return ::recv(fd, data, static_cast<int>(len), flags);
}
#else
using NativeSocket = int;
inline constexpr NativeSocket kInvalidSocket = -1;

class WinsockGuard {
public:
    WinsockGuard() = default;
    ~WinsockGuard() = default;
    WinsockGuard(const WinsockGuard&) = delete;
    WinsockGuard& operator=(const WinsockGuard&) = delete;
};

inline void closeNativeSocket(NativeSocket fd) noexcept {
    if (fd != kInvalidSocket) ::close(fd);
}
inline int pollNativeSocket(NativeSocket fd, short events, int timeoutMs) noexcept {
    pollfd p{fd, events, 0};
    return ::poll(&p, 1, timeoutMs);
}
inline ssize_t sendNativeSocket(NativeSocket fd, const char* data, std::size_t len, int flags) noexcept {
    return ::send(fd, data, len, flags);
}
inline ssize_t recvNativeSocket(NativeSocket fd, char* data, std::size_t len, int flags) noexcept {
    return ::recv(fd, data, len, flags);
}
#endif

enum class Dialect { OpenAI, Anthropic };

// The body size of GET /bulk: more than the socket buffers of both ends hold.
inline constexpr std::size_t kBulkBytes = std::size_t{16} * 1024U * 1024U;

struct Request {
    std::string method, path, body;
    std::vector<std::pair<std::string, std::string>> headers; // names lowercase
    std::string header(const std::string& name) const {
        for (const auto& [k, v] : headers) if (k == name) return v;
        return {};
    }
};

class Server {
public:
    explicit Server(Dialect dialect, std::string redirectTo = {})
        : m_dialect(dialect), m_redirectTo(std::move(redirectTo)) {
        m_listen = ::socket(AF_INET, SOCK_STREAM, 0);
        int one = 1;
        ::setsockopt(m_listen, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&one), sizeof one);
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        if (m_listen == kInvalidSocket || ::bind(m_listen, reinterpret_cast<sockaddr*>(&addr), sizeof addr) != 0 ||
            ::listen(m_listen, 16) != 0) {
            closeNativeSocket(m_listen);
            m_listen = kInvalidSocket;
            throw std::runtime_error("fake vendor: cannot listen on loopback");
        }
        socklen_t len = sizeof addr;
        ::getsockname(m_listen, reinterpret_cast<sockaddr*>(&addr), &len);
        m_port = ntohs(addr.sin_port);
        m_accept = std::thread([this] { acceptLoop(); });
    }
    Server(const Server&) = delete;
    Server& operator=(const Server&) = delete;
    ~Server() {
        m_stop = true;
        releaseBulk();
        m_accept.join();
        closeNativeSocket(m_listen);
        m_listen = kInvalidSocket;
        std::vector<std::thread> threads;
        {
            std::lock_guard lock(m_mutex);
            threads.swap(m_threads);
        }
        for (auto& t : threads) t.join();
    }
    std::string origin() const { return "http://127.0.0.1:" + std::to_string(m_port); }
    // An agent scenario of a test: a request body that holds `marker` calls
    // `tool` with `args` (JSON), as the built-in SCENARIO:agent-* do.
    void addAgentScenario(std::string marker, std::string tool, std::string args) {
        std::lock_guard lock(m_mutex);
        m_agentScenarios.emplace_back(std::move(marker), std::move(tool), std::move(args));
    }
    std::vector<Request> requests() const {
        std::lock_guard lock(m_mutex);
        return m_requests;
    }
    // Time the server saw the client close a streaming connection.
    std::optional<std::chrono::steady_clock::time_point> closedAt() const {
        std::lock_guard lock(m_mutex);
        return m_closedAt;
    }
    int streamedChunks() const { return m_streamed.load(); }
    // The key the models list accepts, in the dialect's auth header.
    void requireKey(std::string key) {
        std::lock_guard lock(m_mutex);
        m_requiredKey = std::move(key);
    }
    bool waitBulkEntered(std::chrono::milliseconds timeout) {
        std::unique_lock lock(m_bulkMutex);
        return m_bulkCv.wait_for(lock, timeout, [&] { return m_bulkEntered; });
    }
    void releaseBulk() {
        {
            std::lock_guard lock(m_bulkMutex);
            m_bulkReleased = true;
        }
        m_bulkCv.notify_all();
    }
    std::size_t bulkBytesSent() const { return m_bulkBytesSent.load(); }

private:
    void acceptLoop() {
        while (!m_stop) {
            if (pollNativeSocket(m_listen, POLLIN, 50) <= 0) continue;
            const NativeSocket fd = ::accept(m_listen, nullptr, nullptr);
            if (fd == kInvalidSocket) return;
            std::lock_guard lock(m_mutex);
            m_threads.emplace_back([this, fd] { serve(fd); closeNativeSocket(fd); });
        }
    }

    static bool sendAll(NativeSocket fd, const std::string& s) {
        std::size_t off = 0;
        while (off < s.size()) {
            const auto n = sendNativeSocket(fd, s.data() + off, s.size() - off, MSG_NOSIGNAL_FLAG);
            if (n <= 0) return false;
            off += std::size_t(n);
        }
        return true;
    }
#ifdef MSG_NOSIGNAL
    static constexpr int MSG_NOSIGNAL_FLAG = MSG_NOSIGNAL;
#else
    static constexpr int MSG_NOSIGNAL_FLAG = 0;
#endif

    // Whether the peer closed: readable with zero bytes.
    static bool peerClosed(NativeSocket fd, int waitMs) {
        if (pollNativeSocket(fd, POLLIN, waitMs) <= 0) return false;
        char c;
        return recvNativeSocket(fd, &c, 1, MSG_PEEK) <= 0;
    }

    void serve(NativeSocket fd) {
#ifdef SO_NOSIGPIPE
        int one = 1;
        ::setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, reinterpret_cast<const char*>(&one), sizeof one);
#endif
        std::string buf;
        char chunk[8192];
        while (!m_stop) {
            auto headerEnd = buf.find("\r\n\r\n");
            while (headerEnd == std::string::npos) {
                const auto n = recvNativeSocket(fd, chunk, sizeof chunk, 0);
                if (n <= 0) return;
                buf.append(chunk, std::size_t(n));
                headerEnd = buf.find("\r\n\r\n");
            }
            Request req;
            std::string head = buf.substr(0, headerEnd);
            buf.erase(0, headerEnd + 4);
            auto lineEnd = head.find("\r\n");
            const std::string first = head.substr(0, lineEnd);
            req.method = first.substr(0, first.find(' '));
            req.path = first.substr(first.find(' ') + 1, first.rfind(' ') - first.find(' ') - 1);
            std::size_t contentLength = 0;
            while (lineEnd != std::string::npos) {
                const auto next = head.find("\r\n", lineEnd + 2);
                const std::string line = head.substr(lineEnd + 2, next == std::string::npos ? std::string::npos : next - lineEnd - 2);
                lineEnd = next;
                const auto colon = line.find(':');
                if (colon == std::string::npos) continue;
                std::string name = line.substr(0, colon);
                for (auto& ch : name) ch = char(std::tolower(static_cast<unsigned char>(ch)));
                std::string value = line.substr(colon + 1);
                while (!value.empty() && value.front() == ' ') value.erase(0, 1);
                if (name == "content-length") contentLength = std::stoul(value);
                req.headers.emplace_back(std::move(name), std::move(value));
            }
            while (buf.size() < contentLength) {
                const auto n = recvNativeSocket(fd, chunk, sizeof chunk, 0);
                if (n <= 0) return;
                buf.append(chunk, std::size_t(n));
            }
            req.body = buf.substr(0, contentLength);
            buf.erase(0, contentLength);
            {
                std::lock_guard lock(m_mutex);
                m_requests.push_back(req);
            }
            if (!respond(fd, req)) return;
        }
    }

    static std::string json(int status, const std::string& body) {
        return "HTTP/1.1 " + std::to_string(status) + (status == 200 ? " OK" : " Error") +
               "\r\ncontent-type: application/json\r\ncontent-length: " + std::to_string(body.size()) + "\r\n\r\n" + body;
    }
    static std::string sseChunk(const std::string& event, const std::string& data) {
        std::string payload = (event.empty() ? "" : "event: " + event + "\n") + "data: " + data + "\n\n";
        char size[32];
        std::snprintf(size, sizeof size, "%zx\r\n", payload.size());
        return size + payload + "\r\n";
    }

    bool respond(NativeSocket fd, const Request& req) {
        if (!m_redirectTo.empty()) {
            return sendAll(fd, "HTTP/1.1 307 Temporary Redirect\r\nlocation: " + m_redirectTo + req.path +
                                   "\r\ncontent-length: 0\r\n\r\n");
        }
        if (req.method == "GET" && req.path.starts_with("/v1/models")) {
            std::string required;
            {
                std::lock_guard lock(m_mutex);
                required = m_requiredKey;
            }
            const std::string sent = m_dialect == Dialect::OpenAI ? req.header("authorization") : req.header("x-api-key");
            const std::string want = m_dialect == Dialect::OpenAI ? "Bearer " + required : required;
            if (!required.empty() && sent != want) {
                return sendAll(fd, json(401, R"({"error":{"message":"Incorrect API key provided","type":"invalid_request_error"}})"));
            }
            if (m_dialect == Dialect::OpenAI) {
                return sendAll(fd, json(200, R"({"object":"list","data":[{"id":"gpt-5-fake-a","object":"model"},{"id":"gpt-5-fake-b","object":"model"}]})"));
            }
            return sendAll(fd, json(200, R"({"data":[{"id":"claude-fake-1","type":"model","display_name":"Claude Fake","created_at":"2026-01-01T00:00:00Z"}],"has_more":false,"first_id":"claude-fake-1","last_id":"claude-fake-1"})"));
        }
        if (req.method == "GET" && req.path == "/page") {
            const std::string body = "fake page body";
            return sendAll(fd, "HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: " +
                                   std::to_string(body.size()) + "\r\n\r\n" + body);
        }
        if (req.method == "GET" && req.path == "/bulk") {
            constexpr std::size_t kChunkBytes = std::size_t{16} * 1024U;
            if (!sendAll(fd, "HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: " +
                                 std::to_string(kBulkBytes) + "\r\n\r\n")) {
                return false;
            }
            {
                std::lock_guard lock(m_bulkMutex);
                m_bulkEntered = true;
            }
            m_bulkCv.notify_all();
            {
                std::unique_lock lock(m_bulkMutex);
                m_bulkCv.wait_for(lock, std::chrono::seconds(5), [&] { return m_bulkReleased || m_stop.load(); });
            }
            const std::string chunk(kChunkBytes, 'A');
            std::size_t sent = 0;
            while (sent < kBulkBytes && !m_stop) {
                const std::size_t n = std::min(kChunkBytes, kBulkBytes - sent);
                if (!sendAll(fd, chunk.substr(0, n))) return false;
                sent += n;
                m_bulkBytesSent.store(sent);
            }
            return true;
        }
        if (req.method != "POST") return sendAll(fd, json(404, R"({"error":{"message":"not found"}})"));
        if (m_dialect == Dialect::OpenAI && req.path.ends_with("/responses")) {
            if (!sendAll(fd, "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n")) return false;
            for (const auto& e : responsesEvents(req.body)) if (!sendAll(fd, sseChunk(e.first, e.second))) return false;
            return sendAll(fd, "0\r\n\r\n");
        }
        if (req.body.find("SCENARIO:echo-key") != std::string::npos) {
            const std::string sent = m_dialect == Dialect::OpenAI ? req.header("authorization") : req.header("x-api-key");
            return sendAll(fd, json(401, R"({"error":{"message":"Incorrect API key provided: )" + sent +
                                             R"(","type":"invalid_request_error"}})"));
        }
        const bool tool = req.body.find("SCENARIO:tool") != std::string::npos;
        const bool slow = req.body.find("SCENARIO:slow") != std::string::npos;
        if (!sendAll(fd, "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n")) return false;
        std::vector<std::pair<std::string, std::string>> events = m_dialect == Dialect::OpenAI ? openaiEvents(tool) : anthropicEvents(tool);
        if (m_dialect == Dialect::OpenAI) {
            if (auto agent = agentEvents(req.body)) events = std::move(*agent);
        }
        if (slow) {
            const auto [head, tail] = m_dialect == Dialect::OpenAI ? openaiSlow() : anthropicSlow();
            for (const auto& e : head) if (!sendAll(fd, sseChunk(e.first, e.second))) return false;
            const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(30);
            while (std::chrono::steady_clock::now() < deadline && !m_stop) {
                if (!sendAll(fd, sseChunk(tail.first, tail.second))) break;
                ++m_streamed;
                if (peerClosed(fd, 10)) break;
            }
            std::lock_guard lock(m_mutex);
            m_closedAt = std::chrono::steady_clock::now();
            return false;
        }
        for (const auto& e : events) if (!sendAll(fd, sseChunk(e.first, e.second))) return false;
        return sendAll(fd, "0\r\n\r\n");
    }

    using Events = std::vector<std::pair<std::string, std::string>>;

    static std::string jsonString(const std::string& text) {
        std::string out = "\"";
        for (char ch : text) {
            if (ch == '"' || ch == '\\') { out += '\\'; out += ch; }
            else if (ch == '\n') out += "\\n";
            else out += ch;
        }
        return out + "\"";
    }
    // Agent turns (OpenAI dialect): round 1 calls one tool, the round after a
    // tool result answers "Done.". SCENARIO:agent-code runs 1 + 2 in CodeAct,
    // agent-fetch fetches a private address, agent-spin runs a busy loop,
    // agent-sleep sleeps 30 s in CodeAct,
    // agent-web fetches GET /page here, agent-code-web does that from CodeAct,
    // agent-leak fetches a models URL with the key placeholder in its path.
    std::optional<std::tuple<std::string, std::string, std::string>> agentCall(const std::string& body) const {
        const std::string page = origin() + "/page";
        const std::vector<std::tuple<std::string, std::string, std::string>> scenarios{
            {"SCENARIO:agent-code-web", "execute_code",
             R"({"code":"const r = await __callTool(\"web_fetch\", JSON.stringify({ url: \")" + page + R"(\" })); return r;"})"},
            {"SCENARIO:agent-code", "execute_code", R"({"code":"return 1 + 2;"})"},
            {"SCENARIO:agent-fetch", "web_fetch", R"({"url":"https://10.0.0.1/secret"})"},
            {"SCENARIO:agent-spin", "execute_code", R"({"code":"while (true) {}"})"},
            {"SCENARIO:agent-sleep", "execute_code", R"({"code":"await sleep(30000); return 1;"})"},
            {"SCENARIO:agent-web", "web_fetch", R"({"url":")" + page + R"("})"},
            {"SCENARIO:agent-bulk", "web_fetch", R"({"url":")" + origin() + R"(/bulk"})"},
            {"SCENARIO:agent-pause-guest", "execute_code",
             R"({"code":"const t = Date.now(); while (Date.now() - t < 150) {} return 1;"})"},
            {"SCENARIO:agent-leak", "web_fetch", R"({"url":")" + origin() + R"(/v1/models/host-injected"})"}};
        for (const auto& scenario : scenarios) {
            if (body.find(std::get<0>(scenario)) != std::string::npos) return scenario;
        }
        std::lock_guard lock(m_mutex);
        for (const auto& scenario : m_agentScenarios) {
            if (body.find(std::get<0>(scenario)) != std::string::npos) return scenario;
        }
        return std::nullopt;
    }
    std::optional<Events> agentEvents(const std::string& body) const {
        if (auto scenario = agentCall(body)) {
            const auto& [marker, name, args] = *scenario;
            const std::string pre = R"({"id":"c1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":)";
            if (body.find(R"("role":"tool")") != std::string::npos) {
                return Events{{"", pre + R"({"role":"assistant","content":"Done."},"finish_reason":null}]})"},
                              {"", pre + R"({},"finish_reason":"stop"}]})"},
                              {"", "[DONE]"}};
            }
            return Events{{"", pre + R"({"role":"assistant","tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":")" + name + R"(","arguments":)" + jsonString(args) + R"(}}]},"finish_reason":null}]})"},
                          {"", pre + R"({},"finish_reason":"tool_calls"}]})"},
                          {"", "[DONE]"}};
        }
        return std::nullopt;
    }
    // Responses API stream: a function call, or text.
    Events responsesEvents(const std::string& body) const {
        std::optional<std::pair<std::string, std::string>> call;
        std::string text = "Hello world";
        // A tool result round carries only the output and previous_response_id.
        if (body.find("function_call_output") != std::string::npos) {
            text = "Done.";
        } else if (auto scenario = agentCall(body)) {
            call = {std::get<1>(*scenario), std::get<2>(*scenario)};
        } else if (body.find("SCENARIO:tool") != std::string::npos) {
            call = {"get_weather", R"({"city":"Paris"})"};
        }
        const std::string created = R"({"type":"response.created","response":{"id":"resp_1","status":"in_progress"}})";
        const std::string completed = R"({"type":"response.completed","response":{"id":"resp_1","status":"completed","usage":{"input_tokens":5,"output_tokens":2,"total_tokens":7}}})";
        Events e{{"response.created", created}};
        if (call) {
            e.push_back({"response.output_item.added", R"({"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":")" + call->first + R"(","arguments":""}})"});
            e.push_back({"response.function_call_arguments.delta", R"({"type":"response.function_call_arguments.delta","item_id":"fc_1","output_index":0,"delta":)" + jsonString(call->second) + "}"});
            e.push_back({"response.function_call_arguments.done", R"({"type":"response.function_call_arguments.done","item_id":"fc_1","output_index":0,"arguments":)" + jsonString(call->second) + "}"});
        } else {
            e.push_back({"response.output_text.delta", R"({"type":"response.output_text.delta","item_id":"msg_1","output_index":0,"content_index":0,"delta":)" + jsonString(text) + "}"});
        }
        e.push_back({"response.completed", completed});
        return e;
    }
    static Events openaiEvents(bool tool) {
        const std::string pre = R"({"id":"c1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":)";
        if (tool) {
            return {{"", pre + R"({"role":"assistant","tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_weather","arguments":""}}]},"finish_reason":null}]})"},
                    {"", pre + R"({"tool_calls":[{"index":0,"function":{"arguments":"{\"city\":"}}]},"finish_reason":null}]})"},
                    {"", pre + R"({"tool_calls":[{"index":0,"function":{"arguments":"\"Paris\"}"}}]},"finish_reason":null}]})"},
                    {"", pre + R"({},"finish_reason":"tool_calls"}]})"},
                    {"", "[DONE]"}};
        }
        return {{"", pre + R"({"role":"assistant","content":"Hello"},"finish_reason":null}]})"},
                {"", pre + R"({"content":" world"},"finish_reason":null}]})"},
                {"", pre + R"({},"finish_reason":"stop"}]})"},
                {"", "[DONE]"}};
    }
    static std::pair<Events, std::pair<std::string, std::string>> openaiSlow() {
        const std::string pre = R"({"id":"c1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":)";
        return {{{"", pre + R"({"role":"assistant","content":"tick"},"finish_reason":null}]})"}},
                {"", pre + R"({"content":" tick"},"finish_reason":null}]})"}};
    }
    static Events anthropicHead() {
        return {{"message_start", R"({"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-fake-1","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":5,"output_tokens":0}}})"}};
    }
    static Events anthropicEvents(bool tool) {
        Events e = anthropicHead();
        if (tool) {
            e.push_back({"content_block_start", R"({"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"get_weather","input":{}}})"});
            e.push_back({"content_block_delta", R"({"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"city\":"}})"});
            e.push_back({"content_block_delta", R"({"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"\"Paris\"}"}})"});
            e.push_back({"content_block_stop", R"({"type":"content_block_stop","index":0})"});
            e.push_back({"message_delta", R"({"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":7}})"});
        } else {
            e.push_back({"content_block_start", R"({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}})"});
            e.push_back({"content_block_delta", R"({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}})"});
            e.push_back({"content_block_delta", R"({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" world"}})"});
            e.push_back({"content_block_stop", R"({"type":"content_block_stop","index":0})"});
            e.push_back({"message_delta", R"({"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":2}})"});
        }
        e.push_back({"message_stop", R"({"type":"message_stop"})"});
        return e;
    }
    static std::pair<Events, std::pair<std::string, std::string>> anthropicSlow() {
        Events e = anthropicHead();
        e.push_back({"content_block_start", R"({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}})"});
        return {e, {"content_block_delta", R"({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" tick"}})"}};
    }

    WinsockGuard m_winsock;
    Dialect m_dialect;
    std::string m_redirectTo;
    NativeSocket m_listen = kInvalidSocket;
    int m_port = 0;
    std::atomic<bool> m_stop{false};
    std::atomic<int> m_streamed{0};
    std::thread m_accept;
    mutable std::mutex m_mutex;
    std::vector<std::thread> m_threads;          // guarded by m_mutex
    std::vector<Request> m_requests;             // guarded by m_mutex
    std::vector<std::tuple<std::string, std::string, std::string>> m_agentScenarios; // guarded by m_mutex
    std::string m_requiredKey;                   // guarded by m_mutex
    std::optional<std::chrono::steady_clock::time_point> m_closedAt; // guarded by m_mutex
    std::mutex m_bulkMutex;
    std::condition_variable m_bulkCv;
    bool m_bulkEntered = false;                  // guarded by m_bulkMutex
    bool m_bulkReleased = false;                 // guarded by m_bulkMutex
    std::atomic<std::size_t> m_bulkBytesSent{0};
};

} // namespace fake_vendor
