// Provider net: the curl_multi network thread of the provider guest (design
// section 7.9, D21, D22). Every guest request is classified by the egress
// table, keys are added only on a provider's own origins, and redirects are
// followed here, one checked hop at a time.
#pragma once

#include <atomic>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <utility>
#include <vector>

struct sockaddr;

namespace nodetool::host::web {

using HeaderPair = std::pair<std::string, std::string>;

// The value the guest holds in place of every key.
inline constexpr std::string_view kKeyPlaceholder = "host-injected";

// The origins of one provider. Immutable after open.
struct ProviderEgress {
    std::string providerId;
    std::string keyName;              // empty: the provider needs no key
    std::vector<std::string> origins; // https://host[:port], lowercase
    std::optional<std::string> baseUrl; // user-set origin that replaces origins.front()
    std::vector<std::string> authHeaders; // the only headers that get the key, lowercase
};

// The rule for a URL outside every provider's origins: safeFetch (F66).
// Tests replace it to reach a loopback server. Guest code cannot choose it.
struct PublicPolicy {
    const char* protocols = "https";
    bool (*urlAllowed)(const std::string& url) = nullptr;       // null: https to a public host
    bool (*addressAllowed)(const sockaddr* address) = nullptr;  // null: public addresses only
};

// Thread-safe. The table is immutable; keys are guarded by a mutex.
class EgressTable {
public:
    enum class Kind : std::uint8_t { Provider, BaseUrl, Public, Refused };
    struct Route {
        Kind kind = Kind::Refused;
        std::string url;          // the URL to request, after a base-URL rewrite
        std::string providerId;   // Provider and BaseUrl only
    };
    EgressTable(std::vector<ProviderEgress> providers, PublicPolicy policy);
    // publicOnly: every URL takes the public rule, as for web_fetch.
    Route classify(const std::string& url, bool publicOnly = false) const;
    void setKey(const std::string& keyName, std::optional<std::string> value);
    std::optional<std::string> key(const std::string& providerId) const;
    bool carriesKey(const std::string& providerId, const std::string& lowerHeaderName) const;
    const PublicPolicy& policy() const noexcept { return m_policy; }
private:
    std::vector<ProviderEgress> m_providers;
    PublicPolicy m_policy;
    mutable std::mutex m_mutex;
    std::map<std::string, std::string> m_keys; // guarded by m_mutex
};

std::string originOf(std::string_view url);

struct FetchRequest {
    std::string method = "GET";
    std::string url;
    std::vector<HeaderPair> headers;
    std::vector<uint8_t> body;
    bool publicOnly = false; // never a provider route and never a key
};

enum class FetchEventKind : std::uint8_t { Headers, Chunk, End };

struct FetchEvent {
    std::uint64_t streamId = 0;
    FetchEventKind kind = FetchEventKind::End;
    int status = 0;
    std::string statusText;
    std::vector<HeaderPair> headers;
    std::vector<uint8_t> chunk;
    bool ok = true;
    bool aborted = false;
    std::string errorMessage;
};

// What Provider net reports for tests and benches. Thread-safe copy.
struct NetStats {
    std::uint64_t requests = 0;   // hops started
    std::uint64_t refused = 0;    // hops refused by the egress table
    std::uint64_t socketsClosed = 0;
};

// Thread-safe: relaxed atomic counters that any thread can read.
struct NetCounters {
    std::atomic<std::uint64_t> requests{0}, refused{0}, socketsClosed{0};
    NetStats snapshot() const noexcept {
        return {requests.load(std::memory_order_relaxed), refused.load(std::memory_order_relaxed),
                socketsClosed.load(std::memory_order_relaxed)};
    }
};

// Thread-safe: open, cancel and shutdown hand work to the network thread
// through a mutex-guarded queue and curl_multi_wakeup. Every curl handle is
// created, used and destroyed on the network thread. The event callback runs
// on the network thread and must hand events off.
class ProviderNet {
public:
    using EventCallback = std::function<void(FetchEvent)>;
    ProviderNet(std::shared_ptr<const EgressTable> table, EventCallback onEvent,
                std::shared_ptr<NetCounters> counters = std::make_shared<NetCounters>());
    ~ProviderNet();
    ProviderNet(const ProviderNet&) = delete;
    ProviderNet& operator=(const ProviderNet&) = delete;
    std::uint64_t open(FetchRequest request);
    void cancel(std::uint64_t streamId);
    void shutdown();
    NetStats stats() const;
private:
    struct Impl;
    std::unique_ptr<Impl> m_impl;
};

} // namespace nodetool::host::web
