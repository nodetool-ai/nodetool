// One contract suite on the fake, local and server Runs backends, plus the
// server's wire format against a loopback run socket.
#include <nodetool/runs/fake.h>
#include <nodetool/runs/msgpack.h>
#include <nodetool/runs/runs.h>
#ifdef NODETOOL_RUNS_TEST_LOCAL
#include <nodetool/runs/local.h>
#endif
#ifdef NODETOOL_RUNS_TEST_SERVER
#include <nodetool/runs/server.h>
#endif

#include <nlohmann/json.hpp>

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>
#endif

#include <array>
#include <atomic>
#include <bit>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <deque>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iostream>
#include <map>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

using namespace nodetool;
using namespace nodetool::runs;
using Json = nlohmann::json;
using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;

#define CHECK(x) do { if (!(x)) throw std::runtime_error(std::string("line ") + std::to_string(__LINE__) + ": " #x); } while (false)

namespace {

// Test thread only for pump(). post() is thread-safe: mutex guards the queue.
class QueueReceiver final : public Receiver {
public:
    void post(std::function<void()> fn) override {
        {
            std::lock_guard lock(m_mutex);
            m_queue.push_back(std::move(fn));
        }
        m_cv.notify_all();
    }
    // Runs queued functions until `done` or the timeout. Returns done().
    bool pumpUntil(const std::function<bool()>& done, std::chrono::milliseconds timeout = 5s) {
        const auto deadline = Clock::now() + timeout;
        while (!done()) {
            std::function<void()> fn;
            {
                std::unique_lock lock(m_mutex);
                if (!m_cv.wait_until(lock, deadline, [&] { return !m_queue.empty(); })) return done();
                fn = std::move(m_queue.front());
                m_queue.pop_front();
            }
            fn();
        }
        return true;
    }
    void drain() { (void)pumpUntil([] { return false; }, 50ms); }

private:
    std::mutex m_mutex;
    std::condition_variable m_cv;
    std::deque<std::function<void()>> m_queue;  // guarded by m_mutex
};

std::string canonical(const std::string& json) { return Json::parse(json).dump(); }

const char* kGraph = R"({"id":"w1","name":"Flow","settings":{"a":1},"graph":{"nodes":[
  {"id":"n1","type":"nodetool.constant.Integer","data":{"value":1}},
  {"id":"n2","type":"nodetool.output.Output","data":{},"ui_properties":{"bypassed":true}}],
  "edges":[{"id":"e1","source":"n1","target":"n2"}]}})";

RunRequest request(std::string projectId = {}) {
    RunRequest r;
    r.workflowId = "w1";
    r.projectId = std::move(projectId);
    r.graph = bytesOf(kGraph);
    r.params = bytesOf(R"({"x":1})");
    return r;
}

template<class T> Result<T> waitOp(Op<T> op) { return std::move(op).wait(); }

// ---------------------------------------------------------------------------
// Harnesses: each drives one backend from the far side.

class Harness {
public:
    virtual ~Harness() = default;
    std::unique_ptr<Runs> runs;
    // Delivers a backend-side message of `job`.
    virtual void emit(const std::string& job, const std::string& json) = 0;
    // The far side saw `job` start.
    virtual bool started(const std::string& job) = 0;
    virtual bool cancelled(const std::string& job) = 0;
    // "<job>/<node>=<canonical properties>".
    virtual std::vector<std::string> updates() = 0;
    // Drops the link. False when the backend has none.
    virtual bool drop() = 0;
    virtual void restore() = 0;
    // Whether the backend drops replayed frames by job_seq.
    virtual bool dedupes() const { return true; }
};

class FakeHarness final : public Harness {
public:
    FakeHarness() : server(std::make_shared<fake::RunServer>()) { runs = fake::make({nullptr, server}); }
    void emit(const std::string& job, const std::string& json) override {
        auto value = Json::parse(json);
        value["job_id"] = job;
        server->emit(job, value.dump());
    }
    bool started(const std::string& job) override {
        const auto jobs = server->jobs();
        return std::find(jobs.begin(), jobs.end(), job) != jobs.end();
    }
    bool cancelled(const std::string& job) override {
        const auto list = server->cancelled();
        return std::find(list.begin(), list.end(), job) != list.end();
    }
    std::vector<std::string> updates() override {
        std::vector<std::string> out;
        for (const auto& u : server->updates()) {
            const auto eq = u.find('=');
            out.push_back(u.substr(0, eq + 1) + canonical(u.substr(eq + 1)));
        }
        return out;
    }
    bool drop() override { server->dropLink(); return true; }
    void restore() override { server->restoreLink(); }
    std::shared_ptr<fake::RunServer> server;
};

#ifdef NODETOOL_RUNS_TEST_LOCAL
// Thread-safe scripted engine. mutex guards handlers and records. Like the graph
// runner, a cancel ends the job with a cancelled job_update as its last message.
class ScriptedEngine final : public local::Engine {
public:
    struct Records {
        std::mutex mutex;
        std::map<std::string, Handler> handlers;
        std::vector<std::string> cancelled;
        std::vector<std::string> updates;
        std::vector<std::string> graphs;
        std::vector<std::string> triggerEvents;
        bool ready = true;
        bool throwOnSubmit = false;
        // Runs inside canRun(), unlocked, so a test can hold a start() on the lane.
        std::function<void()> onCanRun;
        // Runs inside submit(), unlocked, before the job is known.
        std::function<void()> onSubmit;
    };
    explicit ScriptedEngine(std::shared_ptr<Records> records) : m_records(std::move(records)) {}
    bool ready() const override {
        std::lock_guard lock(m_records->mutex);
        return m_records->ready;
    }
    bool canRun(const std::string& graphJson) const override {
        std::function<void()> hook;
        {
            std::lock_guard lock(m_records->mutex);
            hook = std::exchange(m_records->onCanRun, {});
        }
        if (hook) hook();
        return graphJson.find("Unsupported") == std::string::npos;
    }
    void submit(std::string jobId, std::string, std::string graphJson, std::string, Handler onMessage,
                std::string triggerEventJson = {}) override {
        std::function<void()> hook;
        {
            std::lock_guard lock(m_records->mutex);
            hook = std::exchange(m_records->onSubmit, {});
        }
        if (hook) hook();
        std::lock_guard lock(m_records->mutex);
        if (m_records->throwOnSubmit) throw std::runtime_error("submit failed");
        m_records->handlers[jobId] = std::move(onMessage);
        m_records->graphs.push_back(std::move(graphJson));
        m_records->triggerEvents.push_back(std::move(triggerEventJson));
    }
    bool cancel(const std::string& jobId) override {
        Handler handler;
        {
            std::lock_guard lock(m_records->mutex);
            const auto it = m_records->handlers.find(jobId);
            if (it == m_records->handlers.end()) return false;
            handler = std::move(it->second);
            m_records->handlers.erase(it);
            m_records->cancelled.push_back(jobId);
        }
        handler(R"({"type":"job_update","status":"cancelled"})", true);
        return true;
    }
    bool updateNodeProperties(const std::string& jobId, const std::string& nodeId, const std::string& props) override {
        std::lock_guard lock(m_records->mutex);
        if (!m_records->handlers.contains(jobId)) return false;
        m_records->updates.push_back(jobId + "/" + nodeId + "=" + canonical(props));
        return true;
    }

private:
    std::shared_ptr<Records> m_records;
};

class LocalHarness final : public Harness {
public:
    explicit LocalHarness(std::filesystem::path assetDir = {}) : records(std::make_shared<ScriptedEngine::Records>()) {
        local::LocalOptions options;
        options.engine = std::make_unique<ScriptedEngine>(records);
        options.assetDir = std::move(assetDir);
        runs = local::make(std::move(options));
    }
    void emit(const std::string& job, const std::string& json) override {
        ScriptedEngine::Handler handler;
        {
            std::lock_guard lock(records->mutex);
            handler = records->handlers.at(job);
        }
        // The runner calls handlers on its worker thread.
        std::thread([&] { handler(json, false); }).join();
    }
    bool started(const std::string& job) override {
        std::lock_guard lock(records->mutex);
        return records->handlers.contains(job);
    }
    bool cancelled(const std::string& job) override {
        std::lock_guard lock(records->mutex);
        return std::find(records->cancelled.begin(), records->cancelled.end(), job) != records->cancelled.end();
    }
    std::vector<std::string> updates() override {
        std::lock_guard lock(records->mutex);
        return records->updates;
    }
    bool drop() override { return false; }
    void restore() override {}
    bool dedupes() const override { return false; }
    std::shared_ptr<ScriptedEngine::Records> records;
};
#endif

#ifdef NODETOOL_RUNS_TEST_SERVER
#ifdef _WIN32
using SocketHandle = SOCKET;
constexpr SocketHandle kInvalid = INVALID_SOCKET;
int pollOne(SocketHandle fd, short events, int ms) { WSAPOLLFD p{}; p.fd = fd; p.events = events; return ::WSAPoll(&p, 1, ms); }
void closeSocket(SocketHandle fd) { ::closesocket(fd); }
#else
using SocketHandle = int;
constexpr SocketHandle kInvalid = -1;
int pollOne(SocketHandle fd, short events, int ms) { pollfd p{}; p.fd = fd; p.events = events; return ::poll(&p, 1, ms); }
void closeSocket(SocketHandle fd) { ::close(fd); }
#endif
#ifdef MSG_NOSIGNAL
constexpr int kSendFlags = MSG_NOSIGNAL;
#else
constexpr int kSendFlags = 0;
#endif

std::array<std::uint8_t, 20> sha1(std::string_view input) {
    std::array<std::uint32_t, 5> h = {0x67452301U, 0xEFCDAB89U, 0x98BADCFEU, 0x10325476U, 0xC3D2E1F0U};
    std::vector<std::uint8_t> msg(input.begin(), input.end());
    const std::uint64_t bits = static_cast<std::uint64_t>(msg.size()) * 8U;
    msg.push_back(0x80U);
    while (msg.size() % 64U != 56U) msg.push_back(0);
    for (int i = 7; i >= 0; --i) msg.push_back(static_cast<std::uint8_t>(bits >> (static_cast<unsigned>(i) * 8U)));
    for (std::size_t chunk = 0; chunk < msg.size(); chunk += 64U) {
        std::array<std::uint32_t, 80> w{};
        for (std::size_t i = 0; i < 16; ++i) {
            const auto o = chunk + i * 4;
            w[i] = (std::uint32_t(msg[o]) << 24U) | (std::uint32_t(msg[o + 1]) << 16U) | (std::uint32_t(msg[o + 2]) << 8U) | std::uint32_t(msg[o + 3]);
        }
        for (std::size_t i = 16; i < 80; ++i) w[i] = std::rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
        auto [a, b, c, d, e] = h;
        for (std::size_t i = 0; i < 80; ++i) {
            std::uint32_t f = 0, k = 0;
            if (i < 20) { f = (b & c) | (~b & d); k = 0x5A827999U; }
            else if (i < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1U; }
            else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDCU; }
            else { f = b ^ c ^ d; k = 0xCA62C1D6U; }
            const auto t = std::rotl(a, 5) + f + e + k + w[i];
            e = d; d = c; c = std::rotl(b, 30); b = a; a = t;
        }
        h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e;
    }
    std::array<std::uint8_t, 20> out{};
    for (std::size_t i = 0; i < 5; ++i) for (std::size_t j = 0; j < 4; ++j) out[i * 4 + j] = std::uint8_t(h[i] >> (24 - 8 * j));
    return out;
}

std::string base64(std::span<const std::uint8_t> data) {
    static constexpr char kTab[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    for (std::size_t i = 0; i < data.size(); i += 3) {
        const std::uint32_t t = (std::uint32_t(data[i]) << 16U) | (i + 1 < data.size() ? std::uint32_t(data[i + 1]) << 8U : 0U) |
                                (i + 2 < data.size() ? std::uint32_t(data[i + 2]) : 0U);
        out.push_back(kTab[(t >> 18U) & 63U]);
        out.push_back(kTab[(t >> 12U) & 63U]);
        out.push_back(i + 1 < data.size() ? kTab[(t >> 6U) & 63U] : '=');
        out.push_back(i + 2 < data.size() ? kTab[t & 63U] : '=');
    }
    return out;
}

// Thread-safe loopback run socket. mutex guards the frames, the live connection and
// the counters. One accept thread serves connections one after another.
class RunSocketServer {
public:
    RunSocketServer() {
        m_listen = ::socket(AF_INET, SOCK_STREAM, 0);
        if (m_listen == kInvalid) throw std::runtime_error("LOOPBACK_UNAVAILABLE");
        int one = 1;
        ::setsockopt(m_listen, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&one), sizeof(one));
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        socklen_t len = sizeof(addr);
        if (::bind(m_listen, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0 || ::listen(m_listen, 8) != 0 ||
            ::getsockname(m_listen, reinterpret_cast<sockaddr*>(&addr), &len) != 0) {
            throw std::runtime_error("LOOPBACK_UNAVAILABLE");
        }
        m_port = ntohs(addr.sin_port);
        m_thread = std::jthread([this](std::stop_token stop) { serve(stop); });
    }
    ~RunSocketServer() {
        m_thread.request_stop();
        m_thread.join();
        closeSocket(m_listen);
    }
    RunSocketServer(const RunSocketServer&) = delete;
    RunSocketServer& operator=(const RunSocketServer&) = delete;

    std::string base() const { return "http://127.0.0.1:" + std::to_string(m_port); }

    // Decoded client frames, oldest first.
    std::vector<Json> frames() const {
        std::lock_guard lock(m_mutex);
        return m_frames;
    }
    std::optional<Json> frame(const std::string& command, const std::function<bool(const Json&)>& match = {}) const {
        for (const auto& f : frames()) {
            if (f.value("command", "") == command && (!match || match(f["data"]))) return f;
        }
        return std::nullopt;
    }
    bool waitFrame(const std::string& command, const std::function<bool(const Json&)>& match = {}, std::chrono::milliseconds t = 5s) const {
        const auto deadline = Clock::now() + t;
        while (Clock::now() < deadline) {
            if (frame(command, match)) return true;
            std::this_thread::sleep_for(5ms);
        }
        return false;
    }
    int connections() const {
        std::lock_guard lock(m_mutex);
        return m_connections;
    }
    std::string authorization() const {
        std::lock_guard lock(m_mutex);
        return m_authorization;
    }
    void sendJson(const std::string& json) {
        auto bytes = encodeMsgPack(json);
        if (!bytes) throw std::runtime_error("bad test JSON");
        std::string frame;
        frame.push_back(static_cast<char>(0x82));
        const auto n = bytes.value().size();
        if (n < 126) frame.push_back(static_cast<char>(n));
        else { frame.push_back(126); frame.push_back(static_cast<char>(n >> 8U)); frame.push_back(static_cast<char>(n & 0xffU)); }
        frame.append(reinterpret_cast<const char*>(bytes.value().view().data()), n);
        std::lock_guard lock(m_mutex);
        m_outbound.push_back(std::move(frame));
    }
    // Queues an unmasked text frame of any length.
    void sendText(const std::string& text) {
        std::string frame;
        frame.push_back(static_cast<char>(0x81));
        const auto n = text.size();
        if (n < 126) {
            frame.push_back(static_cast<char>(n));
        } else if (n < 65536) {
            frame.push_back(126);
            frame.push_back(static_cast<char>(n >> 8U));
            frame.push_back(static_cast<char>(n & 0xffU));
        } else {
            frame.push_back(127);
            for (int i = 7; i >= 0; --i) frame.push_back(static_cast<char>((n >> (8U * static_cast<unsigned>(i))) & 0xffU));
        }
        frame += text;
        std::lock_guard lock(m_mutex);
        m_outbound.push_back(std::move(frame));
    }
    // Closes the live connection without a close frame.
    void dropConnection() {
        std::lock_guard lock(m_mutex);
        m_drop = true;
    }
    // While refusing, upgrades are answered with 503.
    void refuse(bool on) {
        std::lock_guard lock(m_mutex);
        m_refuse = on;
    }

private:
    static bool sendAll(SocketHandle fd, std::string_view data) {
        while (!data.empty()) {
            const auto n = ::send(fd, data.data(), static_cast<int>(data.size()), kSendFlags);
            if (n <= 0) return false;
            data.remove_prefix(static_cast<std::size_t>(n));
        }
        return true;
    }

    void serve(std::stop_token stop) {
        while (!stop.stop_requested()) {
            if (pollOne(m_listen, POLLIN, 20) <= 0) continue;
            const SocketHandle client = ::accept(m_listen, nullptr, nullptr);
            if (client == kInvalid) continue;
#ifdef SO_NOSIGPIPE
            int one = 1;
            ::setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
#endif
            handle(client, stop);
            closeSocket(client);
        }
    }

    void handle(SocketHandle fd, const std::stop_token& stop) {
        std::string buffer;
        auto end = std::string::npos;
        while ((end = buffer.find("\r\n\r\n")) == std::string::npos) {
            if (stop.stop_requested()) return;
            if (pollOne(fd, POLLIN, 20) <= 0) continue;
            char tmp[4096];
            const auto n = ::recv(fd, tmp, sizeof(tmp), 0);
            if (n <= 0) return;
            buffer.append(tmp, static_cast<std::size_t>(n));
        }
        const std::string head = buffer.substr(0, end);
        buffer.erase(0, end + 4);
        std::string key, auth;
        std::size_t pos = 0;
        while ((pos = head.find("\r\n", pos)) != std::string::npos) {
            pos += 2;
            const auto next = head.find("\r\n", pos);
            const auto line = head.substr(pos, next == std::string::npos ? std::string::npos : next - pos);
            const auto colon = line.find(':');
            if (colon == std::string::npos) continue;
            std::string name = line.substr(0, colon);
            for (auto& c : name) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
            auto value = line.substr(colon + 1);
            while (!value.empty() && value.front() == ' ') value.erase(0, 1);
            if (name == "sec-websocket-key") key = value;
            if (name == "authorization") auth = value;
        }
        {
            std::lock_guard lock(m_mutex);
            if (m_refuse) {
                (void)sendAll(fd, "HTTP/1.1 503 Busy\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                return;
            }
            ++m_connections;
            m_authorization = auth;
            m_drop = false;
            m_outbound.clear();
        }
        const auto digest = sha1(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
        if (!sendAll(fd, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
                             base64(digest) + "\r\n\r\n")) {
            return;
        }
        while (!stop.stop_requested()) {
            std::vector<std::string> out;
            {
                std::lock_guard lock(m_mutex);
                if (m_drop) return;
                out.swap(m_outbound);
            }
            for (const auto& f : out) if (!sendAll(fd, f)) return;
            if (pollOne(fd, POLLIN, 5) > 0) {
                char tmp[65536];
                const auto n = ::recv(fd, tmp, sizeof(tmp), 0);
                if (n <= 0) return;
                buffer.append(tmp, static_cast<std::size_t>(n));
            }
            while (parseFrame(buffer, fd)) {}
        }
    }

    // Consumes one masked client frame from `buffer`. Records binary frames and answers reconnect_job.
    bool parseFrame(std::string& buffer, SocketHandle fd) {
        if (buffer.size() < 2) return false;
        const auto b0 = static_cast<std::uint8_t>(buffer[0]);
        const auto b1 = static_cast<std::uint8_t>(buffer[1]);
        std::size_t len = b1 & 0x7fU;
        std::size_t at = 2;
        if (len == 126) {
            if (buffer.size() < 4) return false;
            len = (std::size_t(std::uint8_t(buffer[2])) << 8U) | std::uint8_t(buffer[3]);
            at = 4;
        } else if (len == 127) {
            if (buffer.size() < 10) return false;
            len = 0;
            for (int i = 0; i < 8; ++i) len = (len << 8U) | std::uint8_t(buffer[2 + i]);
            at = 10;
        }
        if (buffer.size() < at + 4 + len) return false;
        const std::string mask = buffer.substr(at, 4);
        std::vector<std::byte> payload(len);
        for (std::size_t i = 0; i < len; ++i) payload[i] = std::byte(std::uint8_t(buffer[at + 4 + i]) ^ std::uint8_t(mask[i % 4]));
        buffer.erase(0, at + 4 + len);
        const auto opcode = b0 & 0x0fU;
        if (opcode == 0x8) return true;
        if (opcode == 0x9) {  // ping: answer with pong
            std::string pong{static_cast<char>(0x8a), 0};
            (void)sendAll(fd, pong);
            return true;
        }
        Json value;
        if (opcode == 0x2) {
            auto decoded = decodeMsgPack(payload);
            if (!decoded) return true;
            value = Json::parse(decoded.value());
        } else if (opcode == 0x1) {
            value = Json::parse(std::string(reinterpret_cast<const char*>(payload.data()), payload.size()), nullptr, false);
        }
        std::lock_guard lock(m_mutex);
        m_frames.push_back(value);
        if (value.value("command", "") == "reconnect_job") {
            const auto& data = value["data"];
            const Json resumed{{"type", "job_resumed"}, {"status", "running"}, {"job_id", data["job_id"]}, {"last_seq", data["last_seq"]}};
            auto bytes = encodeMsgPack(resumed.dump());
            std::string frame{static_cast<char>(0x82), static_cast<char>(bytes.value().size())};
            frame.append(reinterpret_cast<const char*>(bytes.value().view().data()), bytes.value().size());
            m_outbound.push_back(std::move(frame));
        }
        return true;
    }

    SocketHandle m_listen = kInvalid;
    std::uint16_t m_port = 0;
    mutable std::mutex m_mutex;
    std::vector<Json> m_frames;           // guarded by m_mutex
    std::vector<std::string> m_outbound;  // guarded by m_mutex
    int m_connections = 0;                // guarded by m_mutex
    std::string m_authorization;          // guarded by m_mutex
    bool m_drop = false;                  // guarded by m_mutex
    bool m_refuse = false;                // guarded by m_mutex
    std::jthread m_thread;
};

ReconnectPolicy fastPolicy(int maxAttempts = 0) {
    ReconnectPolicy policy;
    policy.intervalMs = 20;
    policy.maxIntervalMs = 40;
    policy.maxAttempts = maxAttempts;
    policy.jitter = [] { return 0.0; };
    return policy;
}

std::unique_ptr<Runs> openServer(const RunSocketServer& socket, ReconnectPolicy policy = fastPolicy()) {
    server::ServerOptions options;
    options.baseUrl = socket.base();
    options.token = "secret-token";
    options.policy = std::move(policy);
    auto opened = server::open(std::move(options));
    if (!opened) throw std::runtime_error("open failed: " + opened.error().message);
    return std::move(opened).value();
}

bool waitLink(Runs& runs, QueueReceiver& receiver, LinkState want, int* attemptOut = nullptr) {
    LinkState seen = LinkState::Connecting;
    int attempt = 0;
    auto sub = runs.watchLink(std::shared_ptr<Receiver>(&receiver, [](Receiver*) {}), [&](LinkState s, int a) { seen = s; attempt = a; });
    const bool ok = receiver.pumpUntil([&] { return seen == want; });
    if (attemptOut) *attemptOut = attempt;
    return ok;
}

class ServerHarness final : public Harness {
public:
    ServerHarness() : socket(std::make_unique<RunSocketServer>()) {
        runs = openServer(*socket);
        auto receiver = std::make_shared<QueueReceiver>();
        if (!waitLink(*runs, *receiver, LinkState::Ready)) throw std::runtime_error("server link never ready");
    }
    ~ServerHarness() override {
        // The backend goes first: it closes its socket before the loopback server joins.
        if (runs) (void)runs->shutdown(Clock::now() + 1s);
    }
    ServerHarness(const ServerHarness&) = delete;
    ServerHarness& operator=(const ServerHarness&) = delete;
    void emit(const std::string& job, const std::string& json) override {
        auto value = Json::parse(json);
        value["job_id"] = job;
        socket->sendJson(value.dump());
    }
    bool started(const std::string& job) override {
        return socket->waitFrame("run_job", [&](const Json& d) { return d.value("job_id", "") == job; });
    }
    bool cancelled(const std::string& job) override {
        return socket->waitFrame("cancel_job", [&](const Json& d) { return d.value("job_id", "") == job; });
    }
    std::vector<std::string> updates() override {
        (void)socket->waitFrame("update_node_properties", {}, 2s);
        std::vector<std::string> out;
        for (const auto& f : socket->frames()) {
            if (f.value("command", "") != "update_node_properties") continue;
            const auto& d = f["data"];
            out.push_back(d["job_id"].get<std::string>() + "/" + d["node_id"].get<std::string>() + "=" + d["properties"].dump());
        }
        return out;
    }
    bool drop() override { socket->refuse(true); socket->dropConnection(); return true; }
    void restore() override { socket->refuse(false); }
    std::unique_ptr<RunSocketServer> socket;
};
#endif

std::unique_ptr<Harness> harness(const std::string& backend) {
    if (backend == "fake") return std::make_unique<FakeHarness>();
#ifdef NODETOOL_RUNS_TEST_LOCAL
    if (backend == "local") return std::make_unique<LocalHarness>();
#endif
#ifdef NODETOOL_RUNS_TEST_SERVER
    if (backend == "server") return std::make_unique<ServerHarness>();
#endif
    throw std::runtime_error("backend not built: " + backend);
}

// Collects run events on the test thread.
struct Collector {
    std::shared_ptr<QueueReceiver> receiver = std::make_shared<QueueReceiver>();
    std::vector<Json> events;
    Subscription sub;
    explicit Collector(Runs& runs) {
        sub = runs.watch(receiver, [this](const RunEvent& e) {
            auto value = Json::parse(textOf(e.message));
            value["__job"] = e.jobId;
            events.push_back(std::move(value));
        });
    }
    bool until(const std::function<bool(const Json&)>& match, std::chrono::milliseconds t = 5s) {
        return receiver->pumpUntil([&] {
            return std::any_of(events.begin(), events.end(), match);
        }, t);
    }
};

std::string startOne(Harness& h) {
    auto id = waitOp(h.runs->start(request()));
    if (!id) throw std::runtime_error("start failed: " + id.error().message);
    return id.value();
}

// ---------------------------------------------------------------------------
// Contract cases.

void contractStart(Harness& h) {
    const auto id = startOne(h);
    CHECK(id.size() == 32);
    CHECK(id.find_first_not_of("0123456789abcdef") == std::string::npos);
    CHECK(h.started(id));
    const auto other = startOne(h);
    CHECK(other != id);
    // A caller's job ID is the run's ID, so the caller can track it before start() completes.
    auto named = request();
    named.jobId = std::string(31, 'c') + "1";
    auto started = waitOp(h.runs->start(named));
    CHECK(started && started.value() == named.jobId);
    CHECK(h.started(named.jobId));
}

void contractOrder(Harness& h) {
    Collector events(*h.runs);
    const auto id = startOne(h);
    CHECK(h.started(id));
    for (int seq = 1; seq <= 5; ++seq) {
        h.emit(id, R"({"type":"node_update","node_id":"n1","job_seq":)" + std::to_string(seq) + "}");
    }
    if (h.dedupes()) h.emit(id, R"({"type":"node_update","node_id":"n1","job_seq":3})");
    h.emit(id, R"({"type":"job_update","status":"completed","job_seq":6})");
    CHECK(events.until([](const Json& e) { return e.value("status", "") == "completed"; }));
    events.receiver->drain();
    std::vector<int> seqs;
    for (const auto& e : events.events) {
        CHECK(e["__job"] == id);
        CHECK(e.value("job_id", "") == id);
        seqs.push_back(e["job_seq"].get<int>());
    }
    CHECK((seqs == std::vector<int>{1, 2, 3, 4, 5, 6}));
}

void contractCancel(Harness& h) {
    const auto id = startOne(h);
    CHECK(h.started(id));
    const auto begin = Clock::now();
    auto result = waitOp(h.runs->cancel(id));
    const auto took = Clock::now() - begin;
    CHECK(result);
    std::cerr << "cancel returned in " << std::chrono::duration_cast<std::chrono::microseconds>(took).count() << " us\n";
    CHECK(took < 20ms);
    CHECK(h.cancelled(id));
    auto unknown = waitOp(h.runs->cancel(std::string(32, 'f')));
    CHECK(!unknown && unknown.error().code == Errc::NotFound);
}

void contractUpdate(Harness& h) {
    const auto id = startOne(h);
    CHECK(h.started(id));
    CHECK(waitOp(h.runs->updateNode(id, "n1", bytesOf(R"({"value":2})"))));
    auto invalid = waitOp(h.runs->updateNode(id, "", bytesOf(R"({"value":2})")));
    CHECK(!invalid && invalid.error().code == Errc::Invalid);
    auto unknown = waitOp(h.runs->updateNode(std::string(32, 'e'), "n1", bytesOf(R"({"value":2})")));
    CHECK(!unknown && unknown.error().code == Errc::NotFound);
    const auto updates = h.updates();
    CHECK(updates.size() == 1);
    CHECK(updates[0] == id + "/n1=" + canonical(R"({"value":2})"));
}

void contractReconnect(Harness& h) {
    auto receiver = std::make_shared<QueueReceiver>();
    std::vector<std::pair<LinkState, int>> states;
    auto link = h.runs->watchLink(receiver, [&](LinkState s, int a) { states.emplace_back(s, a); });
    CHECK(receiver->pumpUntil([&] { return !states.empty(); }));
    CHECK(states.front().first == LinkState::Ready);
    Collector events(*h.runs);
    const auto id = startOne(h);
    CHECK(h.started(id));
    h.emit(id, R"({"type":"node_update","node_id":"n1","job_seq":1})");
    h.emit(id, R"({"type":"node_update","node_id":"n1","job_seq":2})");
    CHECK(events.until([](const Json& e) { return e.value("job_seq", 0) == 2; }));
    if (!h.drop()) {
        // An in-process backend has no link to lose: it stays Ready and the run keeps going.
        h.emit(id, R"({"type":"node_update","node_id":"n1","job_seq":3})");
        CHECK(events.until([](const Json& e) { return e.value("job_seq", 0) == 3; }));
        receiver->drain();
        CHECK(states.size() == 1);
        return;
    }
    CHECK(receiver->pumpUntil([&] { return states.back().first == LinkState::Reconnecting; }));
    CHECK(states.back().second >= 1);
    auto offline = waitOp(h.runs->start(request()));
    CHECK(!offline && offline.error().code == Errc::Offline);
    h.restore();
    CHECK(receiver->pumpUntil([&] { return states.back().first == LinkState::Ready; }));
    CHECK(events.until([&](const Json& e) { return e.value("type", "") == "job_resumed" && e.value("job_id", "") == id; }));
    for (const auto& e : events.events) {
        if (e.value("type", "") == "job_resumed") CHECK(e.value("last_seq", 0) == 2);
    }
    // The resumed run keeps its sequence: a replay of seq 2 is dropped, seq 3 arrives.
    h.emit(id, R"({"type":"node_update","node_id":"n1","job_seq":2})");
    h.emit(id, R"({"type":"node_update","node_id":"n1","job_seq":3})");
    CHECK(events.until([](const Json& e) { return e.value("job_seq", 0) == 3; }));
    events.receiver->drain();
    int seq2 = 0;
    for (const auto& e : events.events) if (e.value("job_seq", 0) == 2) ++seq2;
    CHECK(seq2 == 1);
}

void contractShutdown(Harness& h) {
    Collector events(*h.runs);
    const auto id = startOne(h);
    CHECK(h.started(id));
    const auto begin = Clock::now();
    const auto deadline = begin + 2s;
    CHECK(h.runs->shutdown(deadline) == ShutdownStatus::Complete);
    CHECK(Clock::now() < deadline);
    std::cerr << "shutdown took " << std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - begin).count() << " ms\n";
    auto after = waitOp(h.runs->start(request()));
    CHECK(!after && after.error().code == Errc::Cancelled);
    // A second shutdown returns the first outcome at once.
    CHECK(h.runs->shutdown(Clock::now()) == ShutdownStatus::Complete);
    events.receiver->drain();
}

// ---------------------------------------------------------------------------
// Library and backend-specific cases.

void caseMsgPack() {
    const std::string json = R"({"a":[1,-2,3.5,true,null,"xé"],"b":{"c":"d"},"n":4294967296})";
    auto bytes = encodeMsgPack(json);
    CHECK(bytes);
    auto back = decodeMsgPack(bytes.value().view());
    CHECK(back);
    CHECK(Json::parse(back.value()) == Json::parse(json));
    const auto bad = [](std::vector<std::uint8_t> raw) {
        std::vector<std::byte> b(raw.size());
        for (std::size_t i = 0; i < raw.size(); ++i) b[i] = std::byte(raw[i]);
        return !decodeMsgPack(b);
    };
    CHECK(bad({0xc4, 0x01, 0x00}));                     // bin
    CHECK(bad({0xd4, 0x01, 0x00}));                     // fixext
    CHECK(bad({0x82, 0xa1, 'a', 0x01, 0xa1, 'a', 0x02}));  // duplicate key
    CHECK(bad({0x81, 0x01, 0x01}));                     // number key
    CHECK(bad({0xa2, 0xc3, 0x28}));                     // invalid UTF-8
    CHECK(bad({0x01, 0x02}));                           // trailing byte
    CHECK(bad({0xcb, 0x7f, 0xf0, 0, 0, 0, 0, 0, 0}));   // infinity
    std::vector<std::uint8_t> deep(70, 0x91);
    deep.push_back(0x01);
    CHECK(bad(deep));
    std::vector<std::uint8_t> ok(60, 0x91);
    ok.push_back(0x01);
    CHECK(!bad(ok));
    CHECK(!encodeMsgPack("{not json"));
    // An array of millions of one-byte numbers fits the byte limit but not the node limit.
    std::vector<std::uint8_t> wide{0xdd, 0x00, 0x50, 0x00, 0x00};
    wide.resize(wide.size() + 0x500000, 0x01);
    CHECK(bad(wide));
}

// A watcher dropped before a publish ends outside the hub's lock: its captures may call the backend.
void caseHubDropReenters() {
    FakeHarness h;
    auto receiver = std::make_shared<QueueReceiver>();
    struct Reenter {
        Runs* runs;
        std::shared_ptr<Receiver> on;
        Reenter(Runs* r, std::shared_ptr<Receiver> recv) : runs(r), on(std::move(recv)) {}
        Reenter(const Reenter&) = delete;
        Reenter& operator=(const Reenter&) = delete;
        Reenter(Reenter&&) = delete;
        Reenter& operator=(Reenter&&) = delete;
        ~Reenter() { (void)runs->watch(on, [](const RunEvent&) {}); }
    };
    auto reenter = std::make_shared<Reenter>(h.runs.get(), receiver);
    auto sub = h.runs->watch(receiver, [reenter](const RunEvent&) {});
    reenter.reset();
    sub = {};
    const auto id = startOne(h);
    std::thread worker([&] { h.emit(id, R"({"type":"node_update","node_id":"n1"})"); });
    const auto deadline = Clock::now() + 5s;
    worker.join();
    CHECK(Clock::now() < deadline);
}

void caseRunGraph() {
    auto graph = runGraph(bytesOf(kGraph).view());
    CHECK(graph);
    const auto parsed = Json::parse(graph.value().graph);
    CHECK(parsed["nodes"].size() == 1);
    CHECK(parsed["edges"].empty());
    CHECK(graph.value().name == "Flow");
    CHECK(Json::parse(graph.value().settings) == Json::parse(R"({"a":1})"));
    auto bare = runGraph(bytesOf(R"({"nodes":[],"edges":[]})").view());
    CHECK(bare && bare.value().settings == "{}");
    auto missing = runGraph(bytesOf(R"({"graph":{"nodes":[]}})").view());
    CHECK(!missing && missing.error().code == Errc::Invalid);
    CHECK(isPersonalProject("") && isPersonalProject("default") && isPersonalProject("personal:7"));
    CHECK(!isPersonalProject("p1"));
}

#ifdef NODETOOL_RUNS_TEST_LOCAL
void caseLocalAdmits() {
    const auto dir = std::filesystem::temp_directory_path() / ("runs-assets-" + newJobId());
    std::filesystem::create_directories(dir / "1");
    LocalHarness h(dir);
    CHECK(h.runs->admits(request()));
    CHECK(!h.runs->admits(request("project-a")));
    auto unsupported = request();
    unsupported.graph = bytesOf(R"({"nodes":[{"id":"u","type":"x.Unsupported","data":{}}],"edges":[]})");
    CHECK(!h.runs->admits(unsupported));
    const std::string asset = "0123456789abcdef0123456789abcdef";
    auto withAsset = request();
    withAsset.graph = bytesOf(R"({"nodes":[{"id":"i","type":"nodetool.constant.Image","data":{"value":{"uri":"asset://)" + asset +
                              R"(.png"}}}],"edges":[]})");
    CHECK(!h.runs->admits(withAsset));
    auto refused = waitOp(h.runs->start(withAsset));
    CHECK(!refused && refused.error().code == Errc::Unsupported);
    std::ofstream(dir / "1" / (asset + ".png")) << "png";
    CHECK(h.runs->admits(withAsset));
    {
        std::lock_guard lock(h.records->mutex);
        h.records->ready = false;
    }
    CHECK(!h.runs->admits(request()));
    (void)h.runs->shutdown(Clock::now() + 1s);
    std::filesystem::remove_all(dir);
}

// A shutdown that begins while start() admits the run leaves no job running.
void caseLocalShutdownRace() {
    LocalHarness h;
    std::mutex gate;
    std::condition_variable cv;
    bool entered = false, release = false;
    {
        std::lock_guard lock(h.records->mutex);
        h.records->onCanRun = [&] {
            std::unique_lock lock(gate);
            entered = true;
            cv.notify_all();
            cv.wait(lock, [&] { return release; });
        };
    }
    auto started = h.runs->start(request());
    {
        std::unique_lock lock(gate);
        CHECK(cv.wait_for(lock, 5s, [&] { return entered; }));
    }
    ShutdownStatus status = ShutdownStatus::TimedOut;
    std::thread closer([&] { status = h.runs->shutdown(Clock::now() + 2s); });
    std::this_thread::sleep_for(50ms);
    {
        std::lock_guard lock(gate);
        release = true;
    }
    cv.notify_all();
    closer.join();
    auto result = waitOp(std::move(started));
    CHECK(!result && result.error().code == Errc::Cancelled);
    CHECK(status == ShutdownStatus::Complete);
}

// A runner that throws in submit() leaves no tracked job behind.
void caseLocalSubmitThrows() {
    LocalHarness h;
    {
        std::lock_guard lock(h.records->mutex);
        h.records->throwOnSubmit = true;
    }
    auto result = waitOp(h.runs->start(request()));
    CHECK(!result && result.error().code == Errc::Internal);
    const auto begin = Clock::now();
    CHECK(h.runs->shutdown(Clock::now() + 2s) == ShutdownStatus::Complete);
    CHECK(Clock::now() - begin < 500ms);
}

// A cancel of a running job does not wait behind a start() on the lane.
void caseLocalCancelNotBlocked() {
    LocalHarness h;
    const auto id = startOne(h);
    std::mutex gate;
    std::condition_variable cv;
    bool entered = false, release = false;
    {
        std::lock_guard lock(h.records->mutex);
        h.records->onCanRun = [&] {
            std::unique_lock lock(gate);
            entered = true;
            cv.notify_all();
            cv.wait_for(lock, 2s, [&] { return release; });
        };
    }
    auto slow = h.runs->start(request());
    {
        std::unique_lock lock(gate);
        CHECK(cv.wait_for(lock, 5s, [&] { return entered; }));
    }
    const auto begin = Clock::now();
    auto cancelled = waitOp(h.runs->cancel(id));
    const auto took = Clock::now() - begin;
    {
        std::lock_guard lock(gate);
        release = true;
    }
    cv.notify_all();
    CHECK(cancelled);
    CHECK(took < 20ms);
    CHECK(waitOp(std::move(slow)));
}

// A Stop that comes after start() tracks the job but before the engine knows
// it still cancels the run.
void caseLocalStopBeforeSubmit() {
    LocalHarness h;
    std::mutex gate;
    std::condition_variable cv;
    bool entered = false, release = false;
    {
        std::lock_guard lock(h.records->mutex);
        h.records->onSubmit = [&] {
            std::unique_lock lock(gate);
            entered = true;
            cv.notify_all();
            cv.wait_for(lock, 5s, [&] { return release; });
        };
    }
    auto r = request();
    r.jobId = std::string(32, 'a');
    auto started = h.runs->start(r);
    {
        std::unique_lock lock(gate);
        CHECK(cv.wait_for(lock, 5s, [&] { return entered; }));
    }
    auto stopped = waitOp(h.runs->cancel(r.jobId));
    {
        std::lock_guard lock(gate);
        release = true;
    }
    cv.notify_all();
    CHECK(stopped);
    CHECK(waitOp(std::move(started)));
    CHECK(h.cancelled(r.jobId));
    CHECK(h.runs->shutdown(Clock::now() + 2s) == ShutdownStatus::Complete);
}

#ifdef NODETOOL_RUNS_GUEST_BUNDLE
void caseLocalRunner() {
    bool httpFetchEnabled = false;
    auto runner = local::startRunner(NODETOOL_RUNS_GUEST_BUNDLE, {}, {}, {},
                                     [&](gr::HostOptions& options) { httpFetchEnabled = options.allowHttpFetch; });
    CHECK(httpFetchEnabled);
    CHECK(runner);
    CHECK(runner->waitUntilLoaded(60000));
    local::LocalOptions options;
    options.engine = local::graphRunnerEngine(runner);
    auto runs = local::make(std::move(options));
    Collector events(*runs);
    auto r = request();
    r.graph = bytesOf(R"({"nodes":[{"id":"a","type":"nodetool.constant.Integer","data":{"value":3}}],"edges":[]})");
    CHECK(runs->admits(r));
    auto id = waitOp(runs->start(r));
    CHECK(id);
    CHECK(events.until([](const Json& e) { return e.value("type", "") == "job_update" && e.value("status", "") == "completed"; }, 60s));
    CHECK(runs->shutdown(Clock::now() + 2s) == ShutdownStatus::Complete);
}
#endif
#endif

#ifdef NODETOOL_RUNS_TEST_SERVER
void caseServerWire() {
    RunSocketServer socket;
    auto runs = openServer(socket);
    auto receiver = std::make_shared<QueueReceiver>();
    CHECK(waitLink(*runs, *receiver, LinkState::Ready));
    CHECK(socket.authorization() == "Bearer secret-token");
    CHECK(socket.waitFrame("set_open_project", [](const Json& d) { return d["project_id"] == "default"; }));
    auto id = waitOp(runs->start(request("project-a")));
    CHECK(id);
    CHECK(socket.waitFrame("run_job"));
    const auto found = socket.frame("run_job");
    if (!found) throw std::runtime_error("no run_job frame");
    const auto& frame = *found;
    CHECK(frame["type"] == "run_job");
    const auto& d = frame["data"];
    CHECK(d["type"] == "run_job_request");
    CHECK(d["job_id"] == id.value());
    CHECK(d["workflow_id"] == "w1");
    CHECK(d["job_name"] == "Flow");
    CHECK(d["project_id"] == "project-a");
    CHECK(d["auth_token"] == "secret-token");
    CHECK(d["user_id"] == "1");
    CHECK(d["api_url"] == socket.base());
    CHECK(d["params"] == Json::parse(R"({"x":1})"));
    CHECK(d["settings"] == Json::parse(R"({"a":1})"));
    CHECK(d["graph"]["nodes"].size() == 1);
    CHECK(d["execution_strategy"] == "threaded");
    CHECK(d["concurrent"] == true && d["explicit_types"] == false);
    auto personal = waitOp(runs->start(request()));
    CHECK(personal);
    CHECK(socket.waitFrame("run_job", [&](const Json& data) { return data["job_id"] == personal.value(); }));
    const auto personalFrame = socket.frame("run_job", [&](const Json& data) { return data["job_id"] == personal.value(); });
    if (!personalFrame) throw std::runtime_error("no Personal run_job frame");
    CHECK(!personalFrame->at("data").contains("project_id"));
    CHECK(!personalFrame->at("data").contains("trigger_event"));
    auto triggeredReq = request();
    triggeredReq.triggerEvent = bytesOf(R"({"node_id":"start","payload":{"hello":"world"},"input_id":"in1"})");
    auto triggered = waitOp(runs->start(std::move(triggeredReq)));
    CHECK(triggered);
    CHECK(socket.waitFrame("run_job", [&](const Json& data) { return data["job_id"] == triggered.value(); }));
    const auto triggeredFrame = socket.frame("run_job", [&](const Json& data) { return data["job_id"] == triggered.value(); });
    if (!triggeredFrame) throw std::runtime_error("no triggered run_job frame");
    CHECK(triggeredFrame->at("data")["trigger_event"] == Json::parse(R"({"node_id":"start","payload":{"hello":"world"},"input_id":"in1"})"));
    // A server ping gets a MsgPack pong.
    socket.sendJson(R"({"type":"ping"})");
    const auto deadline = Clock::now() + 5s;
    bool pong = false;
    while (!pong && Clock::now() < deadline) {
        for (const auto& f : socket.frames()) pong = pong || f.value("type", "") == "pong";
        std::this_thread::sleep_for(5ms);
    }
    CHECK(pong);
    // resumeRuns asks for every run in flight on the open socket.
    CHECK(waitOp(nodetool::runs::server::resumeRuns(*runs)));
    CHECK(socket.waitFrame("reconnect_job", [&](const Json& data) { return data["job_id"] == personal.value(); }));
    CHECK(runs->shutdown(Clock::now() + 1s) == ShutdownStatus::Complete);
}

std::string lastOpenProject(const RunSocketServer& socket) {
    std::string last;
    for (const auto& f : socket.frames()) {
        if (f.value("command", "") == "set_open_project") last = f["data"].value("project_id", "");
    }
    return last;
}

// setOpenProject races the open's own set_open_project: the server ends on the project open now.
void caseServerOpenProjectRace() {
    for (int i = 0; i < 20; ++i) {
        RunSocketServer socket;
        auto runs = openServer(socket);
        // Called as the socket opens, so the open's snapshot may be the old project.
        const auto deadline = Clock::now() + 5s;
        while (socket.connections() < 1 && Clock::now() < deadline) std::this_thread::yield();
        server::setOpenProject(*runs, "project-r");
        auto receiver = std::make_shared<QueueReceiver>();
        CHECK(waitLink(*runs, *receiver, LinkState::Ready));
        CHECK(socket.waitFrame("set_open_project", [](const Json& d) { return d["project_id"] == "project-r"; }));
        std::this_thread::sleep_for(30ms);
        CHECK(lastOpenProject(socket) == "project-r");
        CHECK(runs->shutdown(Clock::now() + 1s) == ShutdownStatus::Complete);
    }
}

void caseServerOpenProject() {
    RunSocketServer socket;
    auto runs = openServer(socket);
    auto receiver = std::make_shared<QueueReceiver>();
    CHECK(waitLink(*runs, *receiver, LinkState::Ready));
    server::setOpenProject(*runs, "project-b");
    CHECK(socket.waitFrame("set_open_project", [](const Json& d) { return d["project_id"] == "project-b"; }));
    // The open's own frame may race the call above: the last frame names the project open now.
    std::this_thread::sleep_for(50ms);
    CHECK(lastOpenProject(socket) == "project-b");
    // Every reopen sends the project again.
    socket.dropConnection();
    const auto deadline = Clock::now() + 5s;
    while (socket.connections() < 2 && Clock::now() < deadline) std::this_thread::sleep_for(5ms);
    CHECK(socket.connections() >= 2);
    CHECK(waitLink(*runs, *receiver, LinkState::Ready));
    const auto deadline2 = Clock::now() + 5s;
    int sent = 0;
    while (sent < 2 && Clock::now() < deadline2) {
        sent = 0;
        for (const auto& f : socket.frames()) sent += f.value("command", "") == "set_open_project" && f["data"]["project_id"] == "project-b";
        std::this_thread::sleep_for(5ms);
    }
    CHECK(sent >= 2);
    server::setOpenProject(*runs, "personal:4");
    CHECK(socket.waitFrame("set_open_project", [](const Json& d) { return d["project_id"] == "default"; }));
    CHECK(runs->shutdown(Clock::now() + 1s) == ShutdownStatus::Complete);
}

// Concurrent shutdowns join the supervisor once and agree on the outcome.
void caseServerConcurrentShutdown() {
    for (int i = 0; i < 20; ++i) {
        RunSocketServer socket;
        auto runs = openServer(socket);
        auto receiver = std::make_shared<QueueReceiver>();
        CHECK(waitLink(*runs, *receiver, LinkState::Ready));
        ShutdownStatus a = ShutdownStatus::TimedOut, b = ShutdownStatus::TimedOut;
        std::thread first([&] { a = runs->shutdown(Clock::now() + 1s); });
        std::thread second([&] { b = runs->shutdown(Clock::now() + 1s); });
        first.join();
        second.join();
        CHECK(a == ShutdownStatus::Complete && b == ShutdownStatus::Complete);
    }
}

// A deeply nested text frame is dropped, and later frames still arrive.
void caseServerDeepText() {
    RunSocketServer socket;
    auto runs = openServer(socket);
    auto receiver = std::make_shared<QueueReceiver>();
    CHECK(waitLink(*runs, *receiver, LinkState::Ready));
    Collector events(*runs);
    const int depth = 200000;
    socket.sendText(R"({"type":"resource_change","event":"updated","resource_type":"workflow","resource":{"id":"w"},"ops":)" +
                    std::string(depth, '[') + std::string(depth, ']') + "}");
    socket.sendText(R"({"type":"system_stats","stats":{"cpu_percent":7}})");
    CHECK(events.until([](const Json& e) { return e.value("type", "") == "system_stats"; }));
    for (const auto& e : events.events) CHECK(e.value("type", "") != "resource_change");
    CHECK(runs->shutdown(Clock::now() + 1s) == ShutdownStatus::Complete);
}

// A jitter function that calls back into the backend runs without its lock held.
void caseServerJitterReenters() {
    RunSocketServer socket;
    socket.refuse(true);
    std::atomic<Runs*> self{nullptr};
    std::atomic<int> calls{0};
    auto policy = fastPolicy(3);
    policy.jitter = [&] {
        if (auto* r = self.load()) server::setOpenProject(*r, "project-j" + std::to_string(calls.load()));
        ++calls;
        return 0.0;
    };
    auto runs = openServer(socket, policy);
    self = runs.get();
    auto receiver = std::make_shared<QueueReceiver>();
    CHECK(waitLink(*runs, *receiver, LinkState::Down));
    CHECK(calls.load() >= 1);
    self = nullptr;
    CHECK(runs->shutdown(Clock::now() + 1s) == ShutdownStatus::Complete);
}

// A settled job takes no cancel.
void caseServerSettledCancel() {
    RunSocketServer socket;
    auto runs = openServer(socket);
    auto receiver = std::make_shared<QueueReceiver>();
    CHECK(waitLink(*runs, *receiver, LinkState::Ready));
    Collector events(*runs);
    auto id = waitOp(runs->start(request()));
    CHECK(id);
    CHECK(socket.waitFrame("run_job"));
    socket.sendJson(R"({"type":"job_update","status":"completed","job_id":")" + id.value() + R"("})");
    CHECK(events.until([](const Json& e) { return e.value("status", "") == "completed"; }));
    auto late = waitOp(runs->cancel(id.value()));
    CHECK(!late && late.error().code == Errc::NotFound);
    CHECK(runs->shutdown(Clock::now() + 1s) == ShutdownStatus::Complete);
}

// A run frame the socket refused to queue never left: the job is forgotten,
// and the next run starts.
void caseServerRefusedFrame() {
    RunSocketServer socket;
    auto runs = openServer(socket);
    auto receiver = std::make_shared<QueueReceiver>();
    CHECK(waitLink(*runs, *receiver, LinkState::Ready));
    auto big = request();
    Json graph = Json::parse(kGraph);
    graph["graph"]["nodes"][0]["data"]["value"] = std::string(std::size_t{17} << 20U, 'x');
    big.graph = bytesOf(graph.dump());
    big.jobId = std::string(32, 'b');
    auto refused = waitOp(runs->start(big));
    CHECK(!refused && refused.error().code == Errc::Busy);
    auto late = waitOp(runs->cancel(big.jobId));
    CHECK(!late && late.error().code == Errc::NotFound);
    auto next = waitOp(runs->start(request()));
    CHECK(next);
    CHECK(runs->shutdown(Clock::now() + 1s) == ShutdownStatus::Complete);
}

// A job ID reused after its run settled starts a fresh record that later
// evictions of the settled queue cannot free under the event handler.
void caseServerReusedJobId() {
    RunSocketServer socket;
    auto runs = openServer(socket);
    auto receiver = std::make_shared<QueueReceiver>();
    CHECK(waitLink(*runs, *receiver, LinkState::Ready));
    Collector events(*runs);
    const auto settle = [&](const std::string& id) {
        socket.sendJson(R"({"type":"job_update","status":"completed","job_id":")" + id + R"("})");
    };
    auto reused = request();
    reused.jobId = std::string(32, 'c');
    CHECK(waitOp(runs->start(reused)));
    settle(reused.jobId);
    CHECK(waitOp(runs->start(reused)));
    for (int i = 0; i < 255; ++i) {
        auto id = waitOp(runs->start(request()));
        CHECK(id);
        settle(id.value());
    }
    settle(reused.jobId);
    CHECK(events.receiver->pumpUntil([&] {
        return std::count_if(events.events.begin(), events.events.end(), [&](const Json& e) {
                   return e.value("__job", "") == reused.jobId && e.value("status", "") == "completed";
               }) >= 2;
    }, 30s));
    CHECK(runs->shutdown(Clock::now() + 1s) == ShutdownStatus::Complete);
}

void caseServerGiveUp() {
    RunSocketServer socket;
    socket.refuse(true);
    auto runs = openServer(socket, fastPolicy(2));
    auto receiver = std::make_shared<QueueReceiver>();
    int attempt = 0;
    CHECK(waitLink(*runs, *receiver, LinkState::Down, &attempt));
    CHECK(attempt == 2);
    auto offline = waitOp(runs->start(request()));
    CHECK(!offline && offline.error().code == Errc::Offline);
    // reconnectNow starts again from the first attempt once the server is back.
    socket.refuse(false);
    server::reconnectNow(*runs);
    CHECK(waitLink(*runs, *receiver, LinkState::Ready));
    CHECK(runs->shutdown(Clock::now() + 1s) == ShutdownStatus::Complete);
}

void caseServerUntracked() {
    RunSocketServer socket;
    auto runs = openServer(socket);
    auto receiver = std::make_shared<QueueReceiver>();
    CHECK(waitLink(*runs, *receiver, LinkState::Ready));
    Collector events(*runs);
    socket.sendJson(R"({"type":"system_stats","stats":{"cpu_percent":5}})");
    socket.sendJson(R"({"type":"resource_change","event":"updated","resource_type":"workspacefile","resource":{"id":"ws1"}})");
    CHECK(events.until([](const Json& e) { return e.value("type", "") == "resource_change"; }));
    CHECK(events.events.size() == 2);
    for (const auto& e : events.events) CHECK(e["__job"] == "");
    CHECK(events.events[0]["stats"]["cpu_percent"] == 5);
    CHECK(runs->shutdown(Clock::now() + 1s) == ShutdownStatus::Complete);
}
#endif

void run(const std::string& name) {
    if (name == "msgpack") return caseMsgPack();
    if (name == "hub_drop_reenters") return caseHubDropReenters();
    if (name == "run_graph") return caseRunGraph();
#ifdef NODETOOL_RUNS_TEST_LOCAL
    if (name == "local_admits") return caseLocalAdmits();
    if (name == "local_shutdown_race") return caseLocalShutdownRace();
    if (name == "local_submit_throws") return caseLocalSubmitThrows();
    if (name == "local_cancel_not_blocked") return caseLocalCancelNotBlocked();
    if (name == "local_stop_before_submit") return caseLocalStopBeforeSubmit();
#ifdef NODETOOL_RUNS_GUEST_BUNDLE
    if (name == "local_runner") return caseLocalRunner();
#endif
#endif
#ifdef NODETOOL_RUNS_TEST_SERVER
    if (name == "server_wire") return caseServerWire();
    if (name == "server_open_project") return caseServerOpenProject();
    if (name == "server_give_up") return caseServerGiveUp();
    if (name == "server_untracked") return caseServerUntracked();
    if (name == "server_open_project_race") return caseServerOpenProjectRace();
    if (name == "server_concurrent_shutdown") return caseServerConcurrentShutdown();
    if (name == "server_deep_text") return caseServerDeepText();
    if (name == "server_jitter_reenters") return caseServerJitterReenters();
    if (name == "server_settled_cancel") return caseServerSettledCancel();
    if (name == "server_refused_frame") return caseServerRefusedFrame();
    if (name == "server_reused_job_id") return caseServerReusedJobId();
#endif
    const auto underscore = name.find('_');
    if (underscore == std::string::npos) throw std::runtime_error("unknown case " + name);
    const auto check = name.substr(underscore + 1);
    const std::map<std::string, void (*)(Harness&)> contract{
        {"start", contractStart}, {"order", contractOrder}, {"cancel", contractCancel},
        {"update", contractUpdate}, {"reconnect", contractReconnect}, {"shutdown", contractShutdown}};
    const auto it = contract.find(check);
    if (it == contract.end()) throw std::runtime_error("unknown case " + name);
    auto h = harness(name.substr(0, underscore));
    it->second(*h);
    (void)h->runs->shutdown(Clock::now() + 1s);
}

} // namespace

int main(int argc, char** argv) {
#ifdef _WIN32
    WSADATA wsa{};
    ::WSAStartup(MAKEWORD(2, 2), &wsa);
#endif
    if (argc != 2) {
        std::cerr << "usage: tst_runs <case>\n";
        return 2;
    }
    try {
        run(argv[1]);
    } catch (const std::exception& e) {
        std::cerr << argv[1] << ": FAIL " << e.what() << "\n";
        return 1;
    }
    std::cout << argv[1] << ": PASS\n";
    return 0;
}
