#pragma once

#include <nodetool/net/client.h>
#include <nodetool/net/egress.h>
#include <nodetool/session/transport.h>

#include <algorithm>
#include <cctype>
#include <cstdio>
#include <map>
#include <memory>
#include <stop_token>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::session::detail {

inline std::string toLowerAsciiUtil(std::string_view s) {
    std::string out(s);
    std::ranges::transform(out, out.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return out;
}

inline bool isCredentialHeaderName(std::string_view name) {
    const std::string lower = toLowerAsciiUtil(name);
    return net::isAuthHeaderName(lower) || lower == "authorization" ||
           lower == "proxy-authorization" || lower == "cookie";
}

inline bool hasCredentialHeaders(const std::map<std::string, std::string>& headers) {
    return std::ranges::any_of(headers, [](const auto& kv) { return isCredentialHeaderName(kv.first); });
}

inline bool policyHasCredentials(const std::shared_ptr<const net::EgressPolicy>& policy) {
    if (!policy) return false;
    for (const auto& rule : policy->config().rules) {
        if (!rule.injectedHeaders.empty() || !rule.secretName.empty() ||
            !rule.keyPlaceholder.empty() || !rule.authHeaders.empty()) {
            return true;
        }
    }
    return false;
}

// Intersects a mandatory EgressPolicy (e.g. loopbackOnly) with an optional caller EgressPolicy.
// Both URL classification and resolved socket peer address checks MUST pass BOTH policies;
// a caller policy can only FURTHER restrict admission and can NEVER weaken mandatory checks.
inline std::shared_ptr<const net::EgressPolicy> intersectEgress(
    std::shared_ptr<const net::EgressPolicy> mandatory,
    std::shared_ptr<const net::EgressPolicy> caller,
    std::string urlForAddr) {
    if (!caller) return mandatory;
    if (!mandatory) return caller;

    net::EgressConfig cfg;
    cfg.publicMode = net::PublicEgressMode::AllowAll;
    cfg.allowedSchemes = {"http", "https", "ws", "wss"};
    cfg.allowLoopback = true;
    cfg.allowPrivateIp = false;
    cfg.urlAllowed = [mandatory, caller](std::string_view url) -> bool {
        try {
            const auto mRoute = mandatory->classify(url);
            if (mRoute.kind == net::EgressRoute::Kind::Refused) return false;
            const auto cRoute = caller->classify(url);
            if (cRoute.kind == net::EgressRoute::Kind::Refused) return false;
            if (!cRoute.url.empty() && cRoute.url != url) {
                const auto mRewritten = mandatory->classify(cRoute.url);
                if (mRewritten.kind == net::EgressRoute::Kind::Refused) return false;
            }
            return true;
        } catch (...) {
            return false;
        }
    };
    cfg.addressAllowed = [mandatory, caller, urlForAddr = std::move(urlForAddr)](const sockaddr* addr) -> bool {
        if (addr == nullptr) return false;
        try {
            const auto mRoute = mandatory->classify(urlForAddr);
            if (mRoute.kind == net::EgressRoute::Kind::Refused || !mandatory->isAddressAllowed(mRoute, addr)) {
                return false;
            }
            const auto cRoute = caller->classify(urlForAddr);
            if (cRoute.kind == net::EgressRoute::Kind::Refused || !caller->isAddressAllowed(cRoute, addr)) {
                return false;
            }
            return true;
        } catch (...) {
            return false;
        }
    };
    return std::make_shared<net::EgressPolicy>(std::move(cfg));
}

// Composes a mandatory policy with an optional caller policy. When both are present and
// `applyCallerHeaders` is true, evaluates caller URL rewrites and per-origin header injection /
// secret substitution (only when both policies admit the URL) while returning an intersected
// EgressPolicy that enforces BOTH policies on URL classification and resolved socket peer checks.
inline std::shared_ptr<const net::EgressPolicy> applyComposedEgress(
    std::shared_ptr<const net::EgressPolicy> mandatory,
    std::shared_ptr<const net::EgressPolicy> caller,
    std::string& url,
    std::vector<net::Header>& headers,
    bool applyCallerHeaders) {
    if (!mandatory) return caller;
    if (!caller) return mandatory;

    if (applyCallerHeaders) {
        try {
            const auto mRoute = mandatory->classify(url);
            const auto cRoute = caller->classify(url);
            if (mRoute.kind != net::EgressRoute::Kind::Refused &&
                cRoute.kind != net::EgressRoute::Kind::Refused) {
                bool rewrittenAllowed = true;
                if (!cRoute.url.empty() && cRoute.url != url) {
                    const auto mRewritten = mandatory->classify(cRoute.url);
                    rewrittenAllowed = (mRewritten.kind != net::EgressRoute::Kind::Refused);
                }
                if (rewrittenAllowed) {
                    headers = caller->buildHopHeaders(cRoute, headers, false, cRoute.ruleIndex, cRoute.origin);
                    if (!cRoute.url.empty() && cRoute.url != url) {
                        url = cRoute.url;
                    }
                }
            }
        } catch (const std::exception& error) {
            // Fail closed: leave headers unmodified and let composed classify/addressAllowed refuse.
            std::fprintf(stderr, "nodetool::session: caller egress evaluation threw: %s\n", error.what());
        } catch (...) {
            std::fprintf(stderr, "nodetool::session: caller egress evaluation threw an unknown exception\n");
        }
    }

    return intersectEgress(std::move(mandatory), std::move(caller), url);
}

// Internal identity exchange helpers allowing ServerSession::pinnedRequest to force mandatory
// loopback enforcement on plaintext credentialed sessions without stripping caller OriginRules
// needed for Step 2 header injection.
Op<Response> pinnedIdentityExchangeImpl(nodetool::net::Client& client,
                                        Request request,
                                        std::string expectedInstance,
                                        int timeoutMs,
                                        std::stop_token stop,
                                        bool forceLoopback);

Result<Response> pinnedIdentityRequestImpl(nodetool::net::Client& client,
                                           const Request& request,
                                           std::string_view expectedInstance,
                                           int timeoutMs,
                                           std::stop_token stop,
                                           bool forceLoopback);

} // namespace nodetool::session::detail
