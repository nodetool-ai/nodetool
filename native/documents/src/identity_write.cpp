#include "identity_write.h"

#include <nodetool/net/client.h>
#include <nodetool/net/egress.h>

#include <algorithm>
#include <array>
#include <bit>
#include <cctype>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <memory>
#include <mutex>
#include <optional>
#include <random>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::documents::server::internal {
namespace {

constexpr std::uint64_t kMaxResponseBytes = std::uint64_t{64} << 20U;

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

bool hasHeaderLineBreak(std::string_view s) noexcept {
    return std::ranges::any_of(s, [](char c) { return c == '\r' || c == '\n' || c == '\0'; });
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

Bytes bytesFromString(std::string_view text) {
    std::vector<std::byte> out(text.size());
    if (!text.empty()) {
        std::memcpy(out.data(), text.data(), text.size());
    }
    return Bytes(std::move(out));
}

// Synchronously waits for one nodetool::net::Client::send call.
// Uses Op::forward + condition_variable instead of Op::wait() because
// identityWrite runs on a HostLane thread where ThreadRole != Worker.
Result<nodetool::net::Response> sendSync(nodetool::net::Client& client,
                                         nodetool::net::Request request,
                                         std::stop_token stop) {
    // Thread-safe one-shot handoff between net worker thread and calling Work thread.
    struct SyncSlot {
        std::mutex mutex;
        std::condition_variable cv;
        std::optional<Result<nodetool::net::Response>> value; // guarded by mutex
    };
    auto slot = std::make_shared<SyncSlot>();
    (void)client.send(std::move(request), std::move(stop))
        .forward([slot](Result<nodetool::net::Response> result) {
            {
                std::lock_guard lock(slot->mutex);
                slot->value.emplace(std::move(result));
            }
            slot->cv.notify_one();
        });
    std::unique_lock lock(slot->mutex);
    slot->cv.wait(lock, [&] { return slot->value.has_value(); });
    if (!slot->value.has_value()) {
        return Error{Errc::Internal, "missing network response", {}};
    }
    return std::move(*slot->value);
}

} // namespace

std::string hmacSha256Hex(std::string_view key, std::string_view message) {
    std::array<std::uint8_t, 64> keyBlock{};
    const auto keySpan = std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t*>(key.data()), key.size());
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

    const auto msgSpan =
        std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t*>(message.data()), message.size());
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

Result<Response> identityWrite(const Request& request, const std::string& expectedInstance,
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
        return Error{Errc::Cancelled, "server write cancelled", {}};
    }

    const std::string readyUrl = nodetool::net::resolveRedirectUrl(request.url, "/ready");
    if (readyUrl.empty()) {
        return Error{Errc::Offline, "unsupported server scheme", {}, true};
    }

    using Clock = std::chrono::steady_clock;
    const auto deadline =
        timeoutMs > 0 ? Clock::now() + std::chrono::milliseconds(timeoutMs) : Clock::time_point::max();
    auto remainingTimeout = [&]() -> std::optional<std::chrono::milliseconds> {
        if (timeoutMs <= 0) return std::nullopt;
        const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - Clock::now());
        return std::max(std::chrono::milliseconds(1), left);
    };

    // Dedicated single-concurrency Client ensures GET /ready and POST share one
    // CURLM connection cache without any other request interleaving.
    nodetool::net::ClientOptions clientOptions;
    clientOptions.maxConcurrent = 1;
    clientOptions.useSystemProxy = false;
    if (timeoutMs > 0) {
        clientOptions.defaultConnectTimeout = std::chrono::milliseconds(timeoutMs);
        clientOptions.defaultTimeout = std::chrono::milliseconds(timeoutMs);
    }
    nodetool::net::Client client(std::move(clientOptions));

    const std::string challenge = randomNonceHex();
    nodetool::net::Request readyReq;
    readyReq.method = "GET";
    readyReq.url = readyUrl;
    readyReq.priority = Priority::Interactive;
    readyReq.maxRedirects = 0;
    readyReq.maxResponseBytes = kMaxResponseBytes;
    readyReq.timeout = remainingTimeout();
    for (const auto& [name, value] : request.headers) {
        const std::string lower = toLowerAscii(name);
        if (lower == "content-type" || lower == "connection") continue;
        readyReq.headers.push_back({name, value});
    }
    readyReq.headers.push_back({"x-nodetool-instance-nonce", challenge});
    readyReq.headers.push_back({"Connection", "keep-alive"});

    auto proofRes = sendSync(client, std::move(readyReq), stop);
    if (!proofRes) {
        if (proofRes.error().code == Errc::Cancelled) {
            return Error{Errc::Cancelled, "server write cancelled", {}};
        }
        if (proofRes.error().code == Errc::Timeout) {
            return Error{Errc::Timeout, "server write timed out", {}, true};
        }
        return proofRes.error();
    }

    const auto& proofHead = proofRes.value().head;
    if (proofHead.status >= 300 && proofHead.status < 400) {
        return Error{Errc::Offline, "refusing an identity redirect", {}, true};
    }

    const std::string expected = hmacSha256Hex(expectedInstance, challenge);
    const std::string_view actual = proofHead.header("x-nodetool-instance-proof").value_or(std::string_view{});
    unsigned int difference = static_cast<unsigned int>(actual.size() ^ expected.size());
    for (std::size_t i = 0; i < expected.size(); ++i) {
        const unsigned int lhs = static_cast<unsigned char>(expected[i]);
        const unsigned int rhs = static_cast<unsigned char>(i < actual.size() ? actual[i] : 0);
        difference |= (lhs ^ rhs);
    }
    if (difference != 0 || proofHead.status < 200 || proofHead.status >= 300) {
        return Error{Errc::WrongServer, "refusing to write: not the expected server instance", {}};
    }
    if (!proofHead.framed) {
        return Error{Errc::Offline, "identity answer has no HTTP framing", {}, true};
    }
    if (const auto conn = proofHead.header("connection"); conn && toLowerAscii(*conn) == "close") {
        return Error{Errc::Offline, "server connection closed before write", {}, true};
    }
    if (client.stats().socketsClosed > 0) {
        return Error{Errc::Offline, "server connection closed before write", {}, true};
    }
    if (stop.stop_requested()) {
        return Error{Errc::Cancelled, "server write cancelled", {}};
    }
    if (timeoutMs > 0 && Clock::now() >= deadline) {
        return Error{Errc::Timeout, "server write timed out", {}, true};
    }

    nodetool::net::Request postReq;
    postReq.method = "POST";
    postReq.url = request.url;
    postReq.priority = Priority::Interactive;
    postReq.maxRedirects = 0;
    postReq.maxResponseBytes = kMaxResponseBytes;
    postReq.timeout = remainingTimeout();
    postReq.body = bytesFromString(request.body);
    for (const auto& [name, value] : request.headers) {
        const std::string lower = toLowerAscii(name);
        if (lower == "content-type" || lower == "connection") continue;
        postReq.headers.push_back({name, value});
    }
    postReq.headers.push_back({"Content-Type", "application/json"});
    postReq.headers.push_back({"Connection", "close"});

    auto postRes = sendSync(client, std::move(postReq), std::move(stop));
    if (!postRes) {
        if (postRes.error().code == Errc::Cancelled) {
            return Error{Errc::Cancelled, "server write cancelled", {}};
        }
        if (postRes.error().code == Errc::Timeout) {
            return Error{Errc::Timeout, "server write timed out", {}, true};
        }
        return postRes.error();
    }

    Response response;
    response.status = postRes.value().head.status;
    response.headers = postRes.value().head.lowerHeaders();
    const auto view = postRes.value().body.view();
    response.body.assign(reinterpret_cast<const char*>(view.data()), view.size());
    response.framed = postRes.value().head.framed;
    return response;
}

} // namespace nodetool::documents::server::internal
