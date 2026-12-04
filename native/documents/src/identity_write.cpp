#include "identity_write.h"

#include <nodetool/net/egress.h>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#else
#include <unistd.h>
#endif

#include <curl/curl.h>

#include <algorithm>
#include <array>
#include <bit>
#include <cctype>
#include <charconv>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <map>
#include <memory>
#include <mutex>
#include <random>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::documents::server::internal {
namespace {

using Clock = std::chrono::steady_clock;

constexpr std::uint64_t kMaxResponseBytes = std::uint64_t{64} << 20U;

struct CurlMultiDeleter {
    void operator()(CURLM* m) const noexcept {
        if (m != nullptr) curl_multi_cleanup(m);
    }
};

struct CurlEasyDeleter {
    void operator()(CURL* e) const noexcept {
        if (e != nullptr) curl_easy_cleanup(e);
    }
};

struct CurlSlistDeleter {
    void operator()(curl_slist* l) const noexcept {
        if (l != nullptr) curl_slist_free_all(l);
    }
};

using CurlMultiPtr = std::unique_ptr<CURLM, CurlMultiDeleter>;
using CurlEasyPtr = std::unique_ptr<CURL, CurlEasyDeleter>;
using CurlSlistPtr = std::unique_ptr<curl_slist, CurlSlistDeleter>;

// RAII attachment of one CURL easy handle to one CURLM multi handle. Calling thread only.
class MultiAttachment {
public:
    MultiAttachment(CURLM* multi, CURL* easy) noexcept : m_multi(multi), m_easy(easy) {}
    ~MultiAttachment() {
        if (m_multi != nullptr && m_easy != nullptr) {
            (void)curl_multi_remove_handle(m_multi, m_easy);
        }
    }
    MultiAttachment(const MultiAttachment&) = delete;
    MultiAttachment& operator=(const MultiAttachment&) = delete;

private:
    CURLM* m_multi = nullptr;
    CURL* m_easy = nullptr;
};

void ensureCurlGlobalInit() {
    static std::once_flag initFlag;
    static CURLcode initResult = CURLE_OK;
    std::call_once(initFlag, [] { initResult = curl_global_init(CURL_GLOBAL_DEFAULT); });
    if (initResult != CURLE_OK) {
        throw std::runtime_error("curl_global_init failed");
    }
}

constexpr std::array<std::uint32_t, 64> kSha256RoundConstants = {
    0x428a2f98U, 0x71374491U, 0xb5c0fbcfU, 0xe9b5dba5U, 0x3956c25bU, 0x59f111f1U, 0x923f82a4U, 0xab1c5ed5U,
    0xd807aa98U, 0x12835b01U, 0x243185beU, 0x550c7dc3U, 0x72be5d74U, 0x80deb1feU, 0x9bdc06a7U, 0xc19bf174U,
    0xe49b69c1U, 0xefbe4786U, 0x0fc19dc6U, 0x240ca1ccU, 0x2de92c6fU, 0x4a7484aaU, 0x5cb0a9dcU, 0x76f988daU,
    0x983e5152U, 0xa831c66dU, 0xb00327c8U, 0xbf597fc7U, 0xc6e00bf3U, 0xd5a79147U, 0x06ca6351U, 0x14292967U,
    0x27b70a85U, 0x2e1b2138U, 0x4d2c6dfcU, 0x53380d13U, 0x650a7354U, 0x766a0abbU, 0x81c2c92eU, 0x92722c85U,
    0xa2bfe8a1U, 0xa81a664bU, 0xc24b8b70U, 0xc76c51a3U, 0xd192e819U, 0xd6990624U, 0xf40e3585U, 0x106aa070U,
    0x19a4c116U, 0x1e376c08U, 0x2748774cU, 0x34b0bcb5U, 0x391c0cb3U, 0x4ed8aa4aU, 0x5b9cca4fU, 0x682e6ff3U,
    0x748f82eeU, 0x78a5636fU, 0x84c87814U, 0x8cc70208U, 0x90befffaU, 0xa4506cebU, 0xbef9a3f7U, 0xc67178f2U,
};

// FIPS 180-4 SHA-256 over a sequence of byte chunks. Pure, thread-safe.
std::array<std::uint8_t, 32> sha256(std::span<const std::uint8_t> partA,
                                    std::span<const std::uint8_t> partB = {}) {
    std::array<std::uint32_t, 8> state = {
        0x6a09e667U, 0xbb67ae85U, 0x3c6ef372U, 0xa54ff53aU,
        0x510e527fU, 0x9b05688cU, 0x1f83d9abU, 0x5be0cd19U,
    };

    auto compress = [&state](const std::uint8_t* block) noexcept {
        std::array<std::uint32_t, 64> w{};
        for (std::size_t i = 0; i < 16; ++i) {
            w[i] = (static_cast<std::uint32_t>(block[i * 4U]) << 24U) |
                   (static_cast<std::uint32_t>(block[i * 4U + 1U]) << 16U) |
                   (static_cast<std::uint32_t>(block[i * 4U + 2U]) << 8U) |
                   static_cast<std::uint32_t>(block[i * 4U + 3U]);
        }
        for (std::size_t i = 16; i < 64; ++i) {
            const std::uint32_t s0 = std::rotr(w[i - 15], 7) ^ std::rotr(w[i - 15], 18) ^ (w[i - 15] >> 3U);
            const std::uint32_t s1 = std::rotr(w[i - 2], 17) ^ std::rotr(w[i - 2], 19) ^ (w[i - 2] >> 10U);
            w[i] = w[i - 16] + s0 + w[i - 7] + s1;
        }
        std::uint32_t a = state[0];
        std::uint32_t b = state[1];
        std::uint32_t c = state[2];
        std::uint32_t d = state[3];
        std::uint32_t e = state[4];
        std::uint32_t f = state[5];
        std::uint32_t g = state[6];
        std::uint32_t h = state[7];
        for (std::size_t i = 0; i < 64; ++i) {
            const std::uint32_t s1 = std::rotr(e, 6) ^ std::rotr(e, 11) ^ std::rotr(e, 25);
            const std::uint32_t ch = (e & f) ^ ((~e) & g);
            const std::uint32_t temp1 = h + s1 + ch + kSha256RoundConstants[i] + w[i];
            const std::uint32_t s0 = std::rotr(a, 2) ^ std::rotr(a, 13) ^ std::rotr(a, 22);
            const std::uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
            const std::uint32_t temp2 = s0 + maj;
            h = g;
            g = f;
            f = e;
            e = d + temp1;
            d = c;
            c = b;
            b = a;
            a = temp1 + temp2;
        }
        state[0] += a;
        state[1] += b;
        state[2] += c;
        state[3] += d;
        state[4] += e;
        state[5] += f;
        state[6] += g;
        state[7] += h;
    };

    std::array<std::uint8_t, 64> buf{};
    std::size_t bufLen = 0;
    std::uint64_t totalBytes = 0;

    auto feed = [&](std::span<const std::uint8_t> data) noexcept {
        totalBytes += data.size();
        std::size_t offset = 0;
        if (bufLen > 0) {
            const std::size_t take = std::min(64 - bufLen, data.size());
            std::memcpy(buf.data() + bufLen, data.data(), take);
            bufLen += take;
            offset += take;
            if (bufLen == 64) {
                compress(buf.data());
                bufLen = 0;
            }
        }
        while (offset + 64 <= data.size()) {
            compress(data.data() + offset);
            offset += 64;
        }
        if (offset < data.size()) {
            bufLen = data.size() - offset;
            std::memcpy(buf.data(), data.data() + offset, bufLen);
        }
    };

    feed(partA);
    feed(partB);

    buf[bufLen++] = 0x80U;
    if (bufLen > 56) {
        std::memset(buf.data() + bufLen, 0, 64 - bufLen);
        compress(buf.data());
        bufLen = 0;
    }
    std::memset(buf.data() + bufLen, 0, 56 - bufLen);
    const std::uint64_t bitLen = totalBytes * 8U;
    for (unsigned i = 0; i < 8U; ++i) {
        buf[56 + static_cast<std::size_t>(i)] = static_cast<std::uint8_t>((bitLen >> (56U - i * 8U)) & 0xffU);
    }
    compress(buf.data());

    std::array<std::uint8_t, 32> digest{};
    for (std::size_t i = 0; i < 8; ++i) {
        digest[i * 4U] = static_cast<std::uint8_t>((state[i] >> 24U) & 0xffU);
        digest[i * 4U + 1U] = static_cast<std::uint8_t>((state[i] >> 16U) & 0xffU);
        digest[i * 4U + 2U] = static_cast<std::uint8_t>((state[i] >> 8U) & 0xffU);
        digest[i * 4U + 3U] = static_cast<std::uint8_t>(state[i] & 0xffU);
    }
    return digest;
}

std::string toLowerAscii(std::string_view s) {
    std::string out(s);
    std::ranges::transform(out, out.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return out;
}

std::string_view trimAscii(std::string_view s) noexcept {
    while (!s.empty() && (s.front() == ' ' || s.front() == '\t' || s.front() == '\r' || s.front() == '\n')) {
        s.remove_prefix(1);
    }
    while (!s.empty() && (s.back() == ' ' || s.back() == '\t' || s.back() == '\r' || s.back() == '\n')) {
        s.remove_suffix(1);
    }
    return s;
}

bool hasHeaderLineBreak(std::string_view s) noexcept {
    return std::ranges::any_of(s, [](char c) { return c == '\r' || c == '\n' || c == '\0'; });
}

bool containsCloseToken(std::string_view headerVal) {
    while (!headerVal.empty()) {
        const auto comma = headerVal.find(',');
        const auto token = trimAscii(headerVal.substr(0, comma));
        if (toLowerAscii(token) == "close") return true;
        if (comma == std::string_view::npos) break;
        headerVal.remove_prefix(comma + 1);
    }
    return false;
}

bool isCredentialHeader(std::string_view lowerName) noexcept {
    return nodetool::net::isAuthHeaderName(lowerName) || lowerName == "authorization" ||
           lowerName == "proxy-authorization" || lowerName == "cookie";
}

std::string randomNonceHex() {
    std::random_device rd;
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out;
    out.reserve(64);
    for (int i = 0; i < 8; ++i) {
        const std::uint32_t value = rd();
        for (int shift = 28; shift >= 0; shift -= 4) {
            out.push_back(kHex[(value >> static_cast<unsigned>(shift)) & 0xfU]);
        }
    }
    return out;
}

// Single-thread transfer accumulator owned by identityRequest on the calling Work thread.
struct TransferBuffer {
    int status = 0;
    std::map<std::string, std::string> lowerHeaders;
    bool sawContentLength = false;
    bool sawChunked = false;
    bool connectionClose = false;
    bool sizeExceeded = false;
    std::string body;

    bool isFramed(bool isHead) const noexcept {
        return isHead || (status >= 100 && status < 200) || status == 204 || status == 304 || sawContentLength ||
               sawChunked;
    }
};

// Single-thread socket observer owned by identityRequest (must outlive CURLM).
struct SocketTracker {
    bool socketClosed = false;
    bool newSocketRejected = false;
};

int onCloseSocket(void* clientp, curl_socket_t item) noexcept {
    if (clientp != nullptr) {
        static_cast<SocketTracker*>(clientp)->socketClosed = true;
    }
#ifdef _WIN32
    (void)::closesocket(item);
#else
    (void)::close(item);
#endif
    return 0;
}

curl_socket_t rejectNewSocket(void* clientp, curlsocktype /*purpose*/, struct curl_sockaddr* /*address*/) noexcept {
    if (clientp != nullptr) {
        static_cast<SocketTracker*>(clientp)->newSocketRejected = true;
    }
    return CURL_SOCKET_BAD;
}

std::size_t onHeader(char* buffer, std::size_t size, std::size_t nitems, void* userdata) {
    const std::size_t total = size * nitems;
    auto* out = static_cast<TransferBuffer*>(userdata);
    if (out == nullptr) return 0;
    const std::string_view line = trimAscii(std::string_view(buffer, total));
    if (line.empty()) return total;

    if (line.starts_with("HTTP/")) {
        out->status = 0;
        out->lowerHeaders.clear();
        out->sawContentLength = false;
        out->sawChunked = false;
        out->connectionClose = false;
        const auto sp1 = line.find(' ');
        if (sp1 != std::string_view::npos) {
            const auto rest = trimAscii(line.substr(sp1 + 1));
            int parsed = 0;
            const auto rc = std::from_chars(rest.data(), rest.data() + rest.size(), parsed);
            if (rc.ec == std::errc{}) out->status = parsed;
        }
        return total;
    }

    const auto colon = line.find(':');
    if (colon != std::string_view::npos) {
        const std::string name = toLowerAscii(trimAscii(line.substr(0, colon)));
        const std::string value(trimAscii(line.substr(colon + 1)));
        if (!name.empty()) {
            if (const auto it = out->lowerHeaders.find(name); it != out->lowerHeaders.end()) {
                it->second += ", ";
                it->second += value;
            } else {
                out->lowerHeaders.emplace(name, value);
            }
            if (name == "content-length") {
                out->sawContentLength = true;
            } else if (name == "transfer-encoding") {
                if (toLowerAscii(value).find("chunked") != std::string::npos) {
                    out->sawChunked = true;
                }
            } else if (name == "connection") {
                if (containsCloseToken(value)) {
                    out->connectionClose = true;
                }
            }
        }
    }
    return total;
}

std::size_t onWrite(char* ptr, std::size_t size, std::size_t nmemb, void* userdata) {
    const std::size_t total = size * nmemb;
    auto* out = static_cast<TransferBuffer*>(userdata);
    if (out == nullptr) return 0;
    if (out->body.size() + total > kMaxResponseBytes) {
        out->sizeExceeded = true;
        return 0;
    }
    out->body.append(ptr, total);
    return total;
}

Result<void> runSingleTransfer(CURLM* multi, CURL* easy, const TransferBuffer& buf,
                               const std::stop_token& stop, Clock::time_point deadline) {
    if (stop.stop_requested()) {
        return Error{Errc::Cancelled, "server request cancelled", {}};
    }
    if (curl_multi_add_handle(multi, easy) != CURLM_OK) {
        return Error{Errc::Internal, "curl_multi_add_handle failed", {}};
    }
    const MultiAttachment attached(multi, easy);
    const std::stop_callback wakeOnStop(stop, [multi] { (void)curl_multi_wakeup(multi); });

    bool done = false;
    CURLcode result = CURLE_OK;
    for (;;) {
        if (stop.stop_requested()) {
            return Error{Errc::Cancelled, "server request cancelled", {}};
        }
        if (deadline != Clock::time_point::max() && Clock::now() >= deadline) {
            return Error{Errc::Timeout, "server request timed out", {}, true};
        }

        int running = 0;
        const CURLMcode mrc = curl_multi_perform(multi, &running);
        if (mrc != CURLM_OK) {
            return Error{Errc::Offline, "curl_multi_perform failed", {}, true};
        }

        int msgsLeft = 0;
        while (CURLMsg* msg = curl_multi_info_read(multi, &msgsLeft)) {
            if (msg->msg == CURLMSG_DONE && msg->easy_handle == easy) {
                done = true;
                result = msg->data.result;
            }
        }
        if (done || running == 0) break;

        int pollMs = 50;
        if (deadline != Clock::time_point::max()) {
            const auto leftMs = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - Clock::now()).count();
            if (leftMs <= 0) {
                return Error{Errc::Timeout, "server request timed out", {}, true};
            }
            pollMs = static_cast<int>(std::min<long long>(50, leftMs));
        }
        (void)curl_multi_poll(multi, nullptr, 0, pollMs, nullptr);
    }

    if (stop.stop_requested()) {
        return Error{Errc::Cancelled, "server request cancelled", {}};
    }
    if (!done) {
        return Error{Errc::Offline, "server transfer ended unexpectedly", {}, true};
    }
    if (result == CURLE_OK) {
        return {};
    }
    if (result == CURLE_OPERATION_TIMEDOUT) {
        return Error{Errc::Timeout, "server request timed out", {}, true};
    }
    if (buf.sizeExceeded) {
        return Error{Errc::Corrupt, "server response exceeded size limit", {}};
    }
    return Error{Errc::Offline, std::string("server request failed: ") + curl_easy_strerror(result), {}, true};
}

} // namespace

std::string hmacSha256Hex(std::string_view key, std::string_view message) {
    std::array<std::uint8_t, 64> keyBlock{};
    const auto keySpan = std::span<const std::uint8_t>(
        reinterpret_cast<const std::uint8_t*>(key.data()), key.size());  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): raw key bytes
    if (keySpan.size() > keyBlock.size()) {
        const auto hashed = sha256(keySpan);
        std::memcpy(keyBlock.data(), hashed.data(), hashed.size());
    } else if (!keySpan.empty()) {
        std::memcpy(keyBlock.data(), keySpan.data(), keySpan.size());
    }

    std::array<std::uint8_t, 64> innerPad{};
    std::array<std::uint8_t, 64> outerPad{};
    for (std::size_t i = 0; i < 64; ++i) {
        innerPad[i] = static_cast<std::uint8_t>(keyBlock[i] ^ 0x36U);
        outerPad[i] = static_cast<std::uint8_t>(keyBlock[i] ^ 0x5cU);
    }

    const auto msgSpan = std::span<const std::uint8_t>(
        reinterpret_cast<const std::uint8_t*>(message.data()), message.size());  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): raw message bytes
    const auto innerDigest = sha256(innerPad, msgSpan);
    const auto mac = sha256(outerPad, innerDigest);

    static constexpr char kHex[] = "0123456789abcdef";
    std::string hex;
    hex.reserve(64);
    for (const std::uint8_t byte : mac) {
        const unsigned v = byte;
        hex.push_back(kHex[(v >> 4U) & 0xfU]);
        hex.push_back(kHex[v & 0xfU]);
    }
    return hex;
}

Result<Response> identityRequest(const Request& request, const std::string& expectedInstance,
                                 int timeoutMs, std::stop_token stop) {
    const std::string origin = nodetool::net::originOf(request.url);
    if (origin.empty() || (!origin.starts_with("http://") && !origin.starts_with("https://"))) {
        return Error{Errc::Offline, "unsupported server scheme", {}, true};
    }
    for (const auto& [name, value] : request.headers) {
        if (hasHeaderLineBreak(name) || hasHeaderLineBreak(value)) {
            return Error{Errc::Offline, "invalid request header", {}, true};
        }
    }
    if (stop.stop_requested()) {
        return Error{Errc::Cancelled, "server request cancelled", {}};
    }

    const std::string readyUrl = nodetool::net::resolveRedirectUrl(request.url, "/ready");
    if (readyUrl.empty()) {
        return Error{Errc::Offline, "unsupported server scheme", {}, true};
    }

    ensureCurlGlobalInit();

    const auto deadline =
        timeoutMs > 0 ? Clock::now() + std::chrono::milliseconds(timeoutMs) : Clock::time_point::max();
    auto remainingMs = [&]() -> long {
        if (timeoutMs <= 0) return 0;
        const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - Clock::now()).count();
        return static_cast<long>(std::max<long long>(1, left));
    };

    // SocketTracker MUST outlive `multi`, because curl_multi_cleanup closes any
    // cached connection via CURLOPT_CLOSESOCKETFUNCTION referencing `tracker`.
    SocketTracker tracker;
    CurlMultiPtr multi(curl_multi_init());
    if (!multi) {
        return Error{Errc::Internal, "curl_multi_init failed", {}};
    }

    // --- Hop 1: GET /ready with HMAC challenge (NEVER sends auth credentials) ---
    const std::string challenge = randomNonceHex();
    TransferBuffer readyBuf;
    {
        CurlEasyPtr readyEasy(curl_easy_init());
        if (!readyEasy) {
            return Error{Errc::Internal, "curl_easy_init failed", {}};
        }

        curl_slist* rawHeaders = nullptr;
        rawHeaders = curl_slist_append(rawHeaders, "Expect:");
        for (const auto& [name, value] : request.headers) {
            const std::string lower = toLowerAscii(name);
            if (isCredentialHeader(lower) || lower == "content-type" || lower == "connection" ||
                lower == "content-length" || lower == "transfer-encoding" || lower == "expect" || lower == "host") {
                continue;
            }
            const std::string line = value.empty() ? name + ";" : name + ": " + value;
            rawHeaders = curl_slist_append(rawHeaders, line.c_str());
        }
        const std::string nonceHeader = "x-nodetool-instance-nonce: " + challenge;
        rawHeaders = curl_slist_append(rawHeaders, nonceHeader.c_str());
        rawHeaders = curl_slist_append(rawHeaders, "Connection: keep-alive");
        const CurlSlistPtr readyHeaders(rawHeaders);

        CURL* e = readyEasy.get();
        curl_easy_setopt(e, CURLOPT_URL, readyUrl.c_str());
        curl_easy_setopt(e, CURLOPT_HTTPGET, 1L);
        curl_easy_setopt(e, CURLOPT_HTTP_VERSION, CURL_HTTP_VERSION_1_1);
        curl_easy_setopt(e, CURLOPT_NOSIGNAL, 1L);
        curl_easy_setopt(e, CURLOPT_FOLLOWLOCATION, 0L);
        curl_easy_setopt(e, CURLOPT_PROXY, "");
        curl_easy_setopt(e, CURLOPT_PROTOCOLS_STR, "http,https");
        curl_easy_setopt(e, CURLOPT_FORBID_REUSE, 0L);
        curl_easy_setopt(e, CURLOPT_HTTPHEADER, readyHeaders.get());
        curl_easy_setopt(e, CURLOPT_HEADERFUNCTION, &onHeader);
        curl_easy_setopt(e, CURLOPT_HEADERDATA, &readyBuf);
        curl_easy_setopt(e, CURLOPT_WRITEFUNCTION, &onWrite);
        curl_easy_setopt(e, CURLOPT_WRITEDATA, &readyBuf);
        curl_easy_setopt(e, CURLOPT_CLOSESOCKETFUNCTION, &onCloseSocket);
        curl_easy_setopt(e, CURLOPT_CLOSESOCKETDATA, &tracker);
        if (timeoutMs > 0) {
            const long ms = remainingMs();
            curl_easy_setopt(e, CURLOPT_CONNECTTIMEOUT_MS, ms);
            curl_easy_setopt(e, CURLOPT_TIMEOUT_MS, ms);
        }

        auto readyRes = runSingleTransfer(multi.get(), e, readyBuf, stop, deadline);
        if (!readyRes) return readyRes.error();
    }

    if (readyBuf.status >= 300 && readyBuf.status < 400) {
        return Error{Errc::Offline, "refusing an identity redirect", {}, true};
    }

    const std::string expectedProof = hmacSha256Hex(expectedInstance, challenge);
    std::string_view actualProof;
    if (const auto it = readyBuf.lowerHeaders.find("x-nodetool-instance-proof"); it != readyBuf.lowerHeaders.end()) {
        actualProof = trimAscii(it->second);
    }
    unsigned int difference = static_cast<unsigned int>(actualProof.size() ^ expectedProof.size());
    for (std::size_t i = 0; i < expectedProof.size(); ++i) {
        const unsigned int lhs = static_cast<unsigned char>(expectedProof[i]);
        const unsigned int rhs = static_cast<unsigned char>(i < actualProof.size() ? actualProof[i] : 0);
        difference |= (lhs ^ rhs);
    }
    if (difference != 0 || readyBuf.status < 200 || readyBuf.status >= 300) {
        return Error{Errc::WrongServer, "refusing request: not the expected server instance", {}};
    }
    if (!readyBuf.isFramed(false)) {
        return Error{Errc::Offline, "identity answer has no HTTP framing", {}, true};
    }
    if (readyBuf.connectionClose || tracker.socketClosed) {
        return Error{Errc::Offline, "server connection closed before request", {}, true};
    }
    if (stop.stop_requested()) {
        return Error{Errc::Cancelled, "server request cancelled", {}};
    }
    if (timeoutMs > 0 && Clock::now() >= deadline) {
        return Error{Errc::Timeout, "server request timed out", {}, true};
    }

    // --- Hop 2: Authenticated POST/GET/HEAD pinned strictly to the proved keep-alive socket ---
    TransferBuffer reqBuf;
    long numConnects = 0;
    {
        CurlEasyPtr reqEasy(curl_easy_init());
        if (!reqEasy) {
            return Error{Errc::Internal, "curl_easy_init failed", {}};
        }

        bool hasContentType = false;
        curl_slist* rawHeaders = nullptr;
        rawHeaders = curl_slist_append(rawHeaders, "Expect:");
        for (const auto& [name, value] : request.headers) {
            const std::string lower = toLowerAscii(name);
            if (lower == "connection" || lower == "expect") continue;
            if (lower == "content-type") hasContentType = true;
            const std::string line = value.empty() ? name + ";" : name + ": " + value;
            rawHeaders = curl_slist_append(rawHeaders, line.c_str());
        }
        if (request.post && !hasContentType) {
            rawHeaders = curl_slist_append(rawHeaders, "Content-Type: application/json");
        }
        rawHeaders = curl_slist_append(rawHeaders, "Connection: close");
        const CurlSlistPtr reqHeaders(rawHeaders);

        CURL* e = reqEasy.get();
        curl_easy_setopt(e, CURLOPT_URL, request.url.c_str());
        curl_easy_setopt(e, CURLOPT_HTTP_VERSION, CURL_HTTP_VERSION_1_1);
        curl_easy_setopt(e, CURLOPT_NOSIGNAL, 1L);
        curl_easy_setopt(e, CURLOPT_FOLLOWLOCATION, 0L);
        curl_easy_setopt(e, CURLOPT_PROXY, "");
        curl_easy_setopt(e, CURLOPT_PROTOCOLS_STR, "http,https");
        curl_easy_setopt(e, CURLOPT_FRESH_CONNECT, 0L);
        curl_easy_setopt(e, CURLOPT_FORBID_REUSE, 1L);
        // Reject any attempt by libcurl to open a replacement socket if the proved keep-alive
        // socket closed between /ready and this request.
        curl_easy_setopt(e, CURLOPT_OPENSOCKETFUNCTION, &rejectNewSocket);
        curl_easy_setopt(e, CURLOPT_OPENSOCKETDATA, &tracker);
        curl_easy_setopt(e, CURLOPT_HTTPHEADER, reqHeaders.get());
        curl_easy_setopt(e, CURLOPT_HEADERFUNCTION, &onHeader);
        curl_easy_setopt(e, CURLOPT_HEADERDATA, &reqBuf);
        curl_easy_setopt(e, CURLOPT_WRITEFUNCTION, &onWrite);
        curl_easy_setopt(e, CURLOPT_WRITEDATA, &reqBuf);
        if (timeoutMs > 0) {
            const long ms = remainingMs();
            curl_easy_setopt(e, CURLOPT_CONNECTTIMEOUT_MS, ms);
            curl_easy_setopt(e, CURLOPT_TIMEOUT_MS, ms);
        }

        if (request.post) {
            curl_easy_setopt(e, CURLOPT_POST, 1L);
            curl_easy_setopt(e, CURLOPT_POSTFIELDS, request.body.empty() ? "" : request.body.data());
            curl_easy_setopt(e, CURLOPT_POSTFIELDSIZE_LARGE, static_cast<curl_off_t>(request.body.size()));
        } else if (request.head) {
            curl_easy_setopt(e, CURLOPT_NOBODY, 1L);
        } else {
            curl_easy_setopt(e, CURLOPT_HTTPGET, 1L);
        }

        auto hop2Res = runSingleTransfer(multi.get(), e, reqBuf, stop, deadline);
        if (!hop2Res) {
            if (tracker.newSocketRejected) {
                return Error{Errc::Offline, "server connection closed before request", {}, true};
            }
            return hop2Res.error();
        }
        (void)curl_easy_getinfo(e, CURLINFO_NUM_CONNECTS, &numConnects);
    }

    if (numConnects > 0 || tracker.newSocketRejected) {
        return Error{Errc::Offline, "refusing request over newly opened connection", {}, true};
    }

    Response response;
    response.status = reqBuf.status;
    response.headers = std::move(reqBuf.lowerHeaders);
    response.body = std::move(reqBuf.body);
    response.framed = reqBuf.isFramed(request.head);
    return response;
}

} // namespace nodetool::documents::server::internal
