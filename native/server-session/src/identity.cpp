#include <nodetool/session/identity.h>

#include "egress_util.h"

#include <nodetool/core/detail/thread_role.h>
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

namespace nodetool::session {
namespace {

using Clock = std::chrono::steady_clock;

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

// FIPS 180-4 SHA-256 over two concatenated byte spans. Pure, thread-safe.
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

Bytes copyStringBytes(std::string_view text) {
    std::vector<std::byte> out(text.size());
    if (!text.empty()) std::memcpy(out.data(), text.data(), text.size());
    return Bytes(std::move(out));
}

bool constantTimeEquals(std::string_view expected, std::string_view actual) noexcept {
    unsigned int diff = static_cast<unsigned int>(expected.size() ^ actual.size());
    for (std::size_t i = 0; i < expected.size(); ++i) {
        const unsigned int lhs = static_cast<unsigned char>(expected[i]);
        const unsigned int rhs = static_cast<unsigned char>(i < actual.size() ? actual[i] : 0);
        diff |= (lhs ^ rhs);
    }
    return diff == 0;
}

template<class T> Op<T> failedOp(Error error) {
    Completion<T> completion;
    auto op = completion.operation();
    completion.complete(std::move(error));
    return op;
}

// Copyable stop-callback functor (no raw pointers).
struct ForwardStop {
    std::stop_source target;
    void operator()() const noexcept {
        auto keepAlive = target;
        keepAlive.request_stop();
    }
};

// Thread-safe. Links two external stop tokens into one stop_source.
struct StopLink {
    StopLink(std::stop_token a, std::stop_token b)
        : first(std::move(a), ForwardStop{source}), second(std::move(b), ForwardStop{source}) {}
    ~StopLink() = default;
    StopLink(const StopLink&) = delete;
    StopLink& operator=(const StopLink&) = delete;

    std::stop_source source;
    std::stop_callback<ForwardStop> first;
    std::stop_callback<ForwardStop> second;
};

} // namespace

std::string hmacSha256Hex(std::string_view key, std::string_view message) {
    std::array<std::uint8_t, 64> keyBlock{};
    const auto keySpan = std::span<const std::uint8_t>(
        reinterpret_cast<const std::uint8_t*>(key.data()), key.size());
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
        reinterpret_cast<const std::uint8_t*>(message.data()), message.size());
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

namespace detail {

Op<Response> pinnedIdentityExchangeImpl(nodetool::net::Client& client,
                                        Request request,
                                        std::string expectedInstance,
                                        int timeoutMs,
                                        std::stop_token stop,
                                        bool forceLoopback) {
    if (expectedInstance.empty()) {
        return failedOp<Response>(Error{Errc::Invalid, "expectedInstance must not be empty", {}});
    }
    const std::string origin = nodetool::net::originOf(request.url);
    if (origin.empty() || (!origin.starts_with("http://") && !origin.starts_with("https://"))) {
        return failedOp<Response>(Error{Errc::Offline, "unsupported server scheme", {}, true});
    }
    for (const auto& [name, value] : request.headers) {
        if (hasHeaderLineBreak(name) || hasHeaderLineBreak(value)) {
            return failedOp<Response>(Error{Errc::Offline, "invalid request header", {}, true});
        }
    }
    if (stop.stop_requested()) {
        return failedOp<Response>(Error{Errc::Cancelled, "server request cancelled", {}});
    }

    const std::string readyUrl = nodetool::net::resolveRedirectUrl(request.url, "/ready");
    if (readyUrl.empty()) {
        return failedOp<Response>(Error{Errc::Offline, "unsupported server scheme", {}, true});
    }

    // A4R3-1: Plaintext http:// with credentials MUST enforce loopback URL + socket peer checks
    // on BOTH Step 1 and Step 2, intersecting any caller EgressPolicy so it can only further restrict.
    const bool needLoopback =
        forceLoopback ||
        (origin.starts_with("http://") &&
         (hasCredentialHeaders(request.headers) || policyHasCredentials(request.egress)));

    const std::string challenge = randomNonceHex();
    const std::string expectedProof = hmacSha256Hex(expectedInstance, challenge);
    const std::optional<Clock::time_point> deadline =
        timeoutMs > 0 ? std::optional<Clock::time_point>(Clock::now() + std::chrono::milliseconds(timeoutMs))
                      : std::nullopt;

    // Step 1: GET /ready?challenge=<hex> + x-nodetool-instance-nonce header, NEVER sending credentials
    // and suppressing ALL EgressPolicy header injection / secret substitution (A4R3-2).
    net::Request probe;
    probe.method = "GET";
    probe.url = readyUrl + "?challenge=" + challenge;
    probe.priority = request.priority;
    probe.credentialFreeProbe = true;
    probe.maxRedirects = 0;
    probe.maxResponseBytes = kMaxResponseBytes;
    if (needLoopback) {
        probe.egress = intersectEgress(net::EgressPolicy::loopbackOnly(), request.egress, probe.url);
    } else {
        probe.egress = request.egress;
    }
    if (deadline) {
        probe.deadline = *deadline;
        probe.connectTimeout = std::chrono::milliseconds(timeoutMs);
        probe.timeout = std::chrono::milliseconds(timeoutMs);
    }
    probe.headers.reserve(request.headers.size() + 2);
    for (const auto& [name, value] : request.headers) {
        const std::string lower = toLowerAscii(name);
        if (isCredentialHeader(lower) || lower == "content-type" || lower == "connection" ||
            lower == "content-length" || lower == "transfer-encoding" || lower == "expect" || lower == "host") {
            continue;
        }
        probe.headers.push_back({name, value});
    }
    probe.headers.push_back({"x-nodetool-instance-nonce", challenge});

    Completion<Response> completion;
    auto op = completion.operation();
    auto link = std::make_shared<StopLink>(std::move(stop), completion.stopToken());
    auto exchangeStop = link->source.get_token();

    struct Step2State {
        Request request;
        std::string expectedProof;
        std::optional<Clock::time_point> deadline;
        bool needLoopback = false;
    };
    auto step2State =
        std::make_shared<Step2State>(Step2State{std::move(request), expectedProof, deadline, needLoopback});
    struct Step2Builder {
        std::shared_ptr<Step2State> state;
        Result<net::Request> operator()(const net::Response& ready) const {
            const Request& req = state->request;
            if (ready.head.status >= 300 && ready.head.status < 400) {
                return Error{Errc::Offline, "refusing an identity redirect", {}, true};
            }
            std::size_t proofCount = 0;
            std::string_view actualProof;
            bool hasConnectionClose = false;
            for (const auto& hdr : ready.head.headers) {
                const std::string lowerName = toLowerAscii(hdr.name);
                if (lowerName == "x-nodetool-instance-proof") {
                    ++proofCount;
                    actualProof = trimAscii(hdr.value);
                } else if (lowerName == "connection") {
                    if (containsCloseToken(hdr.value)) {
                        hasConnectionClose = true;
                    }
                }
            }
            if (proofCount != 1 || !constantTimeEquals(state->expectedProof, actualProof) ||
                ready.head.status < 200 || ready.head.status >= 300) {
                return Error{Errc::WrongServer, "refusing request: not the expected server instance", {}};
            }
            if (!ready.head.framed) {
                return Error{Errc::Offline, "identity answer has no HTTP framing", {}, true};
            }
            if (hasConnectionClose) {
                return Error{Errc::Offline, "server connection closed before request", {}, true};
            }
            const std::optional<Clock::time_point> deadline = state->deadline;
            if (deadline && Clock::now() >= *deadline) {
                return Error{Errc::Timeout, "server request timed out", {}, true};
            }

            // Step 2: authenticated request strictly on the pinned connection.
            net::Request step2;
            step2.method = req.post ? "POST" : (req.head ? "HEAD" : "GET");
            step2.url = req.url;
            step2.priority = req.priority;
            step2.maxRedirects = 0;
            step2.maxResponseBytes =
                req.maxResponseBytes > 0 ? static_cast<std::uint64_t>(req.maxResponseBytes) : kMaxResponseBytes;
            if (deadline) {
                const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(*deadline - Clock::now());
                const auto clamped = std::max(std::chrono::milliseconds(1), left);
                step2.deadline = deadline;
                step2.connectTimeout = clamped;
                step2.timeout = clamped;
            }
            bool hasContentType = false;
            step2.headers.reserve(req.headers.size() + 2);
            for (const auto& [name, value] : req.headers) {
                const std::string lower = toLowerAscii(name);
                if (lower == "connection" || lower == "expect") continue;
                if (lower == "content-type") hasContentType = true;
                step2.headers.push_back({name, value});
            }
            if (req.post) {
                if (!hasContentType) {
                    step2.headers.push_back({"Content-Type", "application/json"});
                }
                if (!req.body.empty()) {
                    step2.body = copyStringBytes(req.body);
                }
            }
            if (state->needLoopback) {
                step2.egress = applyComposedEgress(net::EgressPolicy::loopbackOnly(), req.egress, step2.url,
                                                   step2.headers, /*applyCallerHeaders=*/true);
            } else {
                step2.egress = req.egress;
            }
            step2.headers.push_back({"Connection", "close"});
            return step2;
        }
    };
    auto netOp = client.pinnedExchange(
        std::move(probe),
        Step2Builder{std::move(step2State)},
        std::move(exchangeStop));

    (void)std::move(netOp).forward([completion, link = std::move(link)](Result<net::Response> result) mutable {
        link.reset();
        if (!result) {
            completion.complete(result.error());
            return;
        }
        const auto& src = result.value();
        Response out;
        out.status = src.head.status;
        out.headers = src.head.lowerHeaders();
        out.framed = src.head.framed;
        const auto view = src.body.view();
        if (!view.empty()) {
            out.body.assign(reinterpret_cast<const char*>(view.data()), view.size());
        }
        completion.complete(std::move(out));
    });

    return op;
}

Result<Response> pinnedIdentityRequestImpl(nodetool::net::Client& client,
                                           const Request& request,
                                           std::string_view expectedInstance,
                                           int timeoutMs,
                                           std::stop_token stop,
                                           bool forceLoopback) {
    const auto role = nodetool::detail::threadRole();
    if (role == ThreadRole::Ui || role == ThreadRole::Render || role == ThreadRole::Realtime ||
        role == ThreadRole::HostLane) {
        return Error{Errc::WrongThread, "pinnedIdentityRequest blocked on forbidden thread", {}};
    }
    if (expectedInstance.empty()) {
        return Error{Errc::Invalid, "expectedInstance must not be empty", {}};
    }
    auto op = pinnedIdentityExchangeImpl(client, request, std::string(expectedInstance), timeoutMs, stop, forceLoopback);
    return std::move(op).wait(stop);
}

} // namespace detail

Op<Response> pinnedIdentityExchange(nodetool::net::Client& client,
                                    Request request,
                                    std::string expectedInstance,
                                    int timeoutMs,
                                    std::stop_token stop) {
    return detail::pinnedIdentityExchangeImpl(client, std::move(request), std::move(expectedInstance), timeoutMs,
                                              std::move(stop), /*forceLoopback=*/false);
}

Result<Response> pinnedIdentityRequest(nodetool::net::Client& client,
                                       const Request& request,
                                       std::string_view expectedInstance,
                                       int timeoutMs,
                                       std::stop_token stop) {
    return detail::pinnedIdentityRequestImpl(client, request, expectedInstance, timeoutMs, std::move(stop),
                                             /*forceLoopback=*/false);
}

} // namespace nodetool::session
