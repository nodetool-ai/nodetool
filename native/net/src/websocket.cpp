#include "nodetool/net/websocket.h"

#include "nodetool/core/detail/thread_role.h"

#include <curl/curl.h>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <bcrypt.h>
#else
#include <sys/socket.h>
#include <unistd.h>
#endif

#if defined(__APPLE__) || defined(__FreeBSD__) || defined(__OpenBSD__) || defined(__NetBSD__)
#include <cstdlib>
#elif !defined(_WIN32)
#include <cerrno>
#include <fcntl.h>
#if defined(__linux__)
#include <sys/random.h>
#endif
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
#include <exception>
#include <limits>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

// Only compile native curl_ws_* symbols on libcurl >= 8.13.0 (which provides
// const curl_ws_frame** and FIN-aware fragment decoding).
#if defined(LIBCURL_VERSION_NUM) && LIBCURL_VERSION_NUM >= 0x080D00
#define NODETOOL_NET_HAS_NATIVE_CURL_WS 1
#else
#define NODETOOL_NET_HAS_NATIVE_CURL_WS 0
#endif

namespace nodetool::net {
namespace {

using Clock = std::chrono::steady_clock;

constexpr std::chrono::milliseconds kDefaultConnectTimeout{15000};
constexpr std::chrono::milliseconds kCloseHandshakeTimeout{2000};
constexpr std::size_t kMaxControlFramePayload = 125U;
constexpr std::size_t kMaxHandshakeHeaderBytes = 65536U;
constexpr std::size_t kRecvBufferSize = 65536U;
constexpr std::size_t kWsFrameOverheadBytes = 16U;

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

enum class OutboundKind : std::uint8_t {
    Text,
    Binary,
    Close,
    Ping,
    Pong,
};

std::uint8_t outboundKindToOpcode(OutboundKind kind) noexcept {
    switch (kind) {
    case OutboundKind::Text:
        return 0x1U;
    case OutboundKind::Binary:
        return 0x2U;
    case OutboundKind::Close:
        return 0x8U;
    case OutboundKind::Ping:
        return 0x9U;
    case OutboundKind::Pong:
        return 0xAU;
    }
    return 0x1U;
}

#if NODETOOL_NET_HAS_NATIVE_CURL_WS
unsigned int outboundKindToCurlWsFlags(OutboundKind kind) noexcept {
    switch (kind) {
    case OutboundKind::Text:
        return static_cast<unsigned int>(CURLWS_TEXT);
    case OutboundKind::Binary:
        return static_cast<unsigned int>(CURLWS_BINARY);
    case OutboundKind::Close:
        return static_cast<unsigned int>(CURLWS_CLOSE);
    case OutboundKind::Ping:
        return static_cast<unsigned int>(CURLWS_PING);
    case OutboundKind::Pong:
        return static_cast<unsigned int>(CURLWS_PONG);
    }
    return static_cast<unsigned int>(CURLWS_TEXT);
}
#endif

void ensureCurlGlobalInit() {
    static const CURLcode kInitResult = curl_global_init(CURL_GLOBAL_DEFAULT);
    if (kInitResult != CURLE_OK) {
        throw std::runtime_error("curl_global_init failed");
    }
}

bool canUseNativeCurlWs() noexcept {
#if NODETOOL_NET_HAS_NATIVE_CURL_WS
    const curl_version_info_data* info = curl_version_info(CURLVERSION_NOW);
    if (info == nullptr || info->protocols == nullptr) {
        return false;
    }
    // Require libcurl >= 8.24.0 (0x081800) for full Sec-WebSocket-Accept verification and
    // FIN-aware fragment handling; older runtimes use our RFC 6455 engine over CONNECT_ONLY=1.
    if (info->version_num < 0x081800U) {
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
#else
    return false;
#endif
}

bool fillCryptoRandom(std::span<std::uint8_t> out) noexcept {
    if (out.empty()) {
        return true;
    }
#ifdef _WIN32
    return ::BCryptGenRandom(nullptr,
                             out.data(),
                             static_cast<ULONG>(out.size()),
                             BCRYPT_USE_SYSTEM_PREFERRED_RNG) == 0;
#elif defined(__APPLE__) || defined(__FreeBSD__) || defined(__OpenBSD__) || defined(__NetBSD__)
    ::arc4random_buf(out.data(), out.size());
    return true;
#else
    std::size_t filled = 0;
#if defined(__linux__)
    while (filled < out.size()) {
        const ssize_t n = ::getrandom(out.data() + filled, out.size() - filled, 0);
        if (n > 0) {
            filled += static_cast<std::size_t>(n);
            continue;
        }
        if (n < 0 && errno == EINTR) {
            continue;
        }
        if (n < 0 && errno == ENOSYS) {
            break;
        }
        return false;
    }
    if (filled == out.size()) {
        return true;
    }
#endif
    struct ScopedPosixFd {
        int fd = -1;
        explicit ScopedPosixFd(int raw) noexcept : fd(raw) {}
        ~ScopedPosixFd() {
            if (fd >= 0) {
                (void)::close(fd);
            }
        }
        ScopedPosixFd(const ScopedPosixFd&) = delete;
        ScopedPosixFd& operator=(const ScopedPosixFd&) = delete;
    };
    const ScopedPosixFd urandom(::open("/dev/urandom", O_RDONLY | O_CLOEXEC));
    if (urandom.fd < 0) {
        return false;
    }
    while (filled < out.size()) {
        const ssize_t n = ::read(urandom.fd, out.data() + filled, out.size() - filled);
        if (n > 0) {
            filled += static_cast<std::size_t>(n);
            continue;
        }
        if (n < 0 && errno == EINTR) {
            continue;
        }
        return false;
    }
    return true;
#endif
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

// RFC 7230 token characters for HTTP header field names.
bool isValidHeaderName(std::string_view name) noexcept {
    if (name.empty()) {
        return false;
    }
    for (unsigned char c : name) {
        const bool isAlphaNum =
            (c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
        const bool isSymbol =
            c == '!' || c == '#' || c == '$' || c == '%' || c == '&' || c == '\'' || c == '*' ||
            c == '+' || c == '-' || c == '.' || c == '^' || c == '_' || c == '`' || c == '|' ||
            c == '~';
        if (!isAlphaNum && !isSymbol) {
            return false;
        }
    }
    return true;
}

bool isForbiddenWsRequestHeader(std::string_view lowerName) noexcept {
    return lowerName == "host" || lowerName == "upgrade" || lowerName == "connection" ||
           lowerName == "sec-websocket-key" || lowerName == "sec-websocket-version" ||
           lowerName == "sec-websocket-accept" || lowerName == "sec-websocket-extensions" ||
           lowerName == "transfer-encoding" || lowerName == "content-length" ||
           lowerName == "keep-alive" || lowerName == "te" || lowerName == "trailer" ||
           lowerName == "proxy-connection" || lowerName == "proxy-authenticate" ||
           lowerName == "proxy-authorization";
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

bool routeRestrictsDestinationIp(const EgressPolicy* egress, const EgressRoute& route) noexcept {
    if (egress == nullptr) {
        return false;
    }
    if (route.kind == EgressRoute::Kind::Public && static_cast<bool>(egress->config().addressAllowed)) {
        return true;
    }
    return !route.allowLoopback || !route.allowPrivateIp;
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

// Strict RFC 3629 UTF-8 validation (rejects overlong forms, UTF-16 surrogates, > U+10FFFF, and truncated sequences).
bool isValidUtf8(std::span<const std::byte> bytes) noexcept {
    std::size_t i = 0;
    const std::size_t n = bytes.size();
    while (i < n) {
        const auto b0 = std::to_integer<std::uint8_t>(bytes[i]);
        if (b0 <= 0x7FU) {
            ++i;
            continue;
        }
        if (b0 >= 0xC2U && b0 <= 0xDFU) {
            if (i + 1U >= n) {
                return false;
            }
            const auto b1 = std::to_integer<std::uint8_t>(bytes[i + 1U]);
            if (b1 < 0x80U || b1 > 0xBFU) {
                return false;
            }
            i += 2U;
            continue;
        }
        if (b0 >= 0xE0U && b0 <= 0xEFU) {
            if (i + 2U >= n) {
                return false;
            }
            const auto b1 = std::to_integer<std::uint8_t>(bytes[i + 1U]);
            const auto b2 = std::to_integer<std::uint8_t>(bytes[i + 2U]);
            if (b2 < 0x80U || b2 > 0xBFU) {
                return false;
            }
            if (b0 == 0xE0U) {
                if (b1 < 0xA0U || b1 > 0xBFU) {
                    return false;
                }
            } else if (b0 == 0xEDU) {
                if (b1 < 0x80U || b1 > 0x9FU) {
                    return false;
                }
            } else {
                if (b1 < 0x80U || b1 > 0xBFU) {
                    return false;
                }
            }
            i += 3U;
            continue;
        }
        if (b0 >= 0xF0U && b0 <= 0xF4U) {
            if (i + 3U >= n) {
                return false;
            }
            const auto b1 = std::to_integer<std::uint8_t>(bytes[i + 1U]);
            const auto b2 = std::to_integer<std::uint8_t>(bytes[i + 2U]);
            const auto b3 = std::to_integer<std::uint8_t>(bytes[i + 3U]);
            if (b2 < 0x80U || b2 > 0xBFU || b3 < 0x80U || b3 > 0xBFU) {
                return false;
            }
            if (b0 == 0xF0U) {
                if (b1 < 0x90U || b1 > 0xBFU) {
                    return false;
                }
            } else if (b0 == 0xF4U) {
                if (b1 < 0x80U || b1 > 0x8FU) {
                    return false;
                }
            } else {
                if (b1 < 0x80U || b1 > 0xBFU) {
                    return false;
                }
            }
            i += 4U;
            continue;
        }
        return false;
    }
    return true;
}

// Truncates `input` to at most `maxBytes` without splitting a UTF-8 codepoint.
std::string truncateUtf8ToBytes(std::string_view input, std::size_t maxBytes) {
    if (input.size() <= maxBytes) {
        return std::string(input);
    }
    if (maxBytes == 0) {
        return {};
    }
    std::size_t len = maxBytes;
    // Walk back past any trailing continuation bytes to locate the final leading byte.
    std::size_t lead = len - 1U;
    while (lead > 0 && (static_cast<std::uint8_t>(input[lead]) & 0xC0U) == 0x80U) {
        --lead;
    }
    const auto leadByte = static_cast<std::uint8_t>(input[lead]);
    std::size_t seqLen = 1U;
    if ((leadByte & 0x80U) == 0x00U) {
        seqLen = 1U;
    } else if ((leadByte & 0xE0U) == 0xC0U) {
        seqLen = 2U;
    } else if ((leadByte & 0xF0U) == 0xE0U) {
        seqLen = 3U;
    } else if ((leadByte & 0xF8U) == 0xF0U) {
        seqLen = 4U;
    } else {
        // Lone continuation byte at index 0.
        len = lead;
        return std::string(input.substr(0, len));
    }
    if (lead + seqLen > len) {
        len = lead;
    }
    return std::string(input.substr(0, len));
}

bool isValidWireCloseCode(std::uint16_t code) noexcept {
    if (code < 1000U || code >= 5000U) {
        return false;
    }
    if (code == 1004U || code == 1005U || code == 1006U || code == 1015U) {
        return false;
    }
    if (code >= 1016U && code <= 2999U) {
        return false;
    }
    return true;
}

std::vector<std::byte> encodeClosePayload(std::uint16_t code, std::string_view reason) {
    const std::string truncated = truncateUtf8ToBytes(reason, kMaxControlFramePayload - 2U);
    std::vector<std::byte> out(2U + truncated.size());
    const auto codeU = static_cast<unsigned int>(code);
    out[0] = static_cast<std::byte>((codeU >> 8U) & 0xFFU);
    out[1] = static_cast<std::byte>(codeU & 0xFFU);
    if (!truncated.empty()) {
        std::memcpy(out.data() + 2U, truncated.data(), truncated.size());
    }
    return out;
}

struct DecodedClose {
    bool valid = false;
    std::uint16_t errorCloseCode = 1002U;
    std::string errorMessage;
    std::uint16_t code = 1005U;
    std::string reason;
};

DecodedClose decodeClosePayload(std::span<const std::byte> payload) {
    if (payload.empty()) {
        return {.valid = true, .code = 1005U};
    }
    if (payload.size() == 1U) {
        return {
            .valid = false,
            .errorCloseCode = 1002U,
            .errorMessage = "invalid 1-byte WebSocket close payload",
        };
    }
    const auto hi = static_cast<unsigned int>(std::to_integer<std::uint8_t>(payload[0]));
    const auto lo = static_cast<unsigned int>(std::to_integer<std::uint8_t>(payload[1]));
    const auto code = static_cast<std::uint16_t>((hi << 8U) | lo);
    if (!isValidWireCloseCode(code)) {
        return {
            .valid = false,
            .errorCloseCode = 1002U,
            .errorMessage = "invalid WebSocket close status code: " + std::to_string(code),
        };
    }
    const auto reasonSpan = payload.subspan(2U);
    if (!isValidUtf8(reasonSpan)) {
        return {
            .valid = false,
            .errorCloseCode = 1007U,
            .errorMessage = "invalid UTF-8 in WebSocket close reason",
        };
    }
    std::string reason;
    if (!reasonSpan.empty()) {
        reason.assign(reinterpret_cast<const char*>(reasonSpan.data()), reasonSpan.size());
    }
    return {.valid = true, .code = code, .reason = std::move(reason)};
}

// RFC 3174 SHA-1 for RFC 6455 Sec-WebSocket-Accept verification in CONNECT_ONLY=1 mode.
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

bool isValidBase64Accept(std::string_view value) noexcept {
    if (value.size() != 28U || value.back() != '=') {
        return false;
    }
    for (std::size_t i = 0; i < 27U; ++i) {
        const unsigned char c = static_cast<unsigned char>(value[i]);
        const bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
                        c == '+' || c == '/';
        if (!ok) {
            return false;
        }
    }
    return true;
}

std::optional<std::string> randomWsKey() {
    std::array<std::uint8_t, 16> bytes{};
    if (!fillCryptoRandom(bytes)) {
        return std::nullopt;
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

// Encodes one RFC 6455 masked client-to-server frame using OS CSPRNG masking key.
std::optional<std::vector<std::byte>> encodeMaskedClientFrame(OutboundKind kind,
                                                              std::span<const std::byte> payload) {
    std::array<std::uint8_t, 4> maskBytes{};
    if (!fillCryptoRandom(maskBytes)) {
        return std::nullopt;
    }

    const std::uint8_t opcode = outboundKindToOpcode(kind);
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

    const std::array<std::byte, 4> mask = {
        static_cast<std::byte>(maskBytes[0]),
        static_cast<std::byte>(maskBytes[1]),
        static_cast<std::byte>(maskBytes[2]),
        static_cast<std::byte>(maskBytes[3]),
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
    OutboundKind kind = OutboundKind::Text;
    std::vector<std::byte> data;
    std::size_t offset = 0;
    std::size_t countedBytes = 0;
    bool countedFrame = false;
    bool isLocalClose = false;
    bool wireEncoded = false;  // True in CONNECT_ONLY=1 mode once RFC 6455 masked.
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

#if NODETOOL_NET_HAS_NATIVE_CURL_WS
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
#endif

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

void appendCommaTokens(std::string_view value, std::vector<std::string>& out) {
    while (!value.empty()) {
        const auto comma = value.find(',');
        std::string token = trimAscii(value.substr(0, comma));
        if (!token.empty()) {
            out.push_back(std::move(token));
        }
        if (comma == std::string_view::npos) {
            break;
        }
        value.remove_prefix(comma + 1);
    }
}

struct UpgradeValidationResult {
    bool ok = false;
    Errc errc = Errc::Corrupt;
    std::string message;
};

UpgradeValidationResult validateUpgradeResponse(const ResponseHead& head,
                                                std::optional<std::string_view> expectedAccept,
                                                const std::vector<std::string>& offeredProtocols) {
    if (head.status != 101) {
        return {
            .ok = false,
            .errc = Errc::Offline,
            .message = "WebSocket handshake rejected (HTTP " + std::to_string(head.status) + ")",
        };
    }

    bool hasUpgradeWs = false;
    bool hasConnectionUpgrade = false;
    std::optional<std::string> acceptVal;
    int acceptCount = 0;
    std::optional<std::string> protoVal;
    int protoCount = 0;

    for (const auto& h : head.headers) {
        const std::string lower = toLowerAscii(h.name);
        if (lower == "upgrade") {
            if (toLowerAscii(trimAscii(h.value)) == "websocket") {
                hasUpgradeWs = true;
            }
        } else if (lower == "connection") {
            if (headerContainsToken(h.value, "upgrade")) {
                hasConnectionUpgrade = true;
            }
        } else if (lower == "sec-websocket-accept") {
            ++acceptCount;
            acceptVal = trimAscii(h.value);
        } else if (lower == "sec-websocket-protocol") {
            ++protoCount;
            protoVal = trimAscii(h.value);
        } else if (lower == "sec-websocket-extensions") {
            if (!trimAscii(h.value).empty()) {
                return {
                    .ok = false,
                    .errc = Errc::Corrupt,
                    .message = "WebSocket server negotiated unoffered Sec-WebSocket-Extensions",
                };
            }
        }
    }

    if (!hasUpgradeWs) {
        return {.ok = false, .errc = Errc::Corrupt, .message = "WebSocket handshake missing Upgrade: websocket"};
    }
    if (!hasConnectionUpgrade) {
        return {.ok = false, .errc = Errc::Corrupt, .message = "WebSocket handshake missing Connection: Upgrade"};
    }
    if (acceptCount != 1 || !acceptVal.has_value()) {
        return {.ok = false, .errc = Errc::Corrupt, .message = "WebSocket handshake missing Sec-WebSocket-Accept"};
    }
    if (expectedAccept.has_value()) {
        if (*acceptVal != *expectedAccept) {
            return {.ok = false, .errc = Errc::Corrupt, .message = "WebSocket handshake Sec-WebSocket-Accept mismatch"};
        }
    } else if (!isValidBase64Accept(*acceptVal)) {
        return {.ok = false, .errc = Errc::Corrupt, .message = "WebSocket handshake invalid Sec-WebSocket-Accept"};
    }

    if (protoCount > 1) {
        return {
            .ok = false,
            .errc = Errc::Corrupt,
            .message = "WebSocket handshake returned multiple Sec-WebSocket-Protocol headers",
        };
    }
    if (protoCount == 1) {
        if (!protoVal.has_value() || protoVal->empty() ||
            std::ranges::find(offeredProtocols, *protoVal) == offeredProtocols.end()) {
            return {
                .ok = false,
                .errc = Errc::Corrupt,
                .message = "WebSocket server negotiated unoffered Sec-WebSocket-Protocol",
            };
        }
    }
    return {.ok = true};
}

}  // namespace

namespace detail {

// Thread-safe shared state for WebSocket.
// - mutex guards sendQueue, queuedSendBytes, queuedSendFrames, closeRequested, closeCode,
//   closeReason, closeRequestedAt, stopping, stopTokenCancelled, shutdownRequested, closed,
//   exited, externalShutdownActive, workerId, and serializes curl_multi_wakeup calls.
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
    std::size_t queuedSendFrames = 0;     // guarded by mutex
    bool closeRequested = false;          // guarded by mutex
    std::uint16_t closeCode = 1000;       // guarded by mutex
    std::string closeReason;              // guarded by mutex
    Clock::time_point closeRequestedAt{}; // guarded by mutex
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

void runWsLoop(std::shared_ptr<detail::WsState> state, std::stop_token extStop) noexcept {
    setThreadRole(ThreadRole::HostLane);

    // Move callbacks to worker stack so they are guaranteed to be destroyed on the worker
    // thread before `exited = true`, breaking any self-reference cycles.
    WsHandlers handlers = std::move(state->handlers);

    std::optional<std::stop_callback<WsStopNotifier>> extStopCb;
    CurlEasyPtr easy;
    CurlSlistPtr wireHeaders;
    bool attachedToMulti = false;
    bool terminalDelivered = false;
    bool finished = false;

    auto isShutdownRequested = [&]() noexcept -> bool {
        try {
            std::lock_guard lock(state->mutex);
            return state->shutdownRequested;
        } catch (...) {
            return true;
        }
    };

    auto deliverError = [&](Error err) noexcept {
        if (terminalDelivered || isShutdownRequested()) {
            return;
        }
        terminalDelivered = true;
        try {
            std::lock_guard lock(state->mutex);
            state->closed = true;
        } catch (...) {
            std::fputs("nodetool_net: WebSocket state lock failed in deliverError\n", stderr);
        }
        if (handlers.onError) {
            try {
                handlers.onError(std::move(err));
            } catch (const std::exception& ex) {
                std::fprintf(stderr, "nodetool_net: WebSocket onError threw: %s\n", ex.what());
            } catch (...) {
                std::fputs("nodetool_net: WebSocket onError threw unknown exception\n", stderr);
            }
        }
    };

    auto deliverExceptionError = [&](std::string_view prefix,
                                     const char* detail,
                                     std::string_view subject) noexcept {
        try {
            std::string message(prefix);
            if (detail != nullptr && detail[0] != '\0') {
                message += detail;
            }
            deliverError(Error{Errc::Internal, std::move(message), std::string(subject), false});
        } catch (...) {
            std::fputs("nodetool_net: WebSocket exception error allocation failed\n", stderr);
        }
    };

    auto deliverClose = [&](std::uint16_t code, std::string reason) noexcept {
        if (terminalDelivered || isShutdownRequested()) {
            return;
        }
        terminalDelivered = true;
        try {
            std::lock_guard lock(state->mutex);
            state->closed = true;
        } catch (...) {
            std::fputs("nodetool_net: WebSocket state lock failed in deliverClose\n", stderr);
        }
        if (handlers.onClose) {
            try {
                handlers.onClose(code, std::move(reason));
            } catch (const std::exception& ex) {
                std::fprintf(stderr, "nodetool_net: WebSocket onClose threw: %s\n", ex.what());
            } catch (...) {
                std::fputs("nodetool_net: WebSocket onClose threw unknown exception\n", stderr);
            }
        }
    };

    auto finishWorker = [&]() noexcept {
        if (finished) {
            return;
        }
        finished = true;
        try {
            std::lock_guard lock(state->mutex);
            state->closed = true;
            state->sendQueue.clear();
            state->queuedSendBytes = 0;
            state->queuedSendFrames = 0;
        } catch (...) {
            std::fputs("nodetool_net: WebSocket state cleanup lock failed\n", stderr);
        }
        if (attachedToMulti && easy && state->multi) {
            (void)curl_multi_remove_handle(state->multi.get(), easy.get());
            attachedToMulti = false;
        }
        easy.reset();
        wireHeaders.reset();

        CurlMultiPtr multiToClose;
        try {
            std::lock_guard lock(state->mutex);
            multiToClose = std::move(state->multi);
        } catch (...) {
            std::fputs("nodetool_net: WebSocket multi cleanup lock failed\n", stderr);
        }
        multiToClose.reset();

        extStopCb.reset();
        try {
            handlers = {};
        } catch (...) {
            std::fputs("nodetool_net: WebSocket handler destruction threw\n", stderr);
        }

        try {
            std::lock_guard lock(state->mutex);
            state->exited = true;
        } catch (...) {
            std::fputs("nodetool_net: WebSocket exit flag lock failed\n", stderr);
        }
        state->ended.notify_all();
    };

    struct FinishGuard {
        decltype(finishWorker)& fn;
        explicit FinishGuard(decltype(finishWorker)& f) noexcept : fn(f) {}
        ~FinishGuard() { fn(); }
        FinishGuard(const FinishGuard&) = delete;
        FinishGuard& operator=(const FinishGuard&) = delete;
    };
    const FinishGuard finishGuard{finishWorker};

    try {
        if (extStop.stop_possible()) {
            extStopCb.emplace(extStop, WsStopNotifier{state});
        }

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
                return;
            }
        }

        // 1. Validate URL and enforce EgressPolicy (including per-origin auth injection).
        const WsRequest& req = state->request;
        std::string targetUrl = req.url;
        std::vector<Header> rawOutgoingHeaders;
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
                return;
            }
            if (!isWsOrWssUrl(route.url)) {
                deliverError(Error{Errc::NotGranted, "Refusing non-WebSocket URL: " + route.url, route.url, false});
                return;
            }
            targetUrl = route.url;
            allowCleartext = route.allowHttp;
            rawOutgoingHeaders = req.egress->buildHopHeaders(route, req.headers, false, route.ruleIndex, route.origin);
            handshakeCtx.egress = req.egress.get();
            handshakeCtx.route = route;
        } else {
            const std::string origin = originOf(req.url);
            if (origin.empty() || !isWsOrWssUrl(req.url)) {
                deliverError(Error{Errc::Invalid, "invalid WebSocket URL: " + req.url, req.url, false});
                return;
            }
            rawOutgoingHeaders = req.headers;
        }

        // Strip caller-supplied Host and hop-by-hop/upgrade headers before dispatching to
        // either native or fallback transport so Host is derived strictly from targetUrl.
        std::vector<Header> outgoingHeaders;
        outgoingHeaders.reserve(rawOutgoingHeaders.size() + 1U);
        std::vector<std::string> offeredProtocols;
        bool hasSubprotocolHeader = false;
        for (const auto& h : rawOutgoingHeaders) {
            if (!isValidHeaderName(h.name) || containsHeaderLineBreak(h.name) || containsHeaderLineBreak(h.value)) {
                continue;
            }
            const std::string lower = toLowerAscii(h.name);
            if (isForbiddenWsRequestHeader(lower)) {
                continue;
            }
            if (lower == "sec-websocket-protocol") {
                hasSubprotocolHeader = true;
                appendCommaTokens(h.value, offeredProtocols);
            }
            outgoingHeaders.push_back(h);
        }
        if (!hasSubprotocolHeader && !req.protocols.empty()) {
            std::string joined;
            for (const auto& proto : req.protocols) {
                const std::string trimmed = trimAscii(proto);
                if (trimmed.empty() || containsHeaderLineBreak(trimmed)) {
                    continue;
                }
                if (!joined.empty()) {
                    joined += ", ";
                }
                joined += trimmed;
                offeredProtocols.push_back(trimmed);
            }
            if (!joined.empty()) {
                outgoingHeaders.push_back({"Sec-WebSocket-Protocol", std::move(joined)});
            }
        }

        const bool useNativeCurlWs = canUseNativeCurlWs();
        std::optional<ParsedWsParts> fallbackParts;
        if (!useNativeCurlWs) {
            fallbackParts = parseWsParts(targetUrl);
            if (!fallbackParts) {
                deliverError(Error{Errc::Invalid, "invalid WebSocket URL: " + targetUrl, targetUrl, false});
                return;
            }
        }

        easy.reset(curl_easy_init());
        if (!easy) {
            deliverError(Error{Errc::Internal, "curl_easy_init failed", targetUrl, false});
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

        const bool wantProxy = req.useSystemProxy.value_or(false);
        const bool allowProxy = wantProxy && !isLoopbackUrl(targetUrl) &&
                                !routeRestrictsDestinationIp(handshakeCtx.egress, handshakeCtx.route);
        if (!allowProxy) {
            curl_easy_setopt(e, CURLOPT_PROXY, "");
        } else if (!useNativeCurlWs) {
            // Establish an HTTP CONNECT tunnel for cleartext ws:// through an HTTP forward proxy
            // before sending the origin-form GET /path Upgrade request.
            curl_easy_setopt(e, CURLOPT_HTTPPROXYTUNNEL, 1L);
        }

        const auto connectTimeout = req.connectTimeout.value_or(kDefaultConnectTimeout);
        const Clock::time_point handshakeDeadline =
            connectTimeout.count() > 0 ? Clock::now() + connectTimeout : Clock::time_point::max();
        if (connectTimeout.count() > 0) {
            curl_easy_setopt(e, CURLOPT_CONNECTTIMEOUT_MS, static_cast<long>(connectTimeout.count()));
        }

#if NODETOOL_NET_HAS_NATIVE_CURL_WS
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
        } else
#endif
        {
            curl_easy_setopt(e, CURLOPT_URL, fallbackParts->connectUrl.c_str());
            curl_easy_setopt(e, CURLOPT_CONNECT_ONLY, 1L);  // Raw TCP / TLS transport for RFC 6455
            curl_easy_setopt(e, CURLOPT_HTTP_VERSION, static_cast<long>(CURL_HTTP_VERSION_1_1));
            curl_easy_setopt(e, CURLOPT_PROTOCOLS_STR, allowCleartext ? "http,https" : "https");
        }

        // 2. Non-blocking TCP/TLS (+ native WS upgrade if enabled) via curl_multi.
        if (curl_multi_add_handle(state->multi.get(), e) != CURLM_OK) {
            deliverError(Error{Errc::Internal, "curl_multi_add_handle failed", targetUrl, false});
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
            {
                std::lock_guard lock(state->mutex);
                stopNow = state->stopping;
                stopCancelled = state->stopTokenCancelled;
                shutDown = state->shutdownRequested;
                closeReq = state->closeRequested;
            }
            if (stopNow) {
                if (stopCancelled && !shutDown) {
                    deliverError(nodetool::detail::cancelled());
                }
                return;
            }
            if (closeReq) {
                deliverClose(1006U, "closed before handshake completed");
                return;
            }
            if (handshakeDeadline != Clock::time_point::max() && Clock::now() >= handshakeDeadline) {
                deliverError(Error{Errc::Timeout, "WebSocket handshake timed out", targetUrl, true});
                return;
            }

            int running = 0;
            const CURLMcode mrc = curl_multi_perform(state->multi.get(), &running);
            if (mrc != CURLM_OK) {
                deliverError(Error{Errc::Offline, "curl_multi_perform failed", targetUrl, true});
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

            int pollMs = 50;
            if (handshakeDeadline != Clock::time_point::max()) {
                const auto left =
                    std::chrono::duration_cast<std::chrono::milliseconds>(handshakeDeadline - Clock::now()).count();
                pollMs = std::min(pollMs, static_cast<int>(std::max<long long>(1, left)));
            }
            (void)curl_multi_poll(state->multi.get(), nullptr, 0, pollMs, nullptr);
        }

        if (!connectDone) {
            deliverError(Error{Errc::Offline, "WebSocket connect ended unexpectedly", targetUrl, true});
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
            return;
        }

        curl_socket_t sock = CURL_SOCKET_BAD;
        if (curl_easy_getinfo(e, CURLINFO_ACTIVESOCKET, &sock) != CURLE_OK || sock == CURL_SOCKET_BAD) {
            deliverError(Error{Errc::Offline, "WebSocket active socket unavailable", targetUrl, true});
            return;
        }

        // For CONNECT_ONLY=1 mode, perform the non-blocking RFC 6455 HTTP/1.1 Upgrade
        // handshake over curl_easy_send / curl_easy_recv, keeping trailing bytes for frame parsing.
        std::vector<std::byte> rawRecvBuf;
        std::size_t rawRecvOffset = 0;
        ResponseHead openHead;
        openHead.finalUrl = targetUrl;
        openHead.framed = true;

#if NODETOOL_NET_HAS_NATIVE_CURL_WS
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
            const auto validation = validateUpgradeResponse(openHead, std::nullopt, offeredProtocols);
            if (!validation.ok) {
                deliverError(Error{validation.errc, validation.message, targetUrl, validation.errc == Errc::Offline});
                return;
            }
        } else
#endif
        {
            const auto wsKeyOpt = randomWsKey();
            if (!wsKeyOpt) {
                deliverError(Error{Errc::Internal, "CSPRNG failed generating WebSocket key", targetUrl, false});
                return;
            }
            const std::string& wsKey = *wsKeyOpt;
            const std::string wantAccept = expectedWsAccept(wsKey);

            std::string upgradeReq = "GET " + fallbackParts->requestTarget + " HTTP/1.1\r\n" +
                                     "Host: " + fallbackParts->hostHeader + "\r\n" +
                                     "Upgrade: websocket\r\n" +
                                     "Connection: Upgrade\r\n" +
                                     "Sec-WebSocket-Key: " + wsKey + "\r\n" +
                                     "Sec-WebSocket-Version: 13\r\n";
            for (const auto& h : outgoingHeaders) {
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
                {
                    std::lock_guard lock(state->mutex);
                    stopNow = state->stopping;
                    stopCancelled = state->stopTokenCancelled;
                    shutDown = state->shutdownRequested;
                    closeReq = state->closeRequested;
                }
                if (stopNow) {
                    if (stopCancelled && !shutDown) {
                        deliverError(nodetool::detail::cancelled());
                    }
                    return;
                }
                if (closeReq) {
                    deliverClose(1006U, "closed before handshake completed");
                    return;
                }
                if (handshakeDeadline != Clock::time_point::max() && Clock::now() >= handshakeDeadline) {
                    deliverError(Error{Errc::Timeout, "WebSocket handshake timed out", targetUrl, true});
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
                                             : Error{Errc::Offline, "WebSocket peer closed during handshake",
                                                     targetUrl, true});
                            return;
                        }
                        const std::size_t old = rawRecvBuf.size();
                        if (old + nread > kMaxHandshakeHeaderBytes && headerEnd == std::string::npos) {
                            deliverError(Error{Errc::Corrupt, "WebSocket handshake headers too large", targetUrl, false});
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
            rawRecvOffset = headerEnd + 4U;

            auto lineEnd = headerBlock.find("\r\n");
            const std::string statusLine = trimAscii(headerBlock.substr(0, lineEnd));
            if (!statusLine.starts_with("HTTP/")) {
                deliverError(Error{Errc::Corrupt, "invalid WebSocket handshake response", targetUrl, false});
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

            const auto validation = validateUpgradeResponse(openHead, wantAccept, offeredProtocols);
            if (!validation.ok) {
                deliverError(Error{validation.errc, validation.message, targetUrl, validation.errc == Errc::Offline});
                return;
            }
        }

        if (!isShutdownRequested() && handlers.onOpen) {
            try {
                handlers.onOpen(openHead);
            } catch (const std::exception& ex) {
                deliverError(Error{Errc::Internal, std::string("WebSocket onOpen threw: ") + ex.what(), targetUrl, false});
                return;
            } catch (...) {
                deliverError(Error{Errc::Internal, "WebSocket onOpen threw unknown exception", targetUrl, false});
                return;
            }
        }

        // 3. Active full-duplex WebSocket loop.
        std::deque<OutboundFrame> outbound;
        std::vector<std::byte> assemblingBuf;
        bool assemblingData = false;
        WsFrameKind assemblingKind = WsFrameKind::Text;
#if NODETOOL_NET_HAS_NATIVE_CURL_WS
        std::vector<std::byte> pingBuf;
        std::vector<std::byte> closeBuf;
#endif
        std::array<std::byte, kRecvBufferSize> recvBuf{};

        bool localCloseQueued = false;
        bool localCloseSent = false;
        Clock::time_point localCloseDeadline{};
        std::uint16_t localCloseCode = 1000;
        std::string localCloseReason;

        bool closingAfterReply = false;
        Clock::time_point replyCloseDeadline{};
        std::optional<std::pair<std::uint16_t, std::string>> pendingCloseDelivery;
        std::optional<Error> pendingErrorDelivery;

        const bool pingEnabled = req.pingInterval.has_value() && req.pingInterval->count() > 0;
        Clock::time_point nextPingAt = pingEnabled ? Clock::now() + *req.pingInterval : Clock::time_point::max();

        auto rawRecvAvail = [&]() noexcept -> std::size_t {
            return rawRecvBuf.size() - rawRecvOffset;
        };
        auto compactRawRecvBuf = [&]() {
            if (rawRecvOffset == 0) {
                return;
            }
            if (rawRecvOffset >= rawRecvBuf.size()) {
                rawRecvBuf.clear();
                rawRecvOffset = 0;
                return;
            }
            const std::size_t remaining = rawRecvBuf.size() - rawRecvOffset;
            std::memmove(rawRecvBuf.data(), rawRecvBuf.data() + rawRecvOffset, remaining);
            rawRecvBuf.resize(remaining);
            rawRecvOffset = 0;
        };

        auto releaseQueueAccounting = [&](std::size_t bytes, std::size_t frames) {
            if (bytes == 0 && frames == 0) {
                return;
            }
            std::lock_guard lock(state->mutex);
            state->queuedSendBytes = state->queuedSendBytes >= bytes ? state->queuedSendBytes - bytes : 0;
            state->queuedSendFrames = state->queuedSendFrames >= frames ? state->queuedSendFrames - frames : 0;
        };

        auto deliverPendingTerminal = [&]() noexcept {
            if (pendingErrorDelivery.has_value()) {
                deliverError(std::move(*pendingErrorDelivery));
                pendingErrorDelivery.reset();
            } else if (pendingCloseDelivery.has_value()) {
                deliverClose(pendingCloseDelivery->first, std::move(pendingCloseDelivery->second));
                pendingCloseDelivery.reset();
            }
        };

        // Enqueues a Close frame behind any partially-transmitted outbound frame so we never
        // bypass the outbound queue or corrupt an in-progress frame payload on the wire.
        auto beginQueuedCloseDrain = [&](std::optional<std::uint16_t> closeCode,
                                         std::string_view closeReason,
                                         std::optional<std::pair<std::uint16_t, std::string>> closeTerminal,
                                         std::optional<Error> errorTerminal) {
            pendingCloseDelivery = std::move(closeTerminal);
            pendingErrorDelivery = std::move(errorTerminal);
            closingAfterReply = true;
            replyCloseDeadline = Clock::now() + kCloseHandshakeTimeout;
            {
                std::lock_guard lock(state->mutex);
                state->closed = true;
            }

            const std::size_t keepCount = (!outbound.empty() && outbound.front().offset > 0) ? 1U : 0U;
            std::size_t droppedBytes = 0;
            std::size_t droppedFrames = 0;
            while (outbound.size() > keepCount) {
                droppedBytes += outbound.back().countedBytes;
                if (outbound.back().countedFrame) {
                    ++droppedFrames;
                }
                outbound.pop_back();
            }
            releaseQueueAccounting(droppedBytes, droppedFrames);

            if (!localCloseSent) {
                const bool inFlightIsClose =
                    (keepCount == 1U && outbound.front().kind == OutboundKind::Close);
                if (!inFlightIsClose) {
                    OutboundFrame closeFrame{
                        .kind = OutboundKind::Close,
                        .data = closeCode.has_value() ? encodeClosePayload(*closeCode, closeReason)
                                                      : std::vector<std::byte>{},
                        .offset = 0,
                        .countedBytes = 0,
                        .countedFrame = false,
                        .isLocalClose = false,
                    };
                    outbound.push_back(std::move(closeFrame));
                }
            }
        };

        auto enqueuePongFrame = [&](std::vector<std::byte> payload) -> bool {
            if (closingAfterReply) {
                return false;
            }
            // Coalesce into an already-queued unstarted PONG (RFC 6455 §5.5.3) so a PING
            // flood against a blocked socket cannot grow the outbound queue unboundedly.
            for (auto& existing : outbound) {
                if (existing.kind == OutboundKind::Pong && existing.offset == 0 && !existing.wireEncoded) {
                    const std::size_t newCost = payload.size() + kWsFrameOverheadBytes;
                    const std::size_t oldCost = existing.countedBytes;
                    {
                        std::lock_guard lock(state->mutex);
                        if (newCost > oldCost) {
                            const std::size_t delta = newCost - oldCost;
                            if (delta > state->request.maxSendQueueBytes ||
                                state->queuedSendBytes > state->request.maxSendQueueBytes - delta) {
                                return false;
                            }
                            state->queuedSendBytes += delta;
                        } else {
                            const std::size_t delta = oldCost - newCost;
                            state->queuedSendBytes =
                                state->queuedSendBytes >= delta ? state->queuedSendBytes - delta : 0;
                        }
                    }
                    existing.data = std::move(payload);
                    existing.countedBytes = newCost;
                    return true;
                }
            }

            const std::size_t pongCost = payload.size() + kWsFrameOverheadBytes;
            {
                std::lock_guard lock(state->mutex);
                const std::size_t maxFrames = state->request.maxSendQueueFrames;
                if ((maxFrames > 0 && state->queuedSendFrames >= maxFrames) ||
                    pongCost > state->request.maxSendQueueBytes ||
                    state->queuedSendBytes > state->request.maxSendQueueBytes - pongCost) {
                    return false;
                }
                state->queuedSendBytes += pongCost;
                ++state->queuedSendFrames;
            }

            OutboundFrame pong{
                .kind = OutboundKind::Pong,
                .data = std::move(payload),
                .offset = 0,
                .countedBytes = pongCost,
                .countedFrame = true,
            };
            if (!outbound.empty() && outbound.front().offset > 0) {
                outbound.insert(outbound.begin() + 1, std::move(pong));
            } else {
                outbound.push_front(std::move(pong));
            }
            return true;
        };

        auto invokeOnMessage = [&](WsMessage msg) noexcept -> bool {
            if (isShutdownRequested() || !handlers.onMessage) {
                return true;
            }
            try {
                handlers.onMessage(std::move(msg));
                return true;
            } catch (const std::exception& ex) {
                deliverExceptionError("WebSocket onMessage threw: ", ex.what(), targetUrl);
                return false;
            } catch (...) {
                deliverExceptionError("WebSocket onMessage threw unknown exception", nullptr, targetUrl);
                return false;
            }
        };

        for (;;) {
            bool stopNow = false;
            bool stopCancelled = false;
            bool shutDown = false;
            bool closeReq = false;
            Clock::time_point closeReqAt{};
            {
                std::lock_guard lock(state->mutex);
                stopNow = state->stopping;
                stopCancelled = state->stopTokenCancelled;
                shutDown = state->shutdownRequested;
                closeReq = state->closeRequested;
                if (closeReq && !localCloseQueued) {
                    localCloseCode = state->closeCode;
                    localCloseReason = state->closeReason;
                    closeReqAt = state->closeRequestedAt;
                }
                if (!closingAfterReply) {
                    while (!state->sendQueue.empty()) {
                        outbound.push_back(std::move(state->sendQueue.front()));
                        state->sendQueue.pop_front();
                    }
                }
            }

            if (stopNow) {
                if (stopCancelled && !shutDown) {
                    deliverError(nodetool::detail::cancelled());
                }
                break;
            }

            if (!closingAfterReply && closeReq && !localCloseQueued) {
                localCloseQueued = true;
                localCloseDeadline = closeReqAt + kCloseHandshakeTimeout;
                outbound.push_back(OutboundFrame{
                    .kind = OutboundKind::Close,
                    .data = encodeClosePayload(localCloseCode, localCloseReason),
                    .offset = 0,
                    .countedBytes = 0,
                    .countedFrame = false,
                    .isLocalClose = true,
                });
            }

            if (!closingAfterReply && pingEnabled && !localCloseQueued && Clock::now() >= nextPingAt) {
                const bool pingAlreadyQueued = std::ranges::any_of(outbound, [](const OutboundFrame& f) {
                    return f.kind == OutboundKind::Ping;
                });
                if (!pingAlreadyQueued) {
                    bool allowed = false;
                    {
                        std::lock_guard lock(state->mutex);
                        const std::size_t maxFrames = state->request.maxSendQueueFrames;
                        if ((maxFrames == 0 || state->queuedSendFrames < maxFrames) &&
                            kWsFrameOverheadBytes <= state->request.maxSendQueueBytes &&
                            state->queuedSendBytes <= state->request.maxSendQueueBytes - kWsFrameOverheadBytes) {
                            state->queuedSendBytes += kWsFrameOverheadBytes;
                            ++state->queuedSendFrames;
                            allowed = true;
                        }
                    }
                    if (allowed) {
                        outbound.push_back(OutboundFrame{
                            .kind = OutboundKind::Ping,
                            .countedBytes = kWsFrameOverheadBytes,
                            .countedFrame = true,
                        });
                    }
                }
                nextPingAt = Clock::now() + *req.pingInterval;
            }

            // 3a. Flush outbound frames.
            bool wantWrite = false;
            bool fatalSend = false;
            while (!outbound.empty()) {
                auto& front = outbound.front();
                size_t sent = 0;
                CURLcode rc = CURLE_OK;

#if NODETOOL_NET_HAS_NATIVE_CURL_WS
                if (useNativeCurlWs) {
                    const unsigned int wsFlags = outboundKindToCurlWsFlags(front.kind);
                    const bool isControl = (front.kind == OutboundKind::Ping || front.kind == OutboundKind::Pong ||
                                            front.kind == OutboundKind::Close);
                    const std::size_t remaining = front.data.size() - front.offset;
                    const void* ptr = remaining > 0 ? static_cast<const void*>(front.data.data() + front.offset) : "";
                    if (isControl || front.data.empty()) {
                        rc = curl_ws_send(e, ptr, remaining, &sent, 0, wsFlags);
                    } else {
                        const curl_off_t fragSize =
                            (front.offset == 0) ? static_cast<curl_off_t>(front.data.size()) : 0;
                        rc = curl_ws_send(e, ptr, remaining, &sent, fragSize,
                                          wsFlags | static_cast<unsigned int>(CURLWS_OFFSET));
                    }
                } else
#endif
                {
                    if (!front.wireEncoded) {
                        auto encoded = encodeMaskedClientFrame(front.kind, front.data);
                        if (!encoded) {
                            deliverError(
                                Error{Errc::Internal, "CSPRNG failed generating WebSocket mask", targetUrl, false});
                            fatalSend = true;
                            break;
                        }
                        front.data = std::move(*encoded);
                        front.offset = 0;
                        front.wireEncoded = true;
                    }
                    const std::size_t remaining = front.data.size() - front.offset;
                    rc = curl_easy_send(e, front.data.data() + front.offset, remaining, &sent);
                }

                if (rc == CURLE_AGAIN) {
                    // Account for any partial progress reported alongside CURLE_AGAIN.
                    if (sent > 0) {
                        front.offset += sent;
                        if (front.offset >= front.data.size()) {
                            const std::size_t counted = front.countedBytes;
                            const bool countedFrame = front.countedFrame;
                            const bool wasClose = front.isLocalClose;
                            outbound.pop_front();
                            releaseQueueAccounting(counted, countedFrame ? 1U : 0U);
                            if (wasClose) {
                                localCloseSent = true;
                            }
                        }
                    }
                    wantWrite = true;
                    break;
                }
                if (rc != CURLE_OK) {
                    if (closingAfterReply) {
                        deliverPendingTerminal();
                    } else if (localCloseSent || localCloseQueued) {
                        deliverClose(1006U, "connection closed before peer close frame");
                    } else {
                        deliverError(mapCurlError(rc, errorBuf, targetUrl));
                    }
                    fatalSend = true;
                    break;
                }

                front.offset += sent;
                if (front.offset >= front.data.size()) {
                    const std::size_t counted = front.countedBytes;
                    const bool countedFrame = front.countedFrame;
                    const bool wasClose = front.isLocalClose;
                    outbound.pop_front();
                    releaseQueueAccounting(counted, countedFrame ? 1U : 0U);
                    if (wasClose) {
                        localCloseSent = true;
                    }
                } else if (sent == 0) {
                    wantWrite = true;
                    break;
                }
            }
            if (fatalSend) {
                break;
            }

            if (closingAfterReply) {
                if (outbound.empty() || Clock::now() >= replyCloseDeadline) {
                    deliverPendingTerminal();
                    break;
                }
                int pollMs = 50;
                const auto left =
                    std::chrono::duration_cast<std::chrono::milliseconds>(replyCloseDeadline - Clock::now()).count();
                pollMs = std::min(pollMs, static_cast<int>(std::max<long long>(1, left)));
                curl_waitfd wfd{sock, static_cast<short>(CURL_WAIT_POLLOUT), 0};
                (void)curl_multi_poll(state->multi.get(), &wfd, 1U, pollMs, nullptr);
                continue;
            }

            // 3b. Drain all available inbound frames.
            bool exitLoop = false;
            bool needImmediateFlush = false;

#if NODETOOL_NET_HAS_NATIVE_CURL_WS
            if (useNativeCurlWs) {
                for (;;) {
                    size_t nread = 0;
                    const curl_ws_frame* meta = nullptr;
                    const CURLcode rc = curl_ws_recv(e, recvBuf.data(), recvBuf.size(), &nread, &meta);

                    if (rc == CURLE_AGAIN) {
                        break;
                    }
                    if (rc != CURLE_OK) {
                        if (localCloseSent || localCloseQueued) {
                            deliverClose(1006U, "connection closed before peer close frame");
                        } else {
                            deliverError(mapCurlError(rc, errorBuf, targetUrl));
                        }
                        exitLoop = true;
                        break;
                    }
                    if (meta == nullptr || (nread == 0 && meta->flags == 0 && !assemblingData)) {
                        if (localCloseSent || localCloseQueued) {
                            deliverClose(1006U, "connection closed before peer close frame");
                        } else {
                            deliverError(
                                Error{Errc::Offline, "WebSocket connection closed unexpectedly", targetUrl, true});
                        }
                        exitLoop = true;
                        break;
                    }

                    const auto flags = static_cast<unsigned int>(meta->flags);
                    if ((flags & static_cast<unsigned int>(CURLWS_CLOSE)) != 0U) {
                        const std::uint64_t totalClose =
                            static_cast<std::uint64_t>(closeBuf.size()) + nread +
                            (meta->bytesleft > 0 ? static_cast<std::uint64_t>(meta->bytesleft) : 0U);
                        if (totalClose > kMaxControlFramePayload) {
                            beginQueuedCloseDrain(
                                1002U, "invalid control frame", std::nullopt,
                                Error{Errc::Corrupt, "invalid WebSocket control frame", targetUrl, false});
                            needImmediateFlush = true;
                            break;
                        }
                        if (nread > 0) {
                            const std::size_t old = closeBuf.size();
                            closeBuf.resize(old + nread);
                            std::memcpy(closeBuf.data() + old, recvBuf.data(), nread);
                        }
                        if (meta->bytesleft == 0) {
                            auto decoded = decodeClosePayload(closeBuf);
                            closeBuf.clear();
                            if (!decoded.valid) {
                                beginQueuedCloseDrain(
                                    decoded.errorCloseCode, decoded.errorMessage, std::nullopt,
                                    Error{Errc::Corrupt, decoded.errorMessage, targetUrl, false});
                                needImmediateFlush = true;
                                break;
                            }
                            if (localCloseSent) {
                                deliverClose(decoded.code, std::move(decoded.reason));
                                exitLoop = true;
                            } else {
                                const std::optional<std::uint16_t> replyCode =
                                    decoded.code == 1005U ? std::nullopt : std::optional<std::uint16_t>(decoded.code);
                                beginQueuedCloseDrain(
                                    replyCode, {}, std::make_pair(decoded.code, std::move(decoded.reason)),
                                    std::nullopt);
                                needImmediateFlush = true;
                            }
                            break;
                        }
                        continue;
                    }

                    if ((flags & static_cast<unsigned int>(CURLWS_PING)) != 0U) {
                        const std::uint64_t totalPing =
                            static_cast<std::uint64_t>(pingBuf.size()) + nread +
                            (meta->bytesleft > 0 ? static_cast<std::uint64_t>(meta->bytesleft) : 0U);
                        if (totalPing > kMaxControlFramePayload) {
                            beginQueuedCloseDrain(
                                1002U, "invalid control frame", std::nullopt,
                                Error{Errc::Corrupt, "invalid WebSocket control frame", targetUrl, false});
                            needImmediateFlush = true;
                            break;
                        }
                        if (nread > 0) {
                            const std::size_t old = pingBuf.size();
                            pingBuf.resize(old + nread);
                            std::memcpy(pingBuf.data() + old, recvBuf.data(), nread);
                        }
                        if (meta->bytesleft == 0) {
                            if (enqueuePongFrame(std::move(pingBuf))) {
                                needImmediateFlush = true;
                            }
                            pingBuf.clear();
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
                        beginQueuedCloseDrain(
                            1009U, "message too big", std::nullopt,
                            Error{Errc::Corrupt, "WebSocket message exceeds maxMessageBytes", targetUrl, false});
                        needImmediateFlush = true;
                        break;
                    }

                    if (nread > 0) {
                        const std::size_t old = assemblingBuf.size();
                        assemblingBuf.resize(old + nread);
                        std::memcpy(assemblingBuf.data() + old, recvBuf.data(), nread);
                    }

                    if (meta->bytesleft == 0 && (flags & static_cast<unsigned int>(CURLWS_CONT)) == 0U) {
                        if (assemblingKind == WsFrameKind::Text && !isValidUtf8(assemblingBuf)) {
                            assemblingData = false;
                            assemblingBuf.clear();
                            beginQueuedCloseDrain(
                                1007U, "invalid UTF-8", std::nullopt,
                                Error{Errc::Corrupt, "invalid UTF-8 in WebSocket text message", targetUrl, false});
                            needImmediateFlush = true;
                            break;
                        }
                        WsMessage msg;
                        msg.kind = assemblingKind;
                        msg.payload = Bytes(std::move(assemblingBuf));
                        assemblingData = false;
                        assemblingBuf.clear();

                        if (!invokeOnMessage(std::move(msg))) {
                            exitLoop = true;
                            break;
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
            } else
#endif
            {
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
                    if (rawRecvOffset > 0 && rawRecvOffset >= rawRecvBuf.size() / 2U) {
                        compactRawRecvBuf();
                    }
                    const std::size_t old = rawRecvBuf.size();
                    rawRecvBuf.resize(old + nread);
                    std::memcpy(rawRecvBuf.data() + old, recvBuf.data(), nread);
                    // Avoid unbounded buffering when frames are oversized before decoding.
                    if (rawRecvAvail() > req.maxMessageBytes + 128U) {
                        break;
                    }
                }

                // Decode every complete RFC 6455 frame currently in rawRecvBuf[rawRecvOffset..].
                while (!exitLoop && !closingAfterReply && rawRecvAvail() >= 2U) {
                    const std::byte* framePtr = rawRecvBuf.data() + rawRecvOffset;
                    const std::size_t avail = rawRecvAvail();
                    const auto b0 = std::to_integer<std::uint8_t>(framePtr[0]);
                    const auto b1 = std::to_integer<std::uint8_t>(framePtr[1]);
                    const bool fin = (b0 & 0x80U) != 0;
                    const std::uint8_t rsv = static_cast<std::uint8_t>(b0 & 0x70U);
                    const std::uint8_t opcode = static_cast<std::uint8_t>(b0 & 0x0FU);
                    const bool masked = (b1 & 0x80U) != 0;
                    std::uint64_t payloadLen = static_cast<std::uint64_t>(b1 & 0x7FU);
                    std::size_t headerLen = 2U;

                    // RFC 6455 §5.1 / §5.2: server frames MUST NOT be masked, and RSV bits
                    // MUST be 0 when no extensions were negotiated.
                    if (rsv != 0U) {
                        beginQueuedCloseDrain(
                            1002U, "nonzero RSV bits", std::nullopt,
                            Error{Errc::Corrupt, "WebSocket server frame has nonzero RSV bits", targetUrl, false});
                        needImmediateFlush = true;
                        break;
                    }
                    if (masked) {
                        beginQueuedCloseDrain(
                            1002U, "masked server frame", std::nullopt,
                            Error{Errc::Corrupt, "WebSocket server frame must not be masked", targetUrl, false});
                        needImmediateFlush = true;
                        break;
                    }

                    if (payloadLen == 126U) {
                        if (avail < headerLen + 2U) {
                            break;
                        }
                        payloadLen = (static_cast<std::uint64_t>(std::to_integer<std::uint8_t>(framePtr[2])) << 8U) |
                                     std::to_integer<std::uint8_t>(framePtr[3]);
                        headerLen += 2U;
                    } else if (payloadLen == 127U) {
                        if (avail < headerLen + 8U) {
                            break;
                        }
                        payloadLen = 0;
                        for (std::size_t i = 0; i < 8U; ++i) {
                            payloadLen =
                                (payloadLen << 8U) | std::to_integer<std::uint8_t>(framePtr[headerLen + i]);
                        }
                        headerLen += 8U;
                        if ((payloadLen & (std::uint64_t{1} << 63U)) != 0U) {
                            beginQueuedCloseDrain(
                                1002U, "invalid 64-bit payload length", std::nullopt,
                                Error{Errc::Corrupt, "invalid WebSocket 64-bit payload length", targetUrl, false});
                            needImmediateFlush = true;
                            break;
                        }
                    }

                    const bool isControl = (opcode >= 0x8U);
                    if (isControl) {
                        if (opcode != 0x8U && opcode != 0x9U && opcode != 0xAU) {
                            beginQueuedCloseDrain(
                                1002U, "reserved control opcode", std::nullopt,
                                Error{Errc::Corrupt, "unsupported WebSocket control opcode", targetUrl, false});
                            needImmediateFlush = true;
                            break;
                        }
                        if (!fin || payloadLen > kMaxControlFramePayload) {
                            beginQueuedCloseDrain(
                                1002U, "invalid control frame", std::nullopt,
                                Error{Errc::Corrupt, "invalid WebSocket control frame", targetUrl, false});
                            needImmediateFlush = true;
                            break;
                        }
                    } else {
                        if (opcode != 0x0U && opcode != 0x1U && opcode != 0x2U) {
                            beginQueuedCloseDrain(
                                1002U, "unsupported opcode", std::nullopt,
                                Error{Errc::Corrupt, "unsupported WebSocket opcode", targetUrl, false});
                            needImmediateFlush = true;
                            break;
                        }
                        if ((opcode == 0x1U || opcode == 0x2U) && assemblingData) {
                            beginQueuedCloseDrain(
                                1002U, "data frame during fragmented message", std::nullopt,
                                Error{Errc::Corrupt, "new WebSocket data frame while fragmented message unfinished",
                                      targetUrl, false});
                            needImmediateFlush = true;
                            break;
                        }
                        if (opcode == 0x0U && !assemblingData) {
                            beginQueuedCloseDrain(
                                1002U, "unexpected continuation frame", std::nullopt,
                                Error{Errc::Corrupt, "unexpected WebSocket continuation frame", targetUrl, false});
                            needImmediateFlush = true;
                            break;
                        }
                        if (payloadLen > req.maxMessageBytes ||
                            static_cast<std::uint64_t>(assemblingBuf.size()) + payloadLen > req.maxMessageBytes) {
                            beginQueuedCloseDrain(
                                1009U, "message too big", std::nullopt,
                                Error{Errc::Corrupt, "WebSocket message exceeds maxMessageBytes", targetUrl, false});
                            needImmediateFlush = true;
                            break;
                        }
                    }

                    if (avail - headerLen < payloadLen) {
                        break;
                    }

                    const auto frameLen = static_cast<std::size_t>(payloadLen);
                    std::vector<std::byte> payload(frameLen);
                    if (frameLen > 0) {
                        std::memcpy(payload.data(), framePtr + headerLen, frameLen);
                    }
                    rawRecvOffset += headerLen + frameLen;

                    if (opcode == 0x8U) {
                        auto decoded = decodeClosePayload(payload);
                        if (!decoded.valid) {
                            beginQueuedCloseDrain(
                                decoded.errorCloseCode, decoded.errorMessage, std::nullopt,
                                Error{Errc::Corrupt, decoded.errorMessage, targetUrl, false});
                            needImmediateFlush = true;
                            break;
                        }
                        if (localCloseSent) {
                            deliverClose(decoded.code, std::move(decoded.reason));
                            exitLoop = true;
                        } else {
                            const std::optional<std::uint16_t> replyCode =
                                decoded.code == 1005U ? std::nullopt : std::optional<std::uint16_t>(decoded.code);
                            beginQueuedCloseDrain(
                                replyCode, {}, std::make_pair(decoded.code, std::move(decoded.reason)), std::nullopt);
                            needImmediateFlush = true;
                        }
                        break;
                    }

                    if (opcode == 0x9U) {
                        if (enqueuePongFrame(std::move(payload))) {
                            needImmediateFlush = true;
                        }
                        continue;
                    }

                    if (opcode == 0xAU) {
                        continue;
                    }

                    if (opcode == 0x1U || opcode == 0x2U) {
                        assemblingKind = (opcode == 0x2U) ? WsFrameKind::Binary : WsFrameKind::Text;
                        assemblingData = true;
                        assemblingBuf.clear();
                    }

                    if (!payload.empty()) {
                        const std::size_t old = assemblingBuf.size();
                        assemblingBuf.resize(old + payload.size());
                        std::memcpy(assemblingBuf.data() + old, payload.data(), payload.size());
                    }

                    if (fin) {
                        if (assemblingKind == WsFrameKind::Text && !isValidUtf8(assemblingBuf)) {
                            assemblingData = false;
                            assemblingBuf.clear();
                            beginQueuedCloseDrain(
                                1007U, "invalid UTF-8", std::nullopt,
                                Error{Errc::Corrupt, "invalid UTF-8 in WebSocket text message", targetUrl, false});
                            needImmediateFlush = true;
                            break;
                        }
                        WsMessage msg;
                        msg.kind = assemblingKind;
                        msg.payload = Bytes(std::move(assemblingBuf));
                        assemblingData = false;
                        assemblingBuf.clear();

                        if (!invokeOnMessage(std::move(msg))) {
                            exitLoop = true;
                            break;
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

                // Compact rawRecvBuf once per batch when cursor consumed at least half or all bytes.
                if (rawRecvOffset == rawRecvBuf.size() || rawRecvOffset >= rawRecvBuf.size() / 2U) {
                    compactRawRecvBuf();
                }

                if (!exitLoop && !closingAfterReply && (recvErr != CURLE_OK || peerEof)) {
                    if (localCloseSent || localCloseQueued) {
                        deliverClose(1006U, "connection closed before peer close frame");
                    } else if (recvErr != CURLE_OK) {
                        deliverError(mapCurlError(recvErr, errorBuf, targetUrl));
                    } else {
                        deliverError(
                            Error{Errc::Offline, "WebSocket connection closed unexpectedly", targetUrl, true});
                    }
                    exitLoop = true;
                }
            }
            if (exitLoop) {
                break;
            }

            if (!closingAfterReply && localCloseQueued && Clock::now() >= localCloseDeadline) {
                deliverClose(1006U, "close handshake timed out");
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
            if (localCloseQueued) {
                const auto left =
                    std::chrono::duration_cast<std::chrono::milliseconds>(localCloseDeadline - now).count();
                pollMs = std::min(pollMs, static_cast<int>(std::max<long long>(1, left)));
            }

            curl_waitfd wfd{
                sock,
                static_cast<short>(CURL_WAIT_POLLIN | (wantWrite ? CURL_WAIT_POLLOUT : 0)),
                0,
            };
            (void)curl_multi_poll(state->multi.get(), &wfd, 1U, pollMs, nullptr);
        }
    } catch (const std::exception& ex) {
        deliverExceptionError("WebSocket worker exception: ", ex.what(), state->request.url);
    } catch (...) {
        deliverExceptionError("WebSocket worker unknown exception", nullptr, state->request.url);
    }
}

Result<void> enqueueOutboundFrame(const std::shared_ptr<detail::WsState>& state,
                                  OutboundKind kind,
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
    if (data.size() > std::numeric_limits<std::size_t>::max() - kWsFrameOverheadBytes) {
        return Error{Errc::Busy, "WebSocket send queue full", {}, true};
    }
    const std::size_t frameCost = data.size() + kWsFrameOverheadBytes;
    const std::size_t maxFrames = state->request.maxSendQueueFrames;
    if ((maxFrames > 0 && state->queuedSendFrames >= maxFrames) ||
        frameCost > state->request.maxSendQueueBytes ||
        state->queuedSendBytes > state->request.maxSendQueueBytes - frameCost) {
        return Error{Errc::Busy, "WebSocket send queue full", {}, true};
    }

    std::vector<std::byte> copy(data.size());
    if (!data.empty()) {
        std::memcpy(copy.data(), data.data(), data.size());
    }
    state->queuedSendBytes += frameCost;
    ++state->queuedSendFrames;
    state->sendQueue.push_back(OutboundFrame{
        .kind = kind,
        .data = std::move(copy),
        .offset = 0,
        .countedBytes = frameCost,
        .countedFrame = true,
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
    return enqueueOutboundFrame(m_state, OutboundKind::Text, span);
}

Result<void> WebSocket::sendBinary(std::span<const std::byte> data) {
    return enqueueOutboundFrame(m_state, OutboundKind::Binary, data);
}

Result<void> WebSocket::sendBinary(const Bytes& data) {
    return enqueueOutboundFrame(m_state, OutboundKind::Binary, data.view());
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
    m_state->closeReason = truncateUtf8ToBytes(reason, kMaxControlFramePayload - 2U);
    m_state->closeRequestedAt = Clock::now();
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
