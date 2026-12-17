#include "nodetool/net/egress.h"

#include <curl/curl.h>

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#endif

#include <algorithm>
#include <array>
#include <cstdint>
#include <memory>
#include <string>
#include <string_view>

namespace nodetool::net {
namespace {

struct CurlUrlDeleter {
    void operator()(CURLU* u) const noexcept {
        if (u != nullptr) {
            curl_url_cleanup(u);
        }
    }
};
using CurlUrlPtr = std::unique_ptr<CURLU, CurlUrlDeleter>;

struct CurlStringDeleter {
    void operator()(char* p) const noexcept {
        if (p != nullptr) {
            curl_free(p);
        }
    }
};
using CurlStringPtr = std::unique_ptr<char, CurlStringDeleter>;

using detail::equalsIgnoreCaseAscii;
using detail::toLowerAscii;

bool containsControlOrWhitespace(std::string_view s) noexcept {
    for (unsigned char c : s) {
        if (c <= 0x20U || c == 0x7FU) {
            return true;
        }
    }
    return false;
}

bool containsHeaderLineBreak(std::string_view s) noexcept {
    for (unsigned char c : s) {
        if (c == '\r' || c == '\n' || c == '\0') {
            return true;
        }
    }
    return false;
}

std::string stripHostDecorations(std::string_view host) {
    std::string h = toLowerAscii(host);
    if (!h.empty() && h.front() == '[') {
        h.erase(0, 1);
    }
    if (!h.empty() && h.back() == ']') {
        h.pop_back();
    }
    if (const auto zone = h.find('%'); zone != std::string::npos) {
        h.erase(zone);
    }
    return h;
}

// Address table matching packages/runtime-core/src/safe-url.ts and
// packages/runtime-core/tests/fixtures/ip-literals.json.
// IPv4 outside public unicast: 0/8, 10/8, 100.64/10, 127/8, 169.254/16,
// 172.16/12, 192.0.0/24, 192.0.2/24, 192.168/16, 198.18/15, 198.51.100/24,
// 203.0.113/24, 224/4 (multicast), 240/4 (reserved) and broadcast.
bool isPrivateIpv4(std::uint32_t addr) noexcept {
    const auto a = static_cast<std::uint8_t>(addr >> 24U);
    const auto b = static_cast<std::uint8_t>((addr >> 16U) & 0xFFU);
    const auto c = static_cast<std::uint8_t>((addr >> 8U) & 0xFFU);
    if (a == 0 || a == 10 || a == 127) return true;
    if (a == 169 && b == 254) return true;
    if (a == 172 && b >= 16 && b <= 31) return true;
    if (a == 192 && b == 168) return true;
    if (a == 192 && b == 0 && (c == 0 || c == 2)) return true;
    if (a == 100 && b >= 64 && b <= 127) return true;
    if (a == 198 && (b == 18 || b == 19)) return true;
    if (a == 198 && b == 51 && c == 100) return true;
    if (a == 203 && b == 0 && c == 113) return true;
    if (a >= 224) return true;
    return false;
}

bool isLoopbackIpv4(std::uint32_t addr) noexcept {
    return static_cast<std::uint8_t>(addr >> 24U) == 127;
}

bool isZeroRange(const std::uint8_t* b, int from, int to) noexcept {
    for (int i = from; i < to; ++i) {
        if (b[i] != 0) return false;
    }
    return true;
}

std::uint32_t ipv4FromBytes(const std::uint8_t* b, int offset) noexcept {
    return (static_cast<std::uint32_t>(b[offset]) << 24U) |
           (static_cast<std::uint32_t>(b[offset + 1]) << 16U) |
           (static_cast<std::uint32_t>(b[offset + 2]) << 8U) |
           static_cast<std::uint32_t>(b[offset + 3]);
}

bool isBlockedIpv6(const std::uint8_t* b) noexcept {
    if (isZeroRange(b, 0, 15) && (b[15] == 0 || b[15] == 1)) return true;  // :: and ::1
    if (isZeroRange(b, 0, 10) && b[10] == 0xFFU && b[11] == 0xFFU) {
        return isPrivateIpv4(ipv4FromBytes(b, 12));  // IPv4-mapped
    }
    if (isZeroRange(b, 0, 12)) {
        return isPrivateIpv4(ipv4FromBytes(b, 12));  // IPv4-compatible
    }
    if (b[0] == 0x00U && b[1] == 0x64U && b[2] == 0xFFU && b[3] == 0x9BU) {
        if (b[4] == 0x00U && b[5] == 0x01U) return true;  // 64:ff9b:1::/48
        if (isZeroRange(b, 4, 12)) return isPrivateIpv4(ipv4FromBytes(b, 12));  // NAT64 64:ff9b::/96
        return false;
    }
    if (b[0] == 0x01U && b[1] == 0x00U && isZeroRange(b, 2, 8)) return true;  // 100::/64
    if (b[0] == 0x20U && b[1] == 0x01U && b[2] == 0x00U && b[3] == 0x00U) return true;  // Teredo
    if (b[0] == 0x20U && b[1] == 0x01U && b[2] == 0x0DU && b[3] == 0xB8U) return true;  // 2001:db8::/32
    if (b[0] == 0x20U && b[1] == 0x02U) return isPrivateIpv4(ipv4FromBytes(b, 2));      // 6to4
    if ((b[0] & 0xFEU) == 0xFCU) return true;                                           // fc00::/7
    if (b[0] == 0xFEU && (b[1] & 0xC0U) == 0x80U) return true;                          // fe80::/10
    if (b[0] == 0xFEU && (b[1] & 0xC0U) == 0xC0U) return true;                          // fec0::/10
    if (b[0] == 0xFFU) return true;                                                     // ff00::/8
    return false;
}

bool isLoopbackIpv6(const std::uint8_t* b) noexcept {
    if (isZeroRange(b, 0, 15) && b[15] == 1) return true;  // ::1
    if (isZeroRange(b, 0, 10) && b[10] == 0xFFU && b[11] == 0xFFU) {
        return isLoopbackIpv4(ipv4FromBytes(b, 12));
    }
    if (isZeroRange(b, 0, 12)) {
        return isLoopbackIpv4(ipv4FromBytes(b, 12));
    }
    return false;
}

struct ParsedUrl {
    std::string scheme;
    std::string host;       // Lowercase, without brackets
    std::string port;       // Explicit non-default port, or empty
    std::string origin;     // scheme://host[:port] (IPv6 bracketed)
    std::string path;       // Always starts with '/'
    std::string rest;       // Path + optional ?query + optional #fragment
};

std::optional<ParsedUrl> parseHttpUrl(std::string_view url) {
    if (url.empty() || containsControlOrWhitespace(url)) {
        return std::nullopt;
    }
    CurlUrlPtr u(curl_url());
    if (!u) {
        return std::nullopt;
    }
    std::string owned(url);
    if (curl_url_set(u.get(), CURLUPART_URL, owned.c_str(), CURLU_NON_SUPPORT_SCHEME) != CURLUE_OK) {
        return std::nullopt;
    }
    // Reject userinfo (user:pass@host) unconditionally.
    char* rawUser = nullptr;
    if (curl_url_get(u.get(), CURLUPART_USER, &rawUser, 0) == CURLUE_OK) {
        CurlStringPtr user(rawUser);
        return std::nullopt;
    }
    char* rawPassword = nullptr;
    if (curl_url_get(u.get(), CURLUPART_PASSWORD, &rawPassword, 0) == CURLUE_OK) {
        CurlStringPtr password(rawPassword);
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
    CurlStringPtr schemePtr(rawScheme);
    CurlStringPtr hostPtr(rawHost);

    ParsedUrl out;
    out.scheme = toLowerAscii(schemePtr.get());
    if (out.scheme.empty()) {
        return std::nullopt;
    }
    std::string rawHostLower = toLowerAscii(hostPtr.get());
    if (rawHostLower.empty()) {
        return std::nullopt;
    }
    // Preserve bracketed form for origin, unbracketed form for host checks.
    std::string originHost = rawHostLower;
    if (rawHostLower.front() == '[' && rawHostLower.back() == ']') {
        out.host = rawHostLower.substr(1, rawHostLower.size() - 2);
    } else if (rawHostLower.find(':') != std::string::npos) {
        out.host = rawHostLower;
        originHost = "[" + rawHostLower + "]";
    } else {
        out.host = rawHostLower;
    }

    char* rawPort = nullptr;
    if (curl_url_get(u.get(), CURLUPART_PORT, &rawPort, 0) == CURLUE_OK) {
        CurlStringPtr portPtr(rawPort);
        std::string port = portPtr.get();
        const bool isDefaultHttps = ((out.scheme == "https" || out.scheme == "wss") && port == "443");
        const bool isDefaultHttp = ((out.scheme == "http" || out.scheme == "ws") && port == "80");
        if (!isDefaultHttps && !isDefaultHttp) {
            out.port = std::move(port);
        }
    }
    out.origin = out.scheme + "://" + originHost;
    if (!out.port.empty()) {
        out.origin += ":" + out.port;
    }

    char* rawPath = nullptr;
    if (curl_url_get(u.get(), CURLUPART_PATH, &rawPath, 0) == CURLUE_OK) {
        CurlStringPtr pathPtr(rawPath);
        out.path = pathPtr.get();
    }
    if (out.path.empty()) {
        out.path = "/";
    }

    const auto schemeEnd = url.find("://");
    if (schemeEnd != std::string_view::npos) {
        const auto authEnd = url.find_first_of("/?#", schemeEnd + 3);
        if (authEnd != std::string_view::npos) {
            out.rest = std::string(url.substr(authEnd));
        }
    }
    return out;
}

bool isCleartextScheme(std::string_view scheme) noexcept {
    return scheme == "http" || scheme == "ws";
}

bool isSupportedScheme(std::string_view scheme) noexcept {
    return scheme == "http" || scheme == "https" || scheme == "ws" || scheme == "wss";
}

bool isLocalHostname(std::string_view host) {
    std::string h = stripHostDecorations(host);
    while (!h.empty() && h.back() == '.') {
        h.pop_back();
    }
    return h == "localhost" || h == "ip6-localhost" || h == "ip6-loopback" ||
           h.ends_with(".localhost") || h.ends_with(".local") || h.ends_with(".internal");
}

bool hasPathTraversal(std::string_view path) {
    std::size_t pos = 0;
    while (pos <= path.size()) {
        const auto slash = path.find('/', pos);
        const auto seg = path.substr(pos, slash == std::string_view::npos ? std::string_view::npos : slash - pos);
        const std::string lowerSeg = toLowerAscii(seg);
        if (lowerSeg == ".." || lowerSeg == "%2e%2e" || lowerSeg == ".%2e" || lowerSeg == "%2e.") {
            return true;
        }
        if (slash == std::string_view::npos) break;
        pos = slash + 1;
    }
    return false;
}

bool matchesPathPrefixes(std::string_view path, const std::vector<std::string>& prefixes) {
    if (prefixes.empty()) {
        return true;
    }
    if (hasPathTraversal(path)) {
        return false;
    }
    for (const auto& prefix : prefixes) {
        if (prefix.empty() || prefix == "/") {
            return true;
        }
        if (prefix.ends_with('/')) {
            if (path.starts_with(prefix)) {
                return true;
            }
        } else {
            if (path == prefix || (path.size() > prefix.size() && path.starts_with(prefix) && path[prefix.size()] == '/')) {
                return true;
            }
        }
    }
    return false;
}

bool containsAnyPlaceholder(std::string_view value, const std::vector<OriginRule>& rules) {
    for (const auto& rule : rules) {
        if (!rule.keyPlaceholder.empty() && value.find(rule.keyPlaceholder) != std::string_view::npos) {
            return true;
        }
    }
    return false;
}

bool isRuleCredentialHeader(const OriginRule* rule, std::string_view lowerName) {
    if (rule == nullptr) {
        return false;
    }
    if (std::ranges::find(rule->authHeaders, lowerName) != rule->authHeaders.end()) {
        return true;
    }
    for (const auto& inj : rule->injectedHeaders) {
        if (toLowerAscii(inj.name) == lowerName) {
            return true;
        }
    }
    return false;
}

}  // namespace

std::string originOf(std::string_view url) {
    const auto parsed = parseHttpUrl(url);
    if (!parsed) {
        return {};
    }
    return parsed->origin;
}

std::string resolveRedirectUrl(std::string_view baseUrl, std::string_view location) {
    if (location.empty() || containsControlOrWhitespace(location)) {
        return {};
    }
    CurlUrlPtr u(curl_url());
    if (!u) {
        return {};
    }
    const std::string baseOwned(baseUrl);
    if (curl_url_set(u.get(), CURLUPART_URL, baseOwned.c_str(), CURLU_NON_SUPPORT_SCHEME) != CURLUE_OK) {
        return {};
    }
    const std::string locOwned(location);
    if (curl_url_set(u.get(), CURLUPART_URL, locOwned.c_str(), CURLU_NON_SUPPORT_SCHEME) != CURLUE_OK) {
        return {};
    }
    char* resolved = nullptr;
    if (curl_url_get(u.get(), CURLUPART_URL, &resolved, 0) != CURLUE_OK || resolved == nullptr) {
        return {};
    }
    CurlStringPtr resolvedPtr(resolved);
    return std::string(resolvedPtr.get());
}

bool isAuthHeaderName(std::string_view headerName) noexcept {
    return detail::equalsIgnoreCaseAscii(headerName, "authorization") ||
           detail::equalsIgnoreCaseAscii(headerName, "x-api-key") ||
           detail::equalsIgnoreCaseAscii(headerName, "x-goog-api-key") ||
           detail::equalsIgnoreCaseAscii(headerName, "api-key") ||
           detail::equalsIgnoreCaseAscii(headerName, "proxy-authorization") ||
           detail::equalsIgnoreCaseAscii(headerName, "cookie");
}

bool isBlockedIpLiteral(std::string_view host) {
    const std::string h = stripHostDecorations(host);
    if (h.empty()) {
        return false;
    }
    in_addr v4{};
    if (inet_pton(AF_INET, h.c_str(), &v4) == 1) {
        return isPrivateIpv4(ntohl(v4.s_addr));
    }
    in6_addr v6{};
    if (inet_pton(AF_INET6, h.c_str(), &v6) == 1) {
        return isBlockedIpv6(v6.s6_addr);
    }
    return false;
}

bool isLoopbackIpLiteral(std::string_view host) {
    std::string h = stripHostDecorations(host);
    while (!h.empty() && h.back() == '.') {
        h.pop_back();
    }
    if (h.empty()) {
        return false;
    }
    if (h == "localhost" || h == "ip6-localhost" || h == "ip6-loopback" || h.ends_with(".localhost")) {
        return true;
    }
    in_addr v4{};
    if (inet_pton(AF_INET, h.c_str(), &v4) == 1) {
        return isLoopbackIpv4(ntohl(v4.s_addr));
    }
    in6_addr v6{};
    if (inet_pton(AF_INET6, h.c_str(), &v6) == 1) {
        return isLoopbackIpv6(v6.s6_addr);
    }
    return false;
}

bool isSafePublicHttpsUrl(std::string_view url) {
    const auto parsed = parseHttpUrl(url);
    if (!parsed || parsed->scheme != "https") {
        return false;
    }
    if (parsed->host.empty() || isLocalHostname(parsed->host)) {
        return false;
    }
    return !isBlockedIpLiteral(parsed->host);
}

bool isPublicSocketAddress(const sockaddr* address) noexcept {
    if (address == nullptr) {
        return false;
    }
    if (address->sa_family == AF_INET) {
        const auto* sin = reinterpret_cast<const sockaddr_in*>(address);
        return !isPrivateIpv4(ntohl(sin->sin_addr.s_addr));
    }
    if (address->sa_family == AF_INET6) {
        const auto* sin6 = reinterpret_cast<const sockaddr_in6*>(address);
        return !isBlockedIpv6(sin6->sin6_addr.s6_addr);
    }
    return false;
}

bool isLoopbackSocketAddress(const sockaddr* address) noexcept {
    if (address == nullptr) {
        return false;
    }
    if (address->sa_family == AF_INET) {
        const auto* sin = reinterpret_cast<const sockaddr_in*>(address);
        return isLoopbackIpv4(ntohl(sin->sin_addr.s_addr));
    }
    if (address->sa_family == AF_INET6) {
        const auto* sin6 = reinterpret_cast<const sockaddr_in6*>(address);
        return isLoopbackIpv6(sin6->sin6_addr.s6_addr);
    }
    return false;
}

EgressPolicy::EgressPolicy(EgressConfig config) : m_config(std::move(config)) {
    for (auto& scheme : m_config.allowedSchemes) {
        scheme = toLowerAscii(scheme);
    }
    for (auto& rule : m_config.rules) {
        for (auto& origin : rule.origins) {
            if (const auto parsed = parseHttpUrl(origin)) {
                origin = parsed->origin;
                if (isLoopbackIpLiteral(parsed->host)) {
                    rule.allowLoopback = true;
                } else if (isBlockedIpLiteral(parsed->host)) {
                    rule.allowPrivateIp = true;
                }
            } else {
                origin = toLowerAscii(origin);
            }
        }
        for (auto& header : rule.authHeaders) {
            header = toLowerAscii(header);
        }
        if (rule.baseUrl.has_value()) {
            std::string base = rule.baseUrl.value_or(std::string());
            while (base.ends_with('/')) {
                base.pop_back();
            }
            if (const auto parsed = parseHttpUrl(base)) {
                if (isLoopbackIpLiteral(parsed->host)) {
                    rule.allowLoopback = true;
                } else if (isBlockedIpLiteral(parsed->host)) {
                    rule.allowPrivateIp = true;
                }
            }
            rule.baseUrl = std::move(base);
        }
    }
}

std::shared_ptr<EgressPolicy> EgressPolicy::publicHttps() {
    EgressConfig cfg;
    cfg.publicMode = PublicEgressMode::PublicHttpsOnly;
    return std::make_shared<EgressPolicy>(std::move(cfg));
}

std::shared_ptr<EgressPolicy> EgressPolicy::allowlist(std::vector<OriginRule> rules) {
    EgressConfig cfg;
    cfg.publicMode = PublicEgressMode::Deny;
    cfg.rules = std::move(rules);
    return std::make_shared<EgressPolicy>(std::move(cfg));
}

std::shared_ptr<EgressPolicy> EgressPolicy::loopbackOnly(std::vector<std::string> pathPrefixes) {
    EgressConfig cfg;
    cfg.publicMode = PublicEgressMode::AllowAll;
    cfg.allowedSchemes = {"http", "https", "ws", "wss"};
    cfg.allowLoopback = true;
    cfg.allowPrivateIp = false;
    cfg.urlAllowed = [prefixes = std::move(pathPrefixes)](std::string_view url) {
        const auto parsed = parseHttpUrl(url);
        if (!parsed) {
            return false;
        }
        if (!isSupportedScheme(parsed->scheme)) {
            return false;
        }
        if (!isLoopbackIpLiteral(parsed->host)) {
            return false;
        }
        return matchesPathPrefixes(parsed->path, prefixes);
    };
    cfg.addressAllowed = [](const sockaddr* addr) {
        return isLoopbackSocketAddress(addr);
    };
    return std::make_shared<EgressPolicy>(std::move(cfg));
}

EgressRoute EgressPolicy::classify(std::string_view url, bool publicOnly) const {
    const auto parsed = parseHttpUrl(url);
    if (!parsed) {
        return {.kind = EgressRoute::Kind::Refused,
                .refusalReason = "Refusing to fetch malformed URL: " + std::string(url)};
    }
    if (!isSupportedScheme(parsed->scheme)) {
        return {.kind = EgressRoute::Kind::Refused,
                .refusalReason = "Refusing unsupported URL scheme: " + parsed->scheme};
    }

    if (!publicOnly) {
        for (std::size_t idx = 0; idx < m_config.rules.size(); ++idx) {
            const auto& rule = m_config.rules[idx];
            const std::string base = rule.baseUrl.value_or(std::string());
            if (!base.empty() && originOf(base) == parsed->origin) {
                if (!matchesPathPrefixes(parsed->path, rule.pathPrefixes)) {
                    return {.kind = EgressRoute::Kind::Refused,
                            .refusalReason = "Refusing URL path outside rule allowlist: " + std::string(url)};
                }
                return {
                    .kind = EgressRoute::Kind::BaseUrl,
                    .url = std::string(url),
                    .origin = parsed->origin,
                    .ruleId = rule.id,
                    .ruleIndex = idx,
                    .allowHttp = isCleartextScheme(parsed->scheme),
                    .allowLoopback = rule.allowLoopback,
                    .allowPrivateIp = rule.allowPrivateIp,
                };
            }
            for (std::size_t i = 0; i < rule.origins.size(); ++i) {
                if (rule.origins[i] != parsed->origin) {
                    continue;
                }
                if (!matchesPathPrefixes(parsed->path, rule.pathPrefixes)) {
                    return {.kind = EgressRoute::Kind::Refused,
                            .refusalReason = "Refusing URL path outside rule allowlist: " + std::string(url)};
                }
                if (i == 0 && !base.empty()) {
                    const std::string rewritten = base + parsed->rest;
                    const auto rewrittenParsed = parseHttpUrl(rewritten);
                    if (!rewrittenParsed) {
                        return {.kind = EgressRoute::Kind::Refused,
                                .refusalReason = "Refusing malformed rewritten baseUrl: " + rewritten};
                    }
                    return {
                        .kind = EgressRoute::Kind::BaseUrl,
                        .url = rewritten,
                        .origin = rewrittenParsed->origin,
                        .ruleId = rule.id,
                        .ruleIndex = idx,
                        .allowHttp = isCleartextScheme(rewrittenParsed->scheme),
                        .allowLoopback = rule.allowLoopback,
                        .allowPrivateIp = rule.allowPrivateIp,
                    };
                }
                return {
                    .kind = EgressRoute::Kind::Rule,
                    .url = std::string(url),
                    .origin = parsed->origin,
                    .ruleId = rule.id,
                    .ruleIndex = idx,
                    .allowHttp = isCleartextScheme(parsed->scheme),
                    .allowLoopback = rule.allowLoopback,
                    .allowPrivateIp = rule.allowPrivateIp,
                };
            }
        }
    }

    if (m_config.publicMode == PublicEgressMode::Deny) {
        return {.kind = EgressRoute::Kind::Refused,
                .refusalReason = "Refusing URL not in egress allowlist: " + std::string(url)};
    }

    auto schemeAllowed = [&](std::string_view scheme) {
        if (!m_config.allowedSchemes.empty()) {
            return std::ranges::find(m_config.allowedSchemes, scheme) != m_config.allowedSchemes.end();
        }
        if (m_config.publicMode == PublicEgressMode::PublicHttpsOnly) {
            return scheme == "https" || scheme == "wss";
        }
        return isSupportedScheme(scheme);
    };
    if (!schemeAllowed(parsed->scheme)) {
        return {.kind = EgressRoute::Kind::Refused,
                .refusalReason = "Refusing disallowed URL scheme: " + parsed->scheme};
    }

    if (m_config.urlAllowed) {
        if (!m_config.urlAllowed(url)) {
            return {.kind = EgressRoute::Kind::Refused,
                    .refusalReason = "Refusing URL rejected by egress policy: " + std::string(url)};
        }
        return {
            .kind = EgressRoute::Kind::Public,
            .url = std::string(url),
            .origin = parsed->origin,
            .allowHttp = isCleartextScheme(parsed->scheme),
            .allowLoopback = m_config.allowLoopback,
            .allowPrivateIp = m_config.allowPrivateIp,
        };
    }

    if (m_config.publicMode == PublicEgressMode::PublicHttpsOnly) {
        const bool safePublicTls = (parsed->scheme == "https" || parsed->scheme == "wss") &&
                                   !parsed->host.empty() && !isLocalHostname(parsed->host) &&
                                   !isBlockedIpLiteral(parsed->host);
        if (!safePublicTls) {
            return {.kind = EgressRoute::Kind::Refused,
                    .refusalReason =
                        "Refusing to fetch unsafe URL (must be https or wss to a public host): " + std::string(url)};
        }
        return {
            .kind = EgressRoute::Kind::Public,
            .url = std::string(url),
            .origin = parsed->origin,
            .allowHttp = false,
            .allowLoopback = false,
            .allowPrivateIp = false,
        };
    }

    // PublicEgressMode::AllowAll
    if (isLoopbackIpLiteral(parsed->host)) {
        if (!m_config.allowLoopback) {
            return {.kind = EgressRoute::Kind::Refused,
                    .refusalReason = "Refusing loopback URL: " + std::string(url)};
        }
    } else if (isLocalHostname(parsed->host) || isBlockedIpLiteral(parsed->host)) {
        if (!m_config.allowPrivateIp) {
            return {.kind = EgressRoute::Kind::Refused,
                    .refusalReason = "Refusing private or internal URL: " + std::string(url)};
        }
    }
    return {
        .kind = EgressRoute::Kind::Public,
        .url = std::string(url),
        .origin = parsed->origin,
        .allowHttp = isCleartextScheme(parsed->scheme),
        .allowLoopback = m_config.allowLoopback,
        .allowPrivateIp = m_config.allowPrivateIp,
    };
}

bool EgressPolicy::isAddressAllowed(const EgressRoute& route, const sockaddr* address) const {
    if (route.kind == EgressRoute::Kind::Refused || address == nullptr) {
        return false;
    }
    if (route.kind == EgressRoute::Kind::Public && m_config.addressAllowed) {
        return m_config.addressAllowed(address);
    }
    if (isPublicSocketAddress(address)) {
        return true;
    }
    if (isLoopbackSocketAddress(address)) {
        return route.allowLoopback;
    }
    if (address->sa_family == AF_INET || address->sa_family == AF_INET6) {
        return route.allowPrivateIp;
    }
    return false;
}

void EgressPolicy::setSecret(std::string name, std::optional<std::string> value) {
    std::lock_guard lock(m_mutex);
    if (value && !value->empty()) {
        m_secrets[std::move(name)] = std::move(*value);
    } else {
        m_secrets.erase(name);
    }
}

std::optional<std::string> EgressPolicy::secret(std::string_view name) const {
    std::lock_guard lock(m_mutex);
    if (const auto it = m_secrets.find(name); it != m_secrets.end()) {
        return it->second;
    }
    return std::nullopt;
}

std::vector<Header> EgressPolicy::buildHopHeaders(
    const EgressRoute& route,
    const std::vector<Header>& requestHeaders,
    bool isRedirectHop,
    const std::optional<std::size_t>& initialRuleIndex,
    std::string_view initialOrigin) const {
    const bool isRuleRoute = (route.kind == EgressRoute::Kind::Rule || route.kind == EgressRoute::Kind::BaseUrl) &&
                             route.ruleIndex.has_value() && *route.ruleIndex < m_config.rules.size();
    const bool sameOrigin = !isRedirectHop || (!initialOrigin.empty() && route.origin == initialOrigin);
    const bool sameRule = !isRedirectHop || (initialRuleIndex.has_value() && route.ruleIndex == initialRuleIndex);

    const OriginRule* matchedRule = isRuleRoute ? &m_config.rules[*route.ruleIndex] : nullptr;
    const OriginRule* initialRule =
        (initialRuleIndex.has_value() && *initialRuleIndex < m_config.rules.size())
            ? &m_config.rules[*initialRuleIndex]
            : nullptr;
    std::optional<std::string> ruleSecret;
    if (matchedRule != nullptr && sameOrigin && sameRule && !matchedRule->secretName.empty()) {
        ruleSecret = secret(matchedRule->secretName);
    }
    const bool allowPlaceholderSub = matchedRule != nullptr && sameOrigin && sameRule &&
                                     ruleSecret.has_value() && !matchedRule->keyPlaceholder.empty();

    std::vector<Header> out;
    out.reserve(requestHeaders.size() + (matchedRule != nullptr ? matchedRule->injectedHeaders.size() : 0));

    for (const auto& h : requestHeaders) {
        if (h.name.empty() || containsHeaderLineBreak(h.name) || containsHeaderLineBreak(h.value)) {
            continue;
        }
        const std::string lowerName = toLowerAscii(h.name);
        const bool isRulePlaceholder =
            matchedRule != nullptr && !matchedRule->keyPlaceholder.empty() &&
            h.value.find(matchedRule->keyPlaceholder) != std::string::npos;
        const bool isAnyPlaceholder = isRulePlaceholder || containsAnyPlaceholder(h.value, m_config.rules);

        if (isAnyPlaceholder) {
            const bool declaredAuthHeader =
                allowPlaceholderSub && isRulePlaceholder &&
                std::ranges::find(matchedRule->authHeaders, lowerName) != matchedRule->authHeaders.end();
            if (!declaredAuthHeader) {
                continue;  // Never leak placeholder or substitute outside declared auth headers.
            }
            std::string substituted = h.value;
            const auto pos = substituted.find(matchedRule->keyPlaceholder);
            substituted.replace(pos, matchedRule->keyPlaceholder.size(), *ruleSecret);
            if (!containsHeaderLineBreak(substituted)) {
                out.push_back({h.name, std::move(substituted)});
            }
            continue;
        }

        // Strip caller-supplied and rule-declared credentials across cross-origin redirects.
        if (isRedirectHop && !sameOrigin &&
            (isAuthHeaderName(lowerName) || isRuleCredentialHeader(initialRule, lowerName) ||
             isRuleCredentialHeader(matchedRule, lowerName))) {
            continue;
        }
        out.push_back(h);
    }

    // Inject per-origin headers only on matching origin (never across cross-origin redirects).
    if (matchedRule != nullptr && sameOrigin) {
        for (const auto& inj : matchedRule->injectedHeaders) {
            if (inj.name.empty() || containsHeaderLineBreak(inj.name)) {
                continue;
            }
            std::string value;
            if (!inj.secretName.empty()) {
                const auto resolved = secret(inj.secretName);
                if (!resolved || resolved->empty()) {
                    continue;
                }
                value = inj.valuePrefix + *resolved;
            } else {
                value = inj.value;
            }
            if (containsHeaderLineBreak(value)) {
                continue;
            }
            const std::string lowerInj = toLowerAscii(inj.name);
            bool replaced = false;
            for (auto& existing : out) {
                if (toLowerAscii(existing.name) == lowerInj) {
                    existing.name = inj.name;
                    existing.value = value;
                    replaced = true;
                    break;
                }
            }
            if (!replaced) {
                out.push_back({inj.name, std::move(value)});
            }
        }
    }
    return out;
}

namespace detail {

std::vector<Header> buildCredentialFreeProbeHeaders(
    const EgressPolicy* policy,
    const EgressRoute& route,
    const std::vector<Header>& requestHeaders) {
    const OriginRule* matchedRule = nullptr;
    const std::vector<OriginRule>* allRules = nullptr;
    if (policy != nullptr) {
        allRules = &policy->config().rules;
        const bool isRuleRoute =
            (route.kind == EgressRoute::Kind::Rule || route.kind == EgressRoute::Kind::BaseUrl) &&
            route.ruleIndex.has_value() && *route.ruleIndex < allRules->size();
        if (isRuleRoute) {
            matchedRule = &(*allRules)[*route.ruleIndex];
        }
    }

    std::vector<Header> out;
    out.reserve(requestHeaders.size());
    for (const auto& h : requestHeaders) {
        if (h.name.empty() || containsHeaderLineBreak(h.name) || containsHeaderLineBreak(h.value)) {
            continue;
        }
        const std::string lowerName = toLowerAscii(h.name);
        if (isAuthHeaderName(lowerName)) {
            continue;
        }
        if (allRules != nullptr && containsAnyPlaceholder(h.value, *allRules)) {
            continue;
        }
        if (matchedRule != nullptr && isRuleCredentialHeader(matchedRule, lowerName)) {
            continue;
        }
        out.push_back(h);
    }
    return out;
}

void stripCrossOriginCredentialHeaders(
    const EgressPolicy* policy,
    const std::optional<std::size_t>& initialRuleIndex,
    std::vector<Header>& headers) {
    const std::vector<OriginRule>* allRules = policy != nullptr ? &policy->config().rules : nullptr;
    const OriginRule* initialRule =
        (allRules != nullptr && initialRuleIndex.has_value() && *initialRuleIndex < allRules->size())
            ? &(*allRules)[*initialRuleIndex]
            : nullptr;
    std::erase_if(headers, [&](const Header& h) {
        const std::string lowerName = toLowerAscii(h.name);
        if (isAuthHeaderName(lowerName)) {
            return true;
        }
        if (allRules != nullptr && containsAnyPlaceholder(h.value, *allRules)) {
            return true;
        }
        if (initialRule != nullptr && isRuleCredentialHeader(initialRule, lowerName)) {
            return true;
        }
        return false;
    });
}

}  // namespace detail

}  // namespace nodetool::net
