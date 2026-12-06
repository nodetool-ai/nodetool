#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

struct sockaddr;

namespace nodetool::net {

// Immutable key-value HTTP header pair.
struct Header {
    std::string name;
    std::string value;
};

// Default placeholder substituted when injecting provider secrets into declared auth headers.
inline constexpr std::string_view kKeyPlaceholder = "host-injected";

// Stateless URL and address helpers. Thread-safe.
std::string originOf(std::string_view url);
std::string resolveRedirectUrl(std::string_view baseUrl, std::string_view location);
bool isAuthHeaderName(std::string_view headerName) noexcept;
bool isBlockedIpLiteral(std::string_view host);
bool isLoopbackIpLiteral(std::string_view host);
bool isSafePublicHttpsUrl(std::string_view url);
bool isPublicSocketAddress(const sockaddr* address) noexcept;
bool isLoopbackSocketAddress(const sockaddr* address) noexcept;

// How URLs outside explicit OriginRules are handled.
enum class PublicEgressMode : std::uint8_t {
    Deny,             // Strict allowlist: only URLs matching an OriginRule are permitted.
    PublicHttpsOnly,  // safeFetch policy: https:// to public unicast hosts only.
    AllowAll,         // Permits configured schemes subject to loopback/private flags and hooks.
};

// Per-origin header injection entry. Immutable value.
struct InjectedHeader {
    std::string name;         // Wire header name, e.g. "Authorization" or "x-api-key"
    std::string value;        // Literal value used when secretName is empty
    std::string secretName;   // Optional dynamic key looked up in EgressPolicy::secret()
    std::string valuePrefix;  // Prepended to the secret value (e.g. "Bearer ")
};

// One allowlisted origin group (e.g. a provider, remote server, or local loopback server).
// Immutable after EgressPolicy construction.
struct OriginRule {
    std::string id;                         // Optional logical group id (e.g. "openai")
    std::vector<std::string> origins;       // Normalized origins: "scheme://host[:port]"
    std::optional<std::string> baseUrl;     // Optional override replacing origins.front()
    std::vector<std::string> pathPrefixes;  // Empty = any path; non-empty = URL path must match
    bool allowLoopback = false;             // Enabled automatically if an explicit origin/baseUrl is loopback
    bool allowPrivateIp = false;            // Enabled automatically if an explicit origin/baseUrl is private IP
    // Placeholder substitution (for untrusted/guest callers that hold a placeholder instead of a key):
    std::string secretName;                 // Key looked up in EgressPolicy::secret()
    std::vector<std::string> authHeaders;   // Lowercase header names allowed to carry the key
    std::string keyPlaceholder;             // Non-empty: substitute in authHeaders, drop in other headers
    // Direct per-origin injection (added only on matching origin, never across cross-origin redirects):
    std::vector<InjectedHeader> injectedHeaders;
};

// Policy configuration passed to EgressPolicy. Immutable value.
struct EgressConfig {
    PublicEgressMode publicMode = PublicEgressMode::PublicHttpsOnly;
    std::vector<OriginRule> rules;
    // Empty derives defaults from publicMode ("https" for PublicHttpsOnly, "http"+"https" for AllowAll).
    std::vector<std::string> allowedSchemes;
    bool allowLoopback = false;
    bool allowPrivateIp = false;
    // Optional overrides for public-mode URL and socket address checks.
    std::function<bool(std::string_view url)> urlAllowed;
    std::function<bool(const sockaddr* address)> addressAllowed;
};

// Classification result for one HTTP hop. Immutable value.
struct EgressRoute {
    enum class Kind : std::uint8_t { Refused, Rule, BaseUrl, Public };

    Kind kind = Kind::Refused;
    std::string url;
    std::string origin;
    std::string ruleId;
    std::optional<std::size_t> ruleIndex;
    bool allowHttp = false;
    bool allowLoopback = false;
    bool allowPrivateIp = false;
    std::string refusalReason;
};

// Thread-safe. Rules and configuration are immutable after construction;
// m_mutex guards m_secrets.
class EgressPolicy {
public:
    explicit EgressPolicy(EgressConfig config = {});
    ~EgressPolicy() = default;
    EgressPolicy(const EgressPolicy&) = delete;
    EgressPolicy& operator=(const EgressPolicy&) = delete;

    static std::shared_ptr<EgressPolicy> publicHttps();
    static std::shared_ptr<EgressPolicy> allowlist(std::vector<OriginRule> rules);
    static std::shared_ptr<EgressPolicy> loopbackOnly(std::vector<std::string> pathPrefixes = {});

    // Classify `url`. When `publicOnly` is true, explicit OriginRules are skipped
    // and no secrets or auth headers are injected.
    EgressRoute classify(std::string_view url, bool publicOnly = false) const;

    // Socket-level address verification for a previously classified route.
    bool isAddressAllowed(const EgressRoute& route, const sockaddr* address) const;

    // Thread-safe secret store for dynamic per-origin auth injection.
    void setSecret(std::string name, std::optional<std::string> value);
    std::optional<std::string> secret(std::string_view name) const;

    // Builds outgoing wire headers for a single hop, applying per-origin auth injection
    // and placeholder substitution while stripping credentials across cross-origin redirects.
    std::vector<Header> buildHopHeaders(
        const EgressRoute& route,
        const std::vector<Header>& requestHeaders,
        bool isRedirectHop,
        const std::optional<std::size_t>& initialRuleIndex,
        std::string_view initialOrigin) const;

    const EgressConfig& config() const noexcept { return m_config; }

private:
    EgressConfig m_config;
    mutable std::mutex m_mutex;
    std::map<std::string, std::string, std::less<>> m_secrets;  // guarded by m_mutex
};

namespace detail {

// Locale-independent ASCII case folding ('A'-'Z' -> 'a'-'z').
constexpr char toLowerAsciiChar(char c) noexcept {
    return (c >= 'A' && c <= 'Z') ? static_cast<char>(c - 'A' + 'a') : c;
}

inline std::string toLowerAscii(std::string_view s) {
    std::string out(s);
    for (char& c : out) {
        c = toLowerAsciiChar(c);
    }
    return out;
}

constexpr bool equalsIgnoreCaseAscii(std::string_view a, std::string_view b) noexcept {
    if (a.size() != b.size()) {
        return false;
    }
    for (std::size_t i = 0; i < a.size(); ++i) {
        if (toLowerAsciiChar(a[i]) != toLowerAsciiChar(b[i])) {
            return false;
        }
    }
    return true;
}

}  // namespace detail

}  // namespace nodetool::net
