#include "nodetool/net/websocket.h"

#include "nodetool/core/detail/thread_role.h"

#include <curl/curl.h>

#ifdef _WIN32
#include <winsock2.h>
#else
#include <sys/socket.h>
#include <unistd.h>
#endif

#include <algorithm>
#include <array>
#include <bit>
#include <cctype>
#include <charconv>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <deque>
#include <mutex>
#include <optional>
#include <random>
#include <stdexcept>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

namespace nodetool::net {
namespace {

using Clock = std::chrono::steady_clock;

constexpr std::chrono::milliseconds kDefaultConnectTimeout{15000};
constexpr std::chrono::milliseconds kCloseHandshakeTimeout{2000};
constexpr std::size_t kMaxControlFramePayload = 125U;
constexpr std::size_t kMaxHandshakeHeaderBytes = 65536U;
constexpr std::size_t kRecvBufferSize = 65536U;

struct CurlMultiDeleter {
    void operator()(CURLM* m) const noexcept {
        if (m != nullptr) {
            curl_multi_cleanup(m);
        }
    }
};
struct CurlEasyDeleter {
    void operator()(CURL* e) const noexcept {
        if (e != nullptr) {
            curl_easy_cleanup(e);
        }
    }
};
struct CurlSlistDeleter {
    void operator()(curl_slist* l) const noexcept {
        if (l != nullptr) {
            curl_slist_free_all(l);
        }
    }
};
struct CurlUrlDeleter {
    void operator()(CURLU* u) const noexcept {
        if (u != nullptr) {
            curl_url_cleanup(u);
        }
    }
};
struct CurlStringDeleter {
    void operator()(char* p) const noexcept {
        if (p != nullptr) {
            curl_free(p);
        }
    }
};
using CurlMultiPtr = std::unique_ptr<CURLM, CurlMultiDeleter>;
using CurlEasyPtr = std::unique_ptr<CURL, CurlEasyDeleter>;
using CurlSlistPtr = std::unique_ptr<curl_slist, CurlSlistDeleter>;
using CurlUrlPtr = std::unique_ptr<CURLU, CurlUrlDeleter>;
using CurlStringPtr = std::unique_ptr<char, CurlStringDeleter>;

void ensureCurlGlobalInit() {
    static const CURLcode kInitResult = curl_global_init(CURL_GLOBAL_DEFAULT);
    if (kInitResult != CURLE_OK) {
        throw std::runtime_error("curl_global_init failed");
    }
}

bool curlHasWebSocketProtocol() noexcept {
    const curl_version_info_data* info = curl_version_info(CURLVERSION_NOW);
    if (info == nullptr || info->protocols == nullptr) {
        return false;
    }
    bool hasWs = false;
    bool hasWss = false;
    for (const char* const* p = info->protocols; *p != nullptr; ++p) {
        const std::string_view proto(*p);
        if (proto == "ws") {
            hasWs = true;
        } else if (proto == "wss") {
            hasWss = true;
        }
    }
    return hasWs && hasWss;
}

std::string toLowerAscii(std::string_view s) {
    std::string out(s);
    std::ranges::transform(out, out.begin(), [](unsigned char c) {
        return static_cast<char>(std::tolower(c));
    });
    return out;
}

std::string trimAscii(std::string_view s) {
    const auto first = s.find_first_not_of(" \t\r\n");
    if (first == std::string_view::npos) {
        return {};
    }
    const auto last = s.find_last_not_of(" \t\r\n");
    return std::string(s.substr(first, last - first + 1));
}

bool containsHeaderLineBreak(std::string_view s) noexcept {
    for (unsigned char c : s) {
        if (c == '\r' || c == '\n' || c == '\0') {
            return true;
        }
    }
    return false;
}

bool isWsOrWssUrl(std::string_view url) {
    const auto pos = url.find("://");
    if (pos == std::string_view::npos) {
        return false;
    }
    const std::string scheme = toLowerAscii(url.substr(0, pos));
    return scheme == "ws" || scheme == "wss";
}

bool isLoopbackUrl(std::string_view url) {
    const auto schemeEnd = url.find("://");
    if (schemeEnd == std::string_view::npos) {
        return false;
    }
    const auto hostStart = schemeEnd + 3;
    const auto authEnd = url.find_first_of("/?#", hostStart);
    const std::string_view authority =
        url.substr(hostStart, authEnd == std::string_view::npos ? std::string_view::npos : authEnd - hostStart);
    std::string_view host = authority;
    if (!authority.empty() && authority.front() == '[') {
        const auto close = authority.find(']');
        if (close != std::string_view::npos) {
            host = authority.substr(1, close - 1);
        }
    } else if (const auto colon = authority.rfind(':'); colon != std::string_view::npos) {
        host = authority.substr(0, colon);
    }
    return isLoopbackIpLiteral(host);
}

Error mapCurlError(CURLcode code, std::string_view detailMessage, std::string_view subject) {
    std::string message = detailMessage.empty() ? std::string(curl_easy_strerror(code)) : std::string(detailMessage);
    if (code == CURLE_OPERATION_TIMEDOUT) {
        return Error{Errc::Timeout, std::move(message), std::string(subject), true};
    }
    if (code == CURLE_COULDNT_CONNECT || code == CURLE_COULDNT_RESOLVE_HOST ||
        code == CURLE_COULDNT_RESOLVE_PROXY || code == CURLE_RECV_ERROR ||
        code == CURLE_SEND_ERROR || code == CURLE_GOT_NOTHING || code == CURLE_PARTIAL_FILE) {
        return Error{Errc::Offline, std::move(message), std::string(subject), true};
    }
    return Error{Errc::Internal, std::move(message), std::string(subject), false};
}

std::vector<std::byte> encodeClosePayload(std::uint16_t code, std::string_view reason) {
    const std::size_t reasonLen = std::min<std::size_t>(reason.size(), kMaxControlFramePayload - 2U);
    std::vector<std::byte> out(2U + reasonLen);
    const auto codeU = static_cast<unsigned int>(code);
    out[0] = static_cast<std::byte>((codeU >> 8U) & 0xFFU);
    out[1] = static_cast<std::byte>(codeU & 0xFFU);
    if (reasonLen > 0) {
        std::memcpy(out.data() + 2U, reason.data(), reasonLen);
    }
    return out;
}

std::pair<std::uint16_t, std::string> decodeClosePayload(std::span<const std::byte> payload) {
    if (payload.size() < 2U) {
        return {1005U, {}};
    }
    const auto hi = static_cast<unsigned int>(std::to_integer<std::uint8_t>(payload[0]));
    const auto lo = static_cast<unsigned int>(std::to_integer<std::uint8_t>(payload[1]));
    const auto code = static_cast<std::uint16_t>((hi << 8U) | lo);
    std::string reason;
    if (payload.size() > 2U) {
        reason.assign(reinterpret_cast<const char*>(payload.data() + 2U), payload.size() - 2U);
    }
    return {code, std::move(reason)};
}

// RFC 3174 SHA-1 for RFC 6455 Sec-WebSocket-Accept verification in CONNECT_ONLY=1 fallback mode.
std::array<std::uint8_t, 20> sha1Digest(std::string_view input) {
    std::array<std::uint32_t, 5> h = {
        0x67452301U, 0xEFCDAB89U, 0x98BADCFEU, 0x10325476U, 0xC3D2E1F0U,
    };

    std::vector<std::uint8_t> msg(input.size());
    if (!input.empty()) {
        std::memcpy(msg.data(), input.data(), input.size());
    }
    const std::uint64_t bitLen = static_cast<std::uint64_t>(msg.size()) * 8U;
    msg.push_back(0x80U);
    while ((msg.size() % 64U) != 56U) {
        msg.push_back(0x00U);
    }
    for (int i = 7; i >= 0; --i) {
        msg.push_back(static_cast<std::uint8_t>((bitLen >> static_cast<unsigned>(i * 8)) & 0xFFU));
    }

    for (std::size_t chunk = 0; chunk < msg.size(); chunk += 64U) {
        std::array<std::uint32_t, 80> w{};
        for (std::size_t i = 0; i < 16U; ++i) {
            const std::size_t off = chunk + i * 4U;
            w[i] = (static_cast<std::uint32_t>(msg[off]) << 24U) |
                   (static_cast<std::uint32_t>(msg[off + 1U]) << 16U) |
                   (static_cast<std::uint32_t>(msg[off + 2U]) << 8U) |
                   static_cast<std::uint32_t>(msg[off + 3U]);
        }
        for (std::size_t i = 16U; i < 80U; ++i) {
            w[i] = std::rotl(w[i - 3U] ^ w[i - 8U] ^ w[i - 14U] ^ w[i - 16U], 1);
        }

        std::uint32_t a = h[0];
        std::uint32_t b = h[1];
        std::uint32_t c = h[2];
        std::uint32_t d = h[3];
        std::uint32_t e = h[4];

        for (std::size_t i = 0; i < 80U; ++i) {
            std::uint32_t f = 0;
            std::uint32_t k = 0;
            if (i < 20U) {
                f = (b & c) | ((~b) & d);
                k = 0x5A827999U;
            } else if (i < 40U) {
                f = b ^ c ^ d;
                k = 0x6ED9EBA1U;
            } else if (i < 60U) {
                f = (b & c) | (b & d) | (c & d);
                k = 0x8F1BBCDCU;
            } else {
                f = b ^ c ^ d;
                k = 0xCA62C1D6U;
            }
            const std::uint32_t temp = std::rotl(a, 5) + f + e + k + w[i];
            e = d;
            d = c;
            c = std::rotl(b, 30);
            b = a;
            a = temp;
        }
        h[0] += a;
        h[1] += b;
        h[2] += c;
        h[3] += d;
        h[4] += e;
    }

    std::array<std::uint8_t, 20> out{};
    for (std::size_t i = 0; i < 5U; ++i) {
        out[i * 4U] = static_cast<std::uint8_t>((h[i] >> 24U) & 0xFFU);
        out[i * 4U + 1U] = static_cast<std::uint8_t>((h[i] >> 16U) & 0xFFU);
        out[i * 4U + 2U] = static_cast<std::uint8_t>((h[i] >> 8U) & 0xFFU);
        out[i * 4U + 3U] = static_cast<std::uint8_t>(h[i] & 0xFFU);
    }
    return out;
}

std::string base64Encode(std::span<const std::uint8_t> data) {
    static constexpr char kTable[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve(((data.size() + 2U) / 3U) * 4U);
    for (std::size_t i = 0; i < data.size(); i += 3U) {
        const std::uint32_t b0 = data[i];
        const bool has1 = (i + 1U < data.size());
        const bool has2 = (i + 2U < data.size());
        const std::uint32_t b1 = has1 ? data[i + 1U] : 0U;
        const std::uint32_t b2 = has2 ? data[i + 2U] : 0U;
        const std::uint32_t triple = (b0 << 16U) | (b1 << 8U) | b2;
        out.push_back(kTable[(triple >> 18U) & 0x3FU]);
        out.push_back(kTable[(triple >> 12U) & 0x3FU]);
        out.push_back(has1 ? kTable[(triple >> 6U) & 0x3FU] : '=');
        out.push_back(has2 ? kTable[triple & 0x3FU] : '=');
    }
    return out;
}

std::string randomWsKey() {
    std::random_device rd;
    std::array<std::uint8_t, 16> bytes{};
    for (std::size_t i = 0; i < bytes.size(); i += 4U) {
        const std::uint32_t v = rd();
        bytes[i] = static_cast<std::uint8_t>((v >> 24U) & 0xFFU);
        bytes[i + 1U] = static_cast<std::uint8_t>((v >> 16U) & 0xFFU);
        bytes[i + 2U] = static_cast<std::uint8_t>((v >> 8U) & 0xFFU);
        bytes[i + 3U] = static_cast<std::uint8_t>(v & 0xFFU);
    }
    return base64Encode(bytes);
}

std::string expectedWsAccept(std::string_view key) {
    const std::string combined = std::string(key) + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    const auto digest = sha1Digest(combined);
    return base64Encode(digest);
}

struct ParsedWsParts {
    bool secure = false;
    std::string connectUrl;     // http:// or https:// equivalent for CONNECT_ONLY=1
    std::string hostHeader;     // host[:port] for HTTP/1.1 Host header
    std::string requestTarget;  // /path[?query]
};

std::optional<ParsedWsParts> parseWsParts(std::string_view url) {
    CurlUrlPtr u(curl_url());
    if (!u) {
        return std::nullopt;
    }
    const std::string owned(url);
    if (curl_url_set(u.get(), CURLUPART_URL, owned.c_str(), CURLU_NON_SUPPORT_SCHEME) != CURLUE_OK) {
        return std::nullopt;
    }
    char* rawScheme = nullptr;
    char* rawHost = nullptr;
    if (curl_url_get(u.get(), CURLUPART_SCHEME, &rawScheme, 0) != CURLUE_OK ||
        curl_url_get(u.get(), CURLUPART_HOST, &rawHost, 0) != CURLUE_OK) {
        CurlStringPtr s(rawScheme);
        CurlStringPtr h(rawHost);
        return std::nullopt;
    }
    const CurlStringPtr schemePtr(rawScheme);
    const CurlStringPtr hostPtr(rawHost);
    const std::string scheme = toLowerAscii(schemePtr.get());
    if (scheme != "ws" && scheme != "wss") {
        return std::nullopt;
    }

    ParsedWsParts out;
    out.secure = (scheme == "wss");
    std::string host = hostPtr.get();
    if (host.find(':') != std::string::npos && !host.starts_with('[')) {
        host = "[" + host + "]";
    }

    std::string port;
    char* rawPort = nullptr;
    if (curl_url_get(u.get(), CURLUPART_PORT, &rawPort, 0) == CURLUE_OK && rawPort != nullptr) {
        const CurlStringPtr portPtr(rawPort);
        port = portPtr.get();
        if ((out.secure && port == "443") || (!out.secure && port == "80")) {
            port.clear();
        }
    }

    out.hostHeader = port.empty() ? host : (host + ":" + port);
    out.connectUrl = (out.secure ? "https://" : "http://") + out.hostHeader + "/";

    std::string path = "/";
    char* rawPath = nullptr;
    if (curl_url_get(u.get(), CURLUPART_PATH, &rawPath, 0) == CURLUE_OK && rawPath != nullptr) {
        const CurlStringPtr pathPtr(rawPath);
        if (pathPtr.get()[0] != '\0') {
            path = pathPtr.get();
        }
    }
    out.requestTarget = std::move(path);

    char* rawQuery = nullptr;
    if (curl_url_get(u.get(), CURLUPART_QUERY, &rawQuery, 0) == CURLUE_OK && rawQuery != nullptr) {
        const CurlStringPtr queryPtr(rawQuery);
        if (queryPtr.get()[0] != '\0') {
            out.requestTarget += "?";
            out.requestTarget += queryPtr.get();
        }
    }
    return out;
}

std::uint8_t wsFlagsToOpcode(unsigned int flags) noexcept {
    if ((flags & CURLWS_CLOSE) != 0) return 0x8U;
    if ((flags & CURLWS_PING) != 0) return 0x9U;
    if ((flags & CURLWS_PONG) != 0) return 0xAU;
    if ((flags & CURLWS_BINARY) != 0) return 0x2U;
    return 0x1U;
}

// Encodes one RFC 6455 masked client-to-server frame.
std::vector<std::byte> encodeMaskedClientFrame(unsigned int flags,
                                               std::span<const std::byte> payload,
                                               std::mt19937& prng) {
    const std::uint8_t opcode = wsFlagsToOpcode(flags);
    const std::size_t len = payload.size();
    std::vector<std::byte> out;
    out.reserve(14U + len);
    out.push_back(static_cast<std::byte>(0x80U | (opcode & 0x0FU)));
    if (len < 126U) {
        out.push_back(static_cast<std::byte>(0x80U | static_cast<std::uint8_t>(len)));
    } else if (len <= 0xFFFFU) {
        out.push_back(static_cast<std::byte>(0x80U | 126U));
        out.push_back(static_cast<std::byte>((len >> 8U) & 0xFFU));
        out.push_back(static_cast<std::byte>(len & 0xFFU));
    } else {
        out.push_back(static_cast<std::byte>(0x80U | 127U));
        const std::uint64_t l64 = static_cast<std::uint64_t>(len);
        for (int shift = 56; shift >= 0; shift -= 8) {
            out.push_back(static_cast<std::byte>((l64 >> static_cast<unsigned>(shift)) & 0xFFU));
        }
    }

    const std::uint32_t maskWord = prng();
    const std::array<std::byte, 4> mask = {
        static_cast<std::byte>((maskWord >> 24U) & 0xFFU),
        static_cast<std::byte>((maskWord >> 16U) & 0xFFU),
        static_cast<std::byte>((maskWord >> 8U) & 0xFFU),
        static_cast<std::byte>(maskWord & 0xFFU),
    };
    out.insert(out.end(), mask.begin(), mask.end());
    const std::size_t base = out.size();
    out.resize(base + len);
    for (std::size_t i = 0; i < len; ++i) {
        out[base + i] = payload[i] ^ mask[i & 3U];
    }
    return out;
}

struct OutboundFrame {
    unsigned int flags = 0;
    std::vector<std::byte> data;
    std::size_t offset = 0;
    std::size_t countedBytes = 0;
    bool isLocalClose = false;
    bool wireEncoded = false;  // True in CONNECT_ONLY=1 fallback mode once RFC 6455 masked.
};

// Worker-thread-only handshake header & socket-egress observer.
struct HandshakeContext {
    const EgressPolicy* egress = nullptr;
    EgressRoute route;
    bool addressRefused = false;
    int status = 0;
    std::string statusText;
    std::vector<Header> respHeaders;
};

size_t onWsHeader(char* ptr, size_t size, size_t nmemb, void* user) {
    const size_t total = size * nmemb;
    auto* ctx = static_cast<HandshakeContext*>(user);
    const std::string_view line(ptr, total);
    if (line.starts_with("HTTP/")) {
        ctx->respHeaders.clear();
        ctx->statusText.clear();
        ctx->status = 0;
        const std::string trimmed = trimAscii(line);
        const auto sp1 = trimmed.find(' ');
        if (sp1 != std::string::npos) {
            const auto sp2 = trimmed.find(' ', sp1 + 1);
            const std::string codeStr =
                trimmed.substr(sp1 + 1, sp2 == std::string::npos ? std::string::npos : sp2 - sp1 - 1);
            int parsedStatus = 0;
            const auto res = std::from_chars(codeStr.data(), codeStr.data() + codeStr.size(), parsedStatus);
            if (res.ec == std::errc{}) {
                ctx->status = parsedStatus;
            }
            if (sp2 != std::string::npos) {
                ctx->statusText = trimAscii(trimmed.substr(sp2 + 1));
            }
        }
        return total;
    }
    if (line == "\r\n" || line == "\n") {
        return total;
    }
    if (const auto colon = line.find(':'); colon != std::string_view::npos) {
        std::string name = trimAscii(line.substr(0, colon));
        std::string value = trimAscii(line.substr(colon + 1));
        if (!name.empty()) {
            ctx->respHeaders.push_back({std::move(name), std::move(value)});
        }
    }
    return total;
}

curl_socket_t onWsOpenSocket(void* user, curlsocktype, curl_sockaddr* address) {
    auto* ctx = static_cast<HandshakeContext*>(user);
    if (ctx->egress != nullptr && !ctx->egress->isAddressAllowed(ctx->route, &address->addr)) {
        ctx->addressRefused = true;
        return CURL_SOCKET_BAD;
    }
    return ::socket(address->family, address->socktype, address->protocol);
}

bool headerContainsToken(std::string_view value, std::string_view needleLower) {
    while (!value.empty()) {
        const auto comma = value.find(',');
        const std::string token = toLowerAscii(trimAscii(value.substr(0, comma)));
        if (token == needleLower) {
            return true;
        }
        if (comma == std::string_view::npos) {
            break;
        }
        value.remove_prefix(comma + 1);
    }
    return false;
}

}  // namespace

namespace detail {

// Thread-safe shared state for WebSocket.
// - mutex guards sendQueue, queuedSendBytes, closeRequested, closeCode, closeReason,
//   stopping, stopTokenCancelled, shutdownRequested, closed, exited,
//   externalShutdownActive, workerId, and serializes curl_multi_wakeup calls.
// - shutdownMutex serializes external shutdown() calls.
// - handlers is moved to the worker thread's stack upon entry and never touched externally.
struct WsState {
    WsRequest request;
    WsHandlers handlers;  // Moved out by worker thread on entry.
    CurlMultiPtr multi;

    std::mutex mutex;
    std::condition_variable ended;
    std::timed_mutex shutdownMutex;
    std::deque<OutboundFrame> sendQueue;  // guarded by mutex
    std::size_t queuedSendBytes = 0;      // guarded by mutex
    bool closeRequested = false;          // guarded by mutex
    std::uint16_t closeCode = 1000;       // guarded by mutex
    std::string closeReason;              // guarded by mutex
    bool stopping = false;                // guarded by mutex
    bool stopTokenCancelled = false;      // guarded by mutex
    bool shutdownRequested = false;       // guarded by mutex
    bool closed = false;                  // guarded by mutex
    bool exited = false;                  // guarded by mutex
    bool externalShutdownActive = false;  // guarded by mutex
    std::thread::id workerId;             // guarded by mutex

    // Declared last among worker-referenced resources; joined in shutdown() / ~WebSocket(),
    // or detached if the last WebSocket handle is dropped from the worker thread itself.
    std::jthread worker;

    WsState(WsRequest req, WsHandlers cb) : request(std::move(req)), handlers(std::move(cb)) {
        ensureCurlGlobalInit();
        multi.reset(curl_multi_init());
        if (!multi) {
            throw std::runtime_error("curl_multi_init failed");
        }
    }

    ~WsState() {
        if (worker.joinable() && worker.get_id() == std::this_thread::get_id()) {
            worker.detach();
        }
    }
    WsState(const WsState&) = delete;
    WsState& operator=(const WsState&) = delete;

    // Caller must hold `mutex`.
    void wakeupLocked() noexcept {
        if (multi) {
            (void)curl_multi_wakeup(multi.get());
        }
    }

    void cancelFromStopToken() noexcept {
        try {
            std::lock_guard lock(mutex);
            stopTokenCancelled = true;
            stopping = true;
            wakeupLocked();
        } catch (...) {
            std::fputs("nodetool_net: websocket stop cancel failed\n", stderr);
        }
    }
};

}  // namespace detail

namespace {

struct WsStopNotifier {
    std::weak_ptr<detail::WsState> state;
    void operator()() const noexcept {
        if (auto locked = state.lock()) {
            locked->cancelFromStopToken();
        }
    }
};

void runWsLoop(std::shared_ptr<detail::WsState> state, std::stop_token extStop) {
    setThreadRole(ThreadRole::HostLane);

    // Move callbacks to worker stack so they are guaranteed to be destroyed on the worker
    // thread before `exited = true`, breaking any self-reference cycles.
    WsHandlers handlers = std::move(state->handlers);

    std::optional<std::stop_callback<WsStopNotifier>> extStopCb;
    if (extStop.stop_possible()) {
        extStopCb.emplace(extStop, WsStopNotifier{state});
    }

    bool terminalDelivered = false;
    auto isShutdownRequested = [&]() -> bool {
        std::lock_guard lock(state->mutex);
        return state->shutdownRequested;
    };
    auto deliverError = [&](Error err) {
        if (terminalDelivered || isShutdownRequested()) {
            return;
        }
        terminalDelivered = true;
        {
            std::lock_guard lock(state->mutex);
            state->closed = true;
        }
        if (handlers.onError) {
            handlers.onError(std::move(err));
        }
    };
    auto deliverClose = [&](std::uint16_t code, std::string reason) {
        if (terminalDelivered || isShutdownRequested()) {
            return;
        }
        terminalDelivered = true;
        {
            std::lock_guard lock(state->mutex);
            state->closed = true;
        }
        if (handlers.onClose) {
            handlers.onClose(code, std::move(reason));
        }
    };

    CurlEasyPtr easy;
    CurlSlistPtr wireHeaders;
    bool attachedToMulti = false;

    auto finishWorker = [&]() {
        {
            std::lock_guard lock(state->mutex);
            state->closed = true;
        }
        if (attachedToMulti && easy && state->multi) {
            (void)curl_multi_remove_handle(state->multi.get(), easy.get());
            attachedToMulti = false;
        }
        easy.reset();
        wireHeaders.reset();

        CurlMultiPtr multiToClose;
        {
            std::lock_guard lock(state->mutex);
            multiToClose = std::move(state->multi);
        }
        multiToClose.reset();

        extStopCb.reset();
        handlers = {};

        {
            std::lock_guard lock(state->mutex);
            state->exited = true;
        }
        state->ended.notify_all();
    };

    // Check immediate cancellation before touching network or policy.
    {
        bool immediateStop = false;
        bool immediateCancel = false;
        {
            std::lock_guard lock(state->mutex);
            if (!state->shutdownRequested && (state->stopTokenCancelled || extStop.stop_requested())) {
                state->stopping = true;
                state->stopTokenCancelled = true;
                immediateStop = true;
                immediateCancel = true;
            } else if (state->shutdownRequested || state->stopping) {
                immediateStop = true;
            }
        }
        if (immediateStop) {
            if (immediateCancel) {
                deliverError(nodetool::detail::cancelled());
            }
            finishWorker();
            return;
        }
    }

    // 1. Validate URL and enforce EgressPolicy (including per-origin auth injection).
    const WsRequest& req = state->request;
    std::string targetUrl = req.url;
    std::vector<Header> outgoingHeaders;
    bool allowCleartext = true;
    HandshakeContext handshakeCtx;

    if (req.egress) {
        const EgressRoute route = req.egress->classify(req.url, req.publicOnly);
        if (route.kind == EgressRoute::Kind::Refused) {
            deliverError(Error{Errc::NotGranted,
                               route.refusalReason.empty() ? "Refusing WebSocket URL: " + req.url
                                                           : route.refusalReason,
                               req.url,
                               false});
            finishWorker();
            return;
        }
        if (!isWsOrWssUrl(route.url)) {
            deliverError(Error{Errc::NotGranted, "Refusing non-WebSocket URL: " + route.url, route.url, false});
            finishWorker();
            return;
        }
        targetUrl = route.url;
        allowCleartext = route.allowHttp;
        outgoingHeaders = req.egress->buildHopHeaders(route, req.headers, false, route.ruleIndex, route.origin);
        handshakeCtx.egress = req.egress.get();
        handshakeCtx.route = route;
    } else {
        const std::string origin = originOf(req.url);
        if (origin.empty() || !isWsOrWssUrl(req.url)) {
            deliverError(Error{Errc::Invalid, "invalid WebSocket URL: " + req.url, req.url, false});
            finishWorker();
            return;
        }
        outgoingHeaders.reserve(req.headers.size());
        for (const auto& h : req.headers) {
            if (!h.name.empty() && !containsHeaderLineBreak(h.name) && !containsHeaderLineBreak(h.value)) {
                outgoingHeaders.push_back(h);
            }
        }
    }

    // Add Sec-WebSocket-Protocol when configured and not explicitly provided.
    bool hasSubprotocolHeader = false;
    for (const auto& h : outgoingHeaders) {
        if (toLowerAscii(h.name) == "sec-websocket-protocol") {
            hasSubprotocolHeader = true;
            break;
        }
    }
    if (!hasSubprotocolHeader && !req.protocols.empty()) {
        std::string joined;
        for (const auto& proto : req.protocols) {
            if (proto.empty() || containsHeaderLineBreak(proto)) {
                continue;
            }
            if (!joined.empty()) {
                joined += ", ";
            }
            joined += proto;
        }
        if (!joined.empty()) {
            outgoingHeaders.push_back({"Sec-WebSocket-Protocol", std::move(joined)});
        }
    }

    const bool useNativeCurlWs = curlHasWebSocketProtocol();
    std::optional<ParsedWsParts> fallbackParts;
    if (!useNativeCurlWs) {
        fallbackParts = parseWsParts(targetUrl);
        if (!fallbackParts) {
            deliverError(Error{Errc::Invalid, "invalid WebSocket URL: " + targetUrl, targetUrl, false});
            finishWorker();
            return;
        }
    }

    easy.reset(curl_easy_init());
    if (!easy) {
        deliverError(Error{Errc::Internal, "curl_easy_init failed", targetUrl, false});
        finishWorker();
        return;
    }

    char errorBuf[CURL_ERROR_SIZE] = {};
    CURL* e = easy.get();
    curl_easy_setopt(e, CURLOPT_NOSIGNAL, 1L);
    curl_easy_setopt(e, CURLOPT_ERRORBUFFER, errorBuf);
    curl_easy_setopt(e, CURLOPT_OPENSOCKETFUNCTION, onWsOpenSocket);
    curl_easy_setopt(e, CURLOPT_OPENSOCKETDATA, &handshakeCtx);
    curl_easy_setopt(e, CURLOPT_FOLLOWLOCATION, 0L);
    curl_easy_setopt(e, CURLOPT_SUPPRESS_CONNECT_HEADERS, 1L);
    if (!req.useSystemProxy || isLoopbackUrl(targetUrl)) {
        curl_easy_setopt(e, CURLOPT_PROXY, "");
    }
    const auto connectTimeout = req.connectTimeout.value_or(kDefaultConnectTimeout);
    const Clock::time_point handshakeDeadline =
        connectTimeout.count() > 0 ? Clock::now() + connectTimeout : Clock::time_point::max();
    if (connectTimeout.count() > 0) {
        curl_easy_setopt(e, CURLOPT_CONNECTTIMEOUT_MS, static_cast<long>(connectTimeout.count()));
    }

    if (useNativeCurlWs) {
        curl_slist* rawList = nullptr;
        for (const auto& h : outgoingHeaders) {
            const std::string line = h.value.empty() ? h.name + ";" : h.name + ": " + h.value;
            rawList = curl_slist_append(rawList, line.c_str());
        }
        wireHeaders.reset(rawList);
        curl_easy_setopt(e, CURLOPT_URL, targetUrl.c_str());
        curl_easy_setopt(e, CURLOPT_CONNECT_ONLY, 2L);  // Native libcurl WebSocket mode
        if (wireHeaders) {
            curl_easy_setopt(e, CURLOPT_HTTPHEADER, wireHeaders.get());
        }
        curl_easy_setopt(e, CURLOPT_HEADERFUNCTION, onWsHeader);
        curl_easy_setopt(e, CURLOPT_HEADERDATA, &handshakeCtx);
        curl_easy_setopt(e, CURLOPT_PROTOCOLS_STR, allowCleartext ? "ws,wss" : "wss");
    } else {
        curl_easy_setopt(e, CURLOPT_URL, fallbackParts->connectUrl.c_str());
        curl_easy_setopt(e, CURLOPT_CONNECT_ONLY, 1L);  // Raw TCP / TLS transport for RFC 6455
        curl_easy_setopt(e, CURLOPT_HTTP_VERSION, static_cast<long>(CURL_HTTP_VERSION_1_1));
        curl_easy_setopt(e, CURLOPT_PROTOCOLS_STR, allowCleartext ? "http,https" : "https");
    }

    // 2. Non-blocking TCP/TLS (+ native WS upgrade if supported) via curl_multi.
    if (curl_multi_add_handle(state->multi.get(), e) != CURLM_OK) {
        deliverError(Error{Errc::Internal, "curl_multi_add_handle failed", targetUrl, false});
        finishWorker();
        return;
    }
    attachedToMulti = true;

    bool connectDone = false;
    CURLcode connectRes = CURLE_OK;
    for (;;) {
        bool stopNow = false;
        bool stopCancelled = false;
        bool shutDown = false;
        bool closeReq = false;
        std::uint16_t reqCloseCode = 1000;
        std::string reqCloseReason;
        {
            std::lock_guard lock(state->mutex);
            stopNow = state->stopping;
            stopCancelled = state->stopTokenCancelled;
            shutDown = state->shutdownRequested;
            closeReq = state->closeRequested;
            reqCloseCode = state->closeCode;
            reqCloseReason = state->closeReason;
        }
        if (stopNow) {
            if (stopCancelled && !shutDown) {
                deliverError(nodetool::detail::cancelled());
            }
            finishWorker();
            return;
        }
        if (closeReq) {
            deliverClose(reqCloseCode, std::move(reqCloseReason));
            finishWorker();
            return;
        }

        int running = 0;
        const CURLMcode mrc = curl_multi_perform(state->multi.get(), &running);
        if (mrc != CURLM_OK) {
            deliverError(Error{Errc::Offline, "curl_multi_perform failed", targetUrl, true});
            finishWorker();
            return;
        }

        int msgsLeft = 0;
        while (CURLMsg* msg = curl_multi_info_read(state->multi.get(), &msgsLeft)) {
            if (msg->msg == CURLMSG_DONE && msg->easy_handle == e) {
                connectDone = true;
                connectRes = msg->data.result;
            }
        }
        if (connectDone || running == 0) {
            break;
        }

        (void)curl_multi_poll(state->multi.get(), nullptr, 0, 50, nullptr);
    }

    if (!connectDone) {
        deliverError(Error{Errc::Offline, "WebSocket connect ended unexpectedly", targetUrl, true});
        finishWorker();
        return;
    }
    if (connectRes != CURLE_OK) {
        if (handshakeCtx.addressRefused) {
            deliverError(Error{Errc::NotGranted,
                               "Refusing to connect to disallowed address for URL: " + targetUrl,
                               targetUrl,
                               false});
        } else {
            deliverError(mapCurlError(connectRes, errorBuf, targetUrl));
        }
        finishWorker();
        return;
    }

    curl_socket_t sock = CURL_SOCKET_BAD;
    if (curl_easy_getinfo(e, CURLINFO_ACTIVESOCKET, &sock) != CURLE_OK || sock == CURL_SOCKET_BAD) {
        deliverError(Error{Errc::Offline, "WebSocket active socket unavailable", targetUrl, true});
        finishWorker();
        return;
    }

    // For CONNECT_ONLY=1 fallback mode, perform the non-blocking RFC 6455 HTTP/1.1 Upgrade
    // handshake over curl_easy_send / curl_easy_recv, keeping any trailing bytes for frame parsing.
    std::vector<std::byte> rawRecvBuf;
    ResponseHead openHead;
    openHead.finalUrl = targetUrl;
    openHead.framed = true;

    if (useNativeCurlWs) {
        if (handshakeCtx.status == 0) {
            long code = 0;
            if (curl_easy_getinfo(e, CURLINFO_RESPONSE_CODE, &code) == CURLE_OK) {
                handshakeCtx.status = static_cast<int>(code);
            }
        }
        openHead.status = handshakeCtx.status;
        openHead.statusText = std::move(handshakeCtx.statusText);
        openHead.headers = std::move(handshakeCtx.respHeaders);
    } else {
        const std::string wsKey = randomWsKey();
        const std::string wantAccept = expectedWsAccept(wsKey);

        std::string upgradeReq = "GET " + fallbackParts->requestTarget + " HTTP/1.1\r\n" +
                                 "Host: " + fallbackParts->hostHeader + "\r\n" +
                                 "Upgrade: websocket\r\n" +
                                 "Connection: Upgrade\r\n" +
                                 "Sec-WebSocket-Key: " + wsKey + "\r\n" +
                                 "Sec-WebSocket-Version: 13\r\n";
        for (const auto& h : outgoingHeaders) {
            const std::string lower = toLowerAscii(h.name);
            if (lower == "host" || lower == "upgrade" || lower == "connection" ||
                lower == "sec-websocket-key" || lower == "sec-websocket-version") {
                continue;
            }
            upgradeReq += h.name + ": " + h.value + "\r\n";
        }
        upgradeReq += "\r\n";

        std::size_t reqSent = 0;
        std::size_t headerEnd = std::string::npos;
        std::array<char, 4096> tmpBuf{};

        while (headerEnd == std::string::npos) {
            bool stopNow = false;
            bool stopCancelled = false;
            bool shutDown = false;
            bool closeReq = false;
            std::uint16_t reqCloseCode = 1000;
            std::string reqCloseReason;
            {
                std::lock_guard lock(state->mutex);
                stopNow = state->stopping;
                stopCancelled = state->stopTokenCancelled;
                shutDown = state->shutdownRequested;
                closeReq = state->closeRequested;
                reqCloseCode = state->closeCode;
                reqCloseReason = state->closeReason;
            }
            if (stopNow) {
                if (stopCancelled && !shutDown) {
                    deliverError(nodetool::detail::cancelled());
                }
                finishWorker();
                return;
            }
            if (closeReq) {
                deliverClose(reqCloseCode, std::move(reqCloseReason));
                finishWorker();
                return;
            }
            if (handshakeDeadline != Clock::time_point::max() && Clock::now() >= handshakeDeadline) {
                deliverError(Error{Errc::Timeout, "WebSocket handshake timed out", targetUrl, true});
                finishWorker();
                return;
            }

            bool wantWrite = false;
            while (reqSent < upgradeReq.size()) {
                size_t n = 0;
                const CURLcode rc =
                    curl_easy_send(e, upgradeReq.data() + reqSent, upgradeReq.size() - reqSent, &n);
                if (rc == CURLE_AGAIN) {
                    wantWrite = true;
                    break;
                }
                if (rc != CURLE_OK) {
                    deliverError(mapCurlError(rc, errorBuf, targetUrl));
                    finishWorker();
                    return;
                }
                reqSent += n;
                if (n == 0) {
                    wantWrite = true;
                    break;
                }
            }

            if (reqSent >= upgradeReq.size()) {
                for (;;) {
                    size_t nread = 0;
                    const CURLcode rc = curl_easy_recv(e, tmpBuf.data(), tmpBuf.size(), &nread);
                    if (rc == CURLE_AGAIN) {
                        break;
                    }
                    if (rc != CURLE_OK || nread == 0) {
                        deliverError(rc != CURLE_OK
                                         ? mapCurlError(rc, errorBuf, targetUrl)
                                         : Error{Errc::Offline, "WebSocket peer closed during handshake", targetUrl, true});
                        finishWorker();
                        return;
                    }
                    const std::size_t old = rawRecvBuf.size();
                    if (old + nread > kMaxHandshakeHeaderBytes && headerEnd == std::string::npos) {
                        deliverError(Error{Errc::Corrupt, "WebSocket handshake headers too large", targetUrl, false});
                        finishWorker();
                        return;
                    }
                    rawRecvBuf.resize(old + nread);
                    std::memcpy(rawRecvBuf.data() + old, tmpBuf.data(), nread);
                    const std::string_view view(reinterpret_cast<const char*>(rawRecvBuf.data()), rawRecvBuf.size());
                    headerEnd = view.find("\r\n\r\n");
                    if (headerEnd != std::string::npos) {
                        break;
                    }
                }
            }

            if (headerEnd != std::string::npos) {
                break;
            }

            int pollMs = 50;
            if (handshakeDeadline != Clock::time_point::max()) {
                const auto left =
                    std::chrono::duration_cast<std::chrono::milliseconds>(handshakeDeadline - Clock::now()).count();
                pollMs = std::min(pollMs, static_cast<int>(std::max<long long>(1, left)));
            }
            curl_waitfd wfd{
                sock,
                static_cast<short>(CURL_WAIT_POLLIN | (wantWrite ? CURL_WAIT_POLLOUT : 0)),
                0,
            };
            (void)curl_multi_poll(state->multi.get(), &wfd, 1U, pollMs, nullptr);
        }

        const std::string headerBlock(reinterpret_cast<const char*>(rawRecvBuf.data()), headerEnd);
        rawRecvBuf.erase(rawRecvBuf.begin(), rawRecvBuf.begin() + static_cast<std::ptrdiff_t>(headerEnd + 4U));

        auto lineEnd = headerBlock.find("\r\n");
        const std::string statusLine = trimAscii(headerBlock.substr(0, lineEnd));
        if (!statusLine.starts_with("HTTP/")) {
            deliverError(Error{Errc::Corrupt, "invalid WebSocket handshake response", targetUrl, false});
            finishWorker();
            return;
        }
        if (const auto sp1 = statusLine.find(' '); sp1 != std::string::npos) {
            const auto sp2 = statusLine.find(' ', sp1 + 1);
            const std::string codeStr =
                statusLine.substr(sp1 + 1, sp2 == std::string::npos ? std::string::npos : sp2 - sp1 - 1);
            int parsed = 0;
            if (std::from_chars(codeStr.data(), codeStr.data() + codeStr.size(), parsed).ec == std::errc{}) {
                openHead.status = parsed;
            }
            if (sp2 != std::string::npos) {
                openHead.statusText = trimAscii(statusLine.substr(sp2 + 1));
            }
        }
        while (lineEnd != std::string::npos) {
            const auto next = headerBlock.find("\r\n", lineEnd + 2);
            const std::string line = headerBlock.substr(
                lineEnd + 2, next == std::string::npos ? std::string::npos : next - lineEnd - 2);
            lineEnd = next;
            if (const auto colon = line.find(':'); colon != std::string::npos) {
                std::string name = trimAscii(line.substr(0, colon));
                std::string value = trimAscii(line.substr(colon + 1));
                if (!name.empty()) {
                    openHead.headers.push_back({std::move(name), std::move(value)});
                }
            }
        }

        const auto upgradeHdr = openHead.header("upgrade");
        const auto connHdr = openHead.header("connection");
        const auto acceptHdr = openHead.header("sec-websocket-accept");
        if (openHead.status != 101 || !upgradeHdr || toLowerAscii(*upgradeHdr) != "websocket" || !connHdr ||
            !headerContainsToken(*connHdr, "upgrade") || !acceptHdr || trimAscii(*acceptHdr) != wantAccept) {
            deliverError(Error{Errc::Offline,
                               "WebSocket handshake rejected (HTTP " + std::to_string(openHead.status) + ")",
                               targetUrl,
                               true});
            finishWorker();
            return;
        }
    }

    if (!isShutdownRequested() && handlers.onOpen) {
        handlers.onOpen(openHead);
    }

    // 3. Active full-duplex WebSocket loop.
    std::mt19937 maskPrng([] {
        std::random_device rd;
        return rd();
    }());
    std::deque<OutboundFrame> outbound;
    std::vector<std::byte> assemblingBuf;
    bool assemblingData = false;
    WsFrameKind assemblingKind = WsFrameKind::Text;
    std::vector<std::byte> pingBuf;
    std::vector<std::byte> closeBuf;
    std::array<std::byte, kRecvBufferSize> recvBuf{};

    bool localCloseQueued = false;
    bool localCloseSent = false;
    Clock::time_point localCloseSentAt{};
    std::uint16_t localCloseCode = 1000;
    std::string localCloseReason;

    const bool pingEnabled = req.pingInterval.has_value() && req.pingInterval->count() > 0;
    Clock::time_point nextPingAt = pingEnabled ? Clock::now() + *req.pingInterval : Clock::time_point::max();

    auto sendBestEffortClose = [&](std::uint16_t code, std::string_view reason) {
        const auto payload = encodeClosePayload(code, reason);
        size_t sent = 0;
        if (useNativeCurlWs) {
            (void)curl_ws_send(e, payload.data(), payload.size(), &sent, 0, CURLWS_CLOSE);
        } else {
            const auto wire = encodeMaskedClientFrame(CURLWS_CLOSE, payload, maskPrng);
            (void)curl_easy_send(e, wire.data(), wire.size(), &sent);
        }
    };

    for (;;) {
        bool stopNow = false;
        bool stopCancelled = false;
        bool shutDown = false;
        bool closeReq = false;
        {
            std::lock_guard lock(state->mutex);
            stopNow = state->stopping;
            stopCancelled = state->stopTokenCancelled;
            shutDown = state->shutdownRequested;
            closeReq = state->closeRequested;
            if (closeReq && !localCloseQueued) {
                localCloseCode = state->closeCode;
                localCloseReason = state->closeReason;
            }
            while (!state->sendQueue.empty()) {
                outbound.push_back(std::move(state->sendQueue.front()));
                state->sendQueue.pop_front();
            }
        }

        if (stopNow) {
            if (stopCancelled && !shutDown) {
                deliverError(nodetool::detail::cancelled());
            }
            break;
        }

        if (closeReq && !localCloseQueued) {
            localCloseQueued = true;
            outbound.push_back(OutboundFrame{
                .flags = CURLWS_CLOSE,
                .data = encodeClosePayload(localCloseCode, localCloseReason),
                .offset = 0,
                .countedBytes = 0,
                .isLocalClose = true,
            });
        }

        if (pingEnabled && !localCloseQueued && Clock::now() >= nextPingAt) {
            outbound.push_back(OutboundFrame{.flags = CURLWS_PING});
            nextPingAt = Clock::now() + *req.pingInterval;
        }

        // 3a. Flush outbound frames.
        bool wantWrite = false;
        bool fatalSend = false;
        while (!outbound.empty()) {
            auto& front = outbound.front();
            size_t sent = 0;
            CURLcode rc = CURLE_OK;

            if (useNativeCurlWs) {
                constexpr unsigned int kControlMask = static_cast<unsigned int>(CURLWS_PING) |
                                                      static_cast<unsigned int>(CURLWS_PONG) |
                                                      static_cast<unsigned int>(CURLWS_CLOSE);
                const bool isControl = (front.flags & kControlMask) != 0U;
                const std::size_t remaining = front.data.size() - front.offset;
                const void* ptr = remaining > 0 ? static_cast<const void*>(front.data.data() + front.offset) : "";
                if (isControl || front.data.empty()) {
                    rc = curl_ws_send(e, ptr, remaining, &sent, 0, front.flags);
                } else {
                    const curl_off_t fragSize = (front.offset == 0) ? static_cast<curl_off_t>(front.data.size()) : 0;
                    rc = curl_ws_send(e, ptr, remaining, &sent, fragSize,
                                      front.flags | static_cast<unsigned int>(CURLWS_OFFSET));
                }
            } else {
                if (!front.wireEncoded) {
                    front.data = encodeMaskedClientFrame(front.flags, front.data, maskPrng);
                    front.offset = 0;
                    front.wireEncoded = true;
                }
                const std::size_t remaining = front.data.size() - front.offset;
                rc = curl_easy_send(e, front.data.data() + front.offset, remaining, &sent);
            }

            if (rc == CURLE_AGAIN) {
                wantWrite = true;
                break;
            }
            if (rc != CURLE_OK) {
                if (localCloseSent || localCloseQueued) {
                    deliverClose(localCloseCode, localCloseReason);
                } else {
                    deliverError(mapCurlError(rc, errorBuf, targetUrl));
                }
                fatalSend = true;
                break;
            }

            front.offset += sent;
            if (front.offset >= front.data.size()) {
                const std::size_t counted = front.countedBytes;
                const bool wasClose = front.isLocalClose;
                outbound.pop_front();
                if (counted > 0) {
                    std::lock_guard lock(state->mutex);
                    state->queuedSendBytes =
                        state->queuedSendBytes >= counted ? state->queuedSendBytes - counted : 0;
                }
                if (wasClose) {
                    localCloseSent = true;
                    localCloseSentAt = Clock::now();
                }
            } else if (sent == 0) {
                wantWrite = true;
                break;
            }
        }
        if (fatalSend) {
            break;
        }

        // 3b. Drain all available inbound frames.
        bool exitLoop = false;
        bool needImmediateFlush = false;

        if (useNativeCurlWs) {
            for (;;) {
                size_t nread = 0;
                const curl_ws_frame* meta = nullptr;
                const CURLcode rc = curl_ws_recv(e, recvBuf.data(), recvBuf.size(), &nread, &meta);

                if (rc == CURLE_AGAIN) {
                    break;
                }
                if (rc != CURLE_OK) {
                    if (localCloseSent) {
                        deliverClose(localCloseCode, localCloseReason);
                    } else {
                        deliverError(mapCurlError(rc, errorBuf, targetUrl));
                    }
                    exitLoop = true;
                    break;
                }
                if (meta == nullptr || (nread == 0 && meta->flags == 0 && !assemblingData)) {
                    if (localCloseSent) {
                        deliverClose(localCloseCode, localCloseReason);
                    } else {
                        deliverError(Error{Errc::Offline, "WebSocket connection closed unexpectedly", targetUrl, true});
                    }
                    exitLoop = true;
                    break;
                }

                const auto flags = static_cast<unsigned int>(meta->flags);
                if ((flags & static_cast<unsigned int>(CURLWS_CLOSE)) != 0U) {
                    if (nread > 0 && closeBuf.size() < kMaxControlFramePayload) {
                        const std::size_t take = std::min(nread, kMaxControlFramePayload - closeBuf.size());
                        const std::size_t old = closeBuf.size();
                        closeBuf.resize(old + take);
                        std::memcpy(closeBuf.data() + old, recvBuf.data(), take);
                    }
                    if (meta->bytesleft == 0) {
                        auto [peerCode, peerReason] = decodeClosePayload(closeBuf);
                        closeBuf.clear();
                        if (!localCloseSent) {
                            if (peerCode == 1005U) {
                                size_t sent = 0;
                                (void)curl_ws_send(e, "", 0, &sent, 0, CURLWS_CLOSE);
                            } else {
                                sendBestEffortClose(peerCode, {});
                            }
                        }
                        deliverClose(peerCode, std::move(peerReason));
                        exitLoop = true;
                        break;
                    }
                    continue;
                }

                if ((flags & static_cast<unsigned int>(CURLWS_PING)) != 0U) {
                    if (nread > 0 && pingBuf.size() < kMaxControlFramePayload) {
                        const std::size_t take = std::min(nread, kMaxControlFramePayload - pingBuf.size());
                        const std::size_t old = pingBuf.size();
                        pingBuf.resize(old + take);
                        std::memcpy(pingBuf.data() + old, recvBuf.data(), take);
                    }
                    if (meta->bytesleft == 0) {
                        OutboundFrame pong{
                            .flags = CURLWS_PONG,
                            .data = std::move(pingBuf),
                        };
                        pingBuf.clear();
                        if (!outbound.empty() && outbound.front().offset > 0) {
                            outbound.insert(outbound.begin() + 1, std::move(pong));
                        } else {
                            outbound.push_front(std::move(pong));
                        }
                        needImmediateFlush = true;
                    }
                    continue;
                }

                if ((flags & static_cast<unsigned int>(CURLWS_PONG)) != 0U) {
                    continue;
                }

                if (!assemblingData) {
                    assemblingKind =
                        ((flags & static_cast<unsigned int>(CURLWS_BINARY)) != 0U) ? WsFrameKind::Binary
                                                                                   : WsFrameKind::Text;
                    assemblingData = true;
                    assemblingBuf.clear();
                }

                const std::uint64_t nextTotal = static_cast<std::uint64_t>(assemblingBuf.size()) + nread;
                const std::uint64_t remainingInFrame =
                    meta->bytesleft > 0 ? static_cast<std::uint64_t>(meta->bytesleft) : 0;
                if (nextTotal > req.maxMessageBytes || nextTotal + remainingInFrame > req.maxMessageBytes) {
                    sendBestEffortClose(1009U, "message too big");
                    deliverError(Error{Errc::Corrupt, "WebSocket message exceeds maxMessageBytes", targetUrl, false});
                    exitLoop = true;
                    break;
                }

                if (nread > 0) {
                    const std::size_t old = assemblingBuf.size();
                    assemblingBuf.resize(old + nread);
                    std::memcpy(assemblingBuf.data() + old, recvBuf.data(), nread);
                }

                if (meta->bytesleft == 0 && (flags & static_cast<unsigned int>(CURLWS_CONT)) == 0U) {
                    WsMessage msg;
                    msg.kind = assemblingKind;
                    msg.payload = Bytes(std::move(assemblingBuf));
                    assemblingData = false;
                    assemblingBuf.clear();

                    if (!isShutdownRequested() && handlers.onMessage) {
                        handlers.onMessage(std::move(msg));
                    }

                    std::lock_guard lock(state->mutex);
                    if (state->stopping) {
                        if (!state->stopTokenCancelled || state->shutdownRequested) {
                            exitLoop = true;
                        }
                        break;
                    }
                }
            }
        } else {
            // CONNECT_ONLY=1 RFC 6455 frame reader over curl_easy_recv.
            bool peerEof = false;
            CURLcode recvErr = CURLE_OK;
            for (;;) {
                size_t nread = 0;
                const CURLcode rc = curl_easy_recv(e, recvBuf.data(), recvBuf.size(), &nread);
                if (rc == CURLE_AGAIN) {
                    break;
                }
                if (rc != CURLE_OK) {
                    recvErr = rc;
                    break;
                }
                if (nread == 0) {
                    peerEof = true;
                    break;
                }
                const std::size_t old = rawRecvBuf.size();
                rawRecvBuf.resize(old + nread);
                std::memcpy(rawRecvBuf.data() + old, recvBuf.data(), nread);
                // Avoid unbounded buffering when frames are oversized before decoding.
                if (rawRecvBuf.size() > req.maxMessageBytes + 128U) {
                    break;
                }
            }

            // Decode every complete RFC 6455 frame currently in rawRecvBuf.
            while (!exitLoop && rawRecvBuf.size() >= 2U) {
                const auto b0 = std::to_integer<std::uint8_t>(rawRecvBuf[0]);
                const auto b1 = std::to_integer<std::uint8_t>(rawRecvBuf[1]);
                const bool fin = (b0 & 0x80U) != 0;
                const std::uint8_t opcode = static_cast<std::uint8_t>(b0 & 0x0FU);
                const bool masked = (b1 & 0x80U) != 0;
                std::uint64_t payloadLen = static_cast<std::uint64_t>(b1 & 0x7FU);
                std::size_t headerLen = 2U;

                if (payloadLen == 126U) {
                    if (rawRecvBuf.size() < headerLen + 2U) {
                        break;
                    }
                    payloadLen = (static_cast<std::uint64_t>(std::to_integer<std::uint8_t>(rawRecvBuf[2])) << 8U) |
                                 std::to_integer<std::uint8_t>(rawRecvBuf[3]);
                    headerLen += 2U;
                } else if (payloadLen == 127U) {
                    if (rawRecvBuf.size() < headerLen + 8U) {
                        break;
                    }
                    payloadLen = 0;
                    for (std::size_t i = 0; i < 8U; ++i) {
                        payloadLen =
                            (payloadLen << 8U) | std::to_integer<std::uint8_t>(rawRecvBuf[headerLen + i]);
                    }
                    headerLen += 8U;
                }

                std::array<std::byte, 4> maskKey{};
                if (masked) {
                    if (rawRecvBuf.size() < headerLen + 4U) {
                        break;
                    }
                    std::memcpy(maskKey.data(), rawRecvBuf.data() + headerLen, 4U);
                    headerLen += 4U;
                }

                const bool isControl = (opcode >= 0x8U);
                if (isControl && (!fin || payloadLen > kMaxControlFramePayload)) {
                    sendBestEffortClose(1002U, "invalid control frame");
                    deliverError(Error{Errc::Corrupt, "invalid WebSocket control frame", targetUrl, false});
                    exitLoop = true;
                    break;
                }
                if (!isControl &&
                    (payloadLen > req.maxMessageBytes ||
                     static_cast<std::uint64_t>(assemblingBuf.size()) + payloadLen > req.maxMessageBytes)) {
                    sendBestEffortClose(1009U, "message too big");
                    deliverError(Error{Errc::Corrupt, "WebSocket message exceeds maxMessageBytes", targetUrl, false});
                    exitLoop = true;
                    break;
                }

                if (rawRecvBuf.size() < headerLen + static_cast<std::size_t>(payloadLen)) {
                    break;
                }

                const auto frameLen = static_cast<std::size_t>(payloadLen);
                std::vector<std::byte> payload(frameLen);
                if (frameLen > 0) {
                    std::memcpy(payload.data(), rawRecvBuf.data() + headerLen, frameLen);
                    if (masked) {
                        for (std::size_t i = 0; i < frameLen; ++i) {
                            payload[i] ^= maskKey[i & 3U];
                        }
                    }
                }
                rawRecvBuf.erase(rawRecvBuf.begin(), rawRecvBuf.begin() + static_cast<std::ptrdiff_t>(headerLen + frameLen));

                if (opcode == 0x8U) {
                    auto [peerCode, peerReason] = decodeClosePayload(payload);
                    if (!localCloseSent) {
                        if (peerCode == 1005U) {
                            const auto wire = encodeMaskedClientFrame(CURLWS_CLOSE, {}, maskPrng);
                            size_t sent = 0;
                            (void)curl_easy_send(e, wire.data(), wire.size(), &sent);
                        } else {
                            sendBestEffortClose(peerCode, {});
                        }
                    }
                    deliverClose(peerCode, std::move(peerReason));
                    exitLoop = true;
                    break;
                }

                if (opcode == 0x9U) {
                    OutboundFrame pong{
                        .flags = CURLWS_PONG,
                        .data = std::move(payload),
                    };
                    if (!outbound.empty() && outbound.front().offset > 0) {
                        outbound.insert(outbound.begin() + 1, std::move(pong));
                    } else {
                        outbound.push_front(std::move(pong));
                    }
                    needImmediateFlush = true;
                    continue;
                }

                if (opcode == 0xAU) {
                    continue;
                }

                if (opcode == 0x1U || opcode == 0x2U) {
                    assemblingKind = (opcode == 0x2U) ? WsFrameKind::Binary : WsFrameKind::Text;
                    assemblingData = true;
                    assemblingBuf.clear();
                } else if (opcode == 0x0U) {
                    if (!assemblingData) {
                        sendBestEffortClose(1002U, "unexpected continuation frame");
                        deliverError(Error{Errc::Corrupt, "unexpected WebSocket continuation frame", targetUrl, false});
                        exitLoop = true;
                        break;
                    }
                } else {
                    sendBestEffortClose(1002U, "unsupported opcode");
                    deliverError(Error{Errc::Corrupt, "unsupported WebSocket opcode", targetUrl, false});
                    exitLoop = true;
                    break;
                }

                if (!payload.empty()) {
                    const std::size_t old = assemblingBuf.size();
                    assemblingBuf.resize(old + payload.size());
                    std::memcpy(assemblingBuf.data() + old, payload.data(), payload.size());
                }

                if (fin) {
                    WsMessage msg;
                    msg.kind = assemblingKind;
                    msg.payload = Bytes(std::move(assemblingBuf));
                    assemblingData = false;
                    assemblingBuf.clear();

                    if (!isShutdownRequested() && handlers.onMessage) {
                        handlers.onMessage(std::move(msg));
                    }

                    std::lock_guard lock(state->mutex);
                    if (state->stopping) {
                        if (!state->stopTokenCancelled || state->shutdownRequested) {
                            exitLoop = true;
                        }
                        break;
                    }
                }
            }

            if (!exitLoop && (recvErr != CURLE_OK || peerEof)) {
                if (localCloseSent) {
                    deliverClose(localCloseCode, localCloseReason);
                } else if (recvErr != CURLE_OK) {
                    deliverError(mapCurlError(recvErr, errorBuf, targetUrl));
                } else {
                    deliverError(Error{Errc::Offline, "WebSocket connection closed unexpectedly", targetUrl, true});
                }
                exitLoop = true;
            }
        }
        if (exitLoop) {
            break;
        }

        if (localCloseSent && Clock::now() - localCloseSentAt >= kCloseHandshakeTimeout) {
            deliverClose(localCloseCode, localCloseReason);
            break;
        }

        if (needImmediateFlush) {
            continue;
        }

        // Check if new outbound work, close, or stop arrived while we were processing.
        bool moreReady = false;
        {
            std::lock_guard lock(state->mutex);
            moreReady = state->stopping || !state->sendQueue.empty() || (state->closeRequested && !localCloseQueued);
        }
        if (moreReady) {
            continue;
        }

        int pollMs = 100;
        const auto now = Clock::now();
        if (pingEnabled && !localCloseQueued) {
            const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(nextPingAt - now).count();
            pollMs = std::min(pollMs, static_cast<int>(std::max<long long>(1, left)));
        }
        if (localCloseSent) {
            const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(
                                  (localCloseSentAt + kCloseHandshakeTimeout) - now)
                                  .count();
            pollMs = std::min(pollMs, static_cast<int>(std::max<long long>(1, left)));
        }

        curl_waitfd wfd{
            sock,
            static_cast<short>(CURL_WAIT_POLLIN | (wantWrite ? CURL_WAIT_POLLOUT : 0)),
            0,
        };
        (void)curl_multi_poll(state->multi.get(), &wfd, 1U, pollMs, nullptr);
    }

    finishWorker();
}

Result<void> enqueueOutboundFrame(const std::shared_ptr<detail::WsState>& state,
                                  unsigned int flags,
                                  std::span<const std::byte> data) {
    if (!state) {
        return Error{Errc::Invalid, "WebSocket is empty", {}, false};
    }
    std::lock_guard lock(state->mutex);
    if (state->stopping || state->closeRequested) {
        return Error{Errc::Cancelled, "WebSocket is closing", {}, false};
    }
    if (state->closed) {
        return Error{Errc::Offline, "WebSocket is closed", {}, true};
    }
    if (data.size() > state->request.maxSendQueueBytes ||
        state->queuedSendBytes > state->request.maxSendQueueBytes - data.size()) {
        return Error{Errc::Busy, "WebSocket send queue full", {}, true};
    }

    std::vector<std::byte> copy(data.size());
    if (!data.empty()) {
        std::memcpy(copy.data(), data.data(), data.size());
    }
    state->queuedSendBytes += data.size();
    state->sendQueue.push_back(OutboundFrame{
        .flags = flags,
        .data = std::move(copy),
        .offset = 0,
        .countedBytes = data.size(),
        .isLocalClose = false,
    });
    state->wakeupLocked();
    return {};
}

}  // namespace

// ---------------------------------------------------------------- WebSocket

WebSocket::WebSocket(std::shared_ptr<detail::WsState> state) noexcept : m_state(std::move(state)) {}
WebSocket::WebSocket(WebSocket&&) noexcept = default;

WebSocket& WebSocket::operator=(WebSocket&& other) noexcept {
    if (this != &other) {
        if (m_state) {
            (void)shutdown(Clock::time_point::max());
        }
        m_state = std::move(other.m_state);
    }
    return *this;
}

WebSocket::~WebSocket() {
    if (m_state) {
        (void)shutdown(Clock::time_point::max());
    }
}

WebSocket WebSocket::connect(WsRequest request, WsHandlers handlers, std::stop_token stop) {
    auto state = std::make_shared<detail::WsState>(std::move(request), std::move(handlers));
    std::lock_guard lock(state->mutex);
    if (stop.stop_requested()) {
        state->stopTokenCancelled = true;
        state->stopping = true;
    }
    state->worker = std::jthread([state, stop = std::move(stop)](std::stop_token) {
        runWsLoop(state, stop);
    });
    state->workerId = state->worker.get_id();
    return WebSocket(std::move(state));
}

Result<void> WebSocket::sendText(std::string_view text) {
    const auto span = std::span<const std::byte>(reinterpret_cast<const std::byte*>(text.data()), text.size());
    return enqueueOutboundFrame(m_state, CURLWS_TEXT, span);
}

Result<void> WebSocket::sendBinary(std::span<const std::byte> data) {
    return enqueueOutboundFrame(m_state, CURLWS_BINARY, data);
}

Result<void> WebSocket::sendBinary(const Bytes& data) {
    return enqueueOutboundFrame(m_state, CURLWS_BINARY, data.view());
}

void WebSocket::close(std::uint16_t code, std::string_view reason) {
    if (!m_state) {
        return;
    }
    std::lock_guard lock(m_state->mutex);
    if (m_state->closeRequested || m_state->stopping || m_state->closed) {
        return;
    }
    m_state->closeRequested = true;
    m_state->closeCode = code;
    m_state->closeReason = std::string(reason.substr(0, kMaxControlFramePayload - 2U));
    m_state->wakeupLocked();
}

ShutdownStatus WebSocket::shutdown(std::chrono::steady_clock::time_point deadline) {
    if (!m_state) {
        return ShutdownStatus::Complete;
    }

    // If shutdown() or ~WebSocket() runs on the WS worker thread (e.g. a handler
    // callback dropped the last std::shared_ptr<WebSocket> or called shutdown()),
    // mark stopping and detach without self-joining; runWsLoop retains WsState until exit.
    {
        std::lock_guard lock(m_state->mutex);
        if (std::this_thread::get_id() == m_state->workerId) {
            m_state->shutdownRequested = true;
            m_state->stopping = true;
            m_state->wakeupLocked();
            if (!m_state->externalShutdownActive && m_state->worker.joinable()) {
                m_state->worker.detach();
            }
            return ShutdownStatus::Complete;
        }
    }

    std::unique_lock shutdownLock(m_state->shutdownMutex, std::defer_lock);
    if (deadline == Clock::time_point::max()) {
        shutdownLock.lock();
    } else if (!shutdownLock.try_lock_until(deadline)) {
        return ShutdownStatus::TimedOut;
    }

    struct ExternalShutdownGuard {
        detail::WsState& state;
        explicit ExternalShutdownGuard(detail::WsState& s) noexcept : state(s) {}
        ~ExternalShutdownGuard() {
            std::lock_guard lock(state.mutex);
            state.externalShutdownActive = false;
        }
        ExternalShutdownGuard(const ExternalShutdownGuard&) = delete;
        ExternalShutdownGuard& operator=(const ExternalShutdownGuard&) = delete;
    };

    {
        std::lock_guard lock(m_state->mutex);
        m_state->externalShutdownActive = true;
        m_state->shutdownRequested = true;
        m_state->stopping = true;
        m_state->wakeupLocked();
        if (m_state->worker.joinable()) {
            m_state->worker.request_stop();
        }
    }
    ExternalShutdownGuard guard{*m_state};

    std::unique_lock lock(m_state->mutex);
    if (deadline == Clock::time_point::max()) {
        m_state->ended.wait(lock, [&] { return m_state->exited; });
    } else if (!m_state->ended.wait_until(lock, deadline, [&] { return m_state->exited; })) {
        return ShutdownStatus::TimedOut;
    }
    std::jthread toJoin;
    if (m_state->worker.joinable()) {
        toJoin = std::move(m_state->worker);
    }
    lock.unlock();
    if (toJoin.joinable()) {
        toJoin.join();
    }
    return ShutdownStatus::Complete;
}

}  // namespace nodetool::net
