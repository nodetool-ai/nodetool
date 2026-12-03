#include "provider_net.h"

#include "host/http.h"

#include <curl/curl.h>

#ifdef _WIN32
#include <winsock2.h>
#else
#include <sys/socket.h>
#include <unistd.h>
#endif

#include <algorithm>
#include <charconv>
#include <atomic>
#include <cctype>
#include <deque>
#include <span>
#include <stdexcept>
#include <thread>
#include <unordered_map>

namespace nodetool::host::web {
namespace {

struct CurlMultiDeleter { void operator()(CURLM* m) const noexcept { if (m) curl_multi_cleanup(m); } };
struct CurlEasyDeleter { void operator()(CURL* e) const noexcept { if (e) curl_easy_cleanup(e); } };
struct CurlSlistDeleter { void operator()(curl_slist* l) const noexcept { if (l) curl_slist_free_all(l); } };
using CurlMultiPtr = std::unique_ptr<CURLM, CurlMultiDeleter>;
using CurlEasyPtr = std::unique_ptr<CURL, CurlEasyDeleter>;
using CurlSlistPtr = std::unique_ptr<curl_slist, CurlSlistDeleter>;

constexpr int kMaxRedirects = 5;

std::string lower(std::string_view s) {
    std::string out(s);
    std::ranges::transform(out, out.begin(), [](unsigned char c) { return char(std::tolower(c)); });
    return out;
}

std::string trim(std::string_view s) {
    const auto first = s.find_first_not_of(" \t\r\n");
    if (first == std::string_view::npos) return {};
    const auto last = s.find_last_not_of(" \t\r\n");
    return std::string(s.substr(first, last - first + 1));
}

bool isRedirect(int status) {
    return status == 301 || status == 302 || status == 303 || status == 307 || status == 308;
}

bool isAuthHeader(const std::string& lowerName) {
    return lowerName == "authorization" || lowerName == "x-api-key" || lowerName == "x-goog-api-key" ||
           lowerName == "api-key" || lowerName == "proxy-authorization" || lowerName == "cookie";
}

// Resolves a Location value against the URL it came from.
std::string resolveLocation(const std::string& base, const std::string& location) {
    if (location.find("://") != std::string::npos) return location;
    const std::string origin = originOf(base);
    if (location.starts_with("//")) return base.substr(0, base.find("://") + 1) + location;
    if (location.starts_with("/")) return origin + location;
    auto pathEnd = base.find_first_of("?#", origin.size());
    std::string path = base.substr(origin.size(), pathEnd == std::string::npos ? std::string::npos : pathEnd - origin.size());
    path = path.substr(0, path.rfind('/') + 1);
    if (path.empty()) path = "/";
    return origin + path + location;
}

} // namespace

std::string originOf(std::string_view url) {
    const auto schemeEnd = url.find("://");
    if (schemeEnd == std::string_view::npos) return {};
    auto authEnd = url.find_first_of("/?#", schemeEnd + 3);
    if (authEnd == std::string_view::npos) authEnd = url.size();
    std::string origin = lower(url.substr(0, authEnd));
    if (origin.ends_with(":443") && origin.starts_with("https://")) origin.resize(origin.size() - 4);
    if (origin.ends_with(":80") && origin.starts_with("http://")) origin.resize(origin.size() - 3);
    if (origin.find('@') != std::string::npos) return {}; // userinfo is never allowed
    return origin;
}

EgressTable::EgressTable(std::vector<ProviderEgress> providers, PublicPolicy policy)
    : m_providers(std::move(providers)), m_policy(policy) {
    for (auto& p : m_providers) {
        for (auto& o : p.origins) o = lower(o);
        for (auto& h : p.authHeaders) h = lower(h);
        if (p.baseUrl.has_value()) {
            std::string base = p.baseUrl.value_or(std::string());
            while (base.ends_with('/')) base.pop_back();
            p.baseUrl = std::move(base);
        }
    }
}

EgressTable::Route EgressTable::classify(const std::string& url, bool publicOnly) const {
    const std::string origin = originOf(url);
    if (origin.empty()) return {};
    const auto authEnd = url.find_first_of("/?#", url.find("://") + 3);
    const std::string rest = authEnd == std::string::npos ? std::string() : url.substr(authEnd);
    for (const auto& p : publicOnly ? std::span<const ProviderEgress>() : std::span<const ProviderEgress>(m_providers)) {
        const std::string base = p.baseUrl.value_or(std::string());
        if (!base.empty() && originOf(base) == origin) {
            return {Kind::BaseUrl, url, p.providerId};
        }
        for (std::size_t i = 0; i < p.origins.size(); ++i) {
            if (p.origins[i] != origin) continue;
            if (i == 0 && !base.empty()) return {Kind::BaseUrl, base + rest, p.providerId};
            return {Kind::Provider, url, p.providerId};
        }
    }
    const bool allowed = m_policy.urlAllowed ? m_policy.urlAllowed(url) : gr::host::isSafePublicHttpsUrl(url);
    if (!allowed) return {};
    return {Kind::Public, url, {}};
}

void EgressTable::setKey(const std::string& keyName, std::optional<std::string> value) {
    std::lock_guard lock(m_mutex);
    if (value && !value->empty()) m_keys[keyName] = std::move(*value);
    else m_keys.erase(keyName);
}

std::optional<std::string> EgressTable::key(const std::string& providerId) const {
    for (const auto& p : m_providers) {
        if (p.providerId != providerId || p.keyName.empty()) continue;
        std::lock_guard lock(m_mutex);
        if (auto it = m_keys.find(p.keyName); it != m_keys.end()) return it->second;
    }
    return std::nullopt;
}

bool EgressTable::carriesKey(const std::string& providerId, const std::string& lowerHeaderName) const {
    return std::ranges::any_of(m_providers, [&](const ProviderEgress& p) {
        return p.providerId == providerId && std::ranges::find(p.authHeaders, lowerHeaderName) != p.authHeaders.end();
    });
}

namespace {

// Network thread only. One guest request across its redirect hops.
struct Stream {
    std::uint64_t id = 0;
    FetchRequest request;       // the guest's request, placeholders intact
    std::string originProvider; // provider of the first hop, empty for public
    int hops = 0;
    EgressTable::Kind kind = EgressTable::Kind::Refused;
    std::string url;            // the current hop's URL
    CurlEasyPtr easy;
    CurlSlistPtr headers;
    std::vector<uint8_t> hopBody;
    char errorBuf[CURL_ERROR_SIZE] = {};
    int status = 0;
    std::string statusText;
    std::vector<HeaderPair> respHeaders;
    std::string location;
    bool redirecting = false;
    bool headersEmitted = false;
    bool tooLarge = false;
    std::uint64_t received = 0;
    const EgressTable* table = nullptr;
    const ProviderNet::EventCallback* onEvent = nullptr;
    std::atomic<std::uint64_t>* socketsClosed = nullptr;

    void emitHeaders() {
        if (headersEmitted) return;
        headersEmitted = true;
        FetchEvent ev{.streamId = id, .kind = FetchEventKind::Headers, .status = status,
                      .statusText = statusText, .headers = respHeaders};
        (*onEvent)(std::move(ev));
    }
};

size_t onHeader(char* ptr, size_t size, size_t nmemb, void* user) {
    const size_t total = size * nmemb;
    auto* s = static_cast<Stream*>(user);
    std::string_view line(ptr, total);
    if (line.starts_with("HTTP/")) {
        s->respHeaders.clear();
        s->location.clear();
        s->statusText.clear();
        s->status = 0;
        const std::string t = trim(line);
        const auto sp1 = t.find(' ');
        if (sp1 != std::string::npos) {
            const auto sp2 = t.find(' ', sp1 + 1);
            const std::string code = t.substr(sp1 + 1, sp2 == std::string::npos ? std::string::npos : sp2 - sp1 - 1);
            std::from_chars(code.data(), code.data() + code.size(), s->status);
            if (sp2 != std::string::npos) s->statusText = trim(t.substr(sp2 + 1));
        }
        return total;
    }
    if (line == "\r\n" || line == "\n") {
        if (s->status >= 200) {
            s->redirecting = isRedirect(s->status) && !s->location.empty();
            if (!s->redirecting) s->emitHeaders();
        }
        return total;
    }
    if (const auto colon = line.find(':'); colon != std::string_view::npos) {
        std::string name = trim(line.substr(0, colon));
        std::string value = trim(line.substr(colon + 1));
        if (lower(name) == "location") s->location = value;
        if (!name.empty()) s->respHeaders.emplace_back(std::move(name), std::move(value));
    }
    return total;
}

size_t onWrite(char* ptr, size_t size, size_t nmemb, void* user) {
    const size_t total = size * nmemb;
    auto* s = static_cast<Stream*>(user);
    if (s->redirecting) return total;
    s->received += total;
    if (s->received > gr::host::kMaxHttpBodyBytes) { s->tooLarge = true; return 0; }
    s->emitHeaders();
    if (total > 0) {
        FetchEvent ev{.streamId = s->id, .kind = FetchEventKind::Chunk};
        ev.chunk.assign(reinterpret_cast<const uint8_t*>(ptr), reinterpret_cast<const uint8_t*>(ptr) + total);
        (*s->onEvent)(std::move(ev));
    }
    return total;
}

curl_socket_t openSocket(void* user, curlsocktype, curl_sockaddr* address) {
    auto* s = static_cast<Stream*>(user);
    if (s->kind == EgressTable::Kind::Public) {
        const auto& policy = s->table->policy();
        const bool allowed = policy.addressAllowed ? policy.addressAllowed(&address->addr)
                                                   : gr::host::isPublicSocketAddress(&address->addr);
        if (!allowed) return CURL_SOCKET_BAD;
    }
    return ::socket(address->family, address->socktype, address->protocol);
}

int closeSocket(void* user, curl_socket_t fd) {
    static_cast<std::atomic<std::uint64_t>*>(user)->fetch_add(1, std::memory_order_relaxed);
#ifdef _WIN32
    return ::closesocket(fd);
#else
    return ::close(fd);
#endif
}

} // namespace

struct ProviderNet::Impl {
    std::shared_ptr<const EgressTable> table;
    EventCallback onEvent;
    CurlMultiPtr multi;
    std::atomic<std::uint64_t> nextId{1};
    std::shared_ptr<NetCounters> counters;
    std::mutex mutex;
    std::deque<std::pair<std::uint64_t, FetchRequest>> opens; // guarded by mutex
    std::deque<std::uint64_t> cancels;                         // guarded by mutex
    bool stopping = false;                                     // guarded by mutex
    std::thread thread;

    Impl(const Impl&) = delete;
    Impl& operator=(const Impl&) = delete;
    Impl(std::shared_ptr<const EgressTable> t, EventCallback cb, std::shared_ptr<NetCounters> c)
        : table(std::move(t)), onEvent(std::move(cb)), counters(std::move(c)) {
        // curl_global_init is not thread-safe. It runs once per process and
        // is never undone, so one ProviderNet cannot tear down another's curl.
        static const CURLcode globalInit = curl_global_init(CURL_GLOBAL_DEFAULT);
        if (globalInit != CURLE_OK) throw std::runtime_error("curl_global_init failed");
        multi.reset(curl_multi_init());
        if (!multi) throw std::runtime_error("curl_multi_init failed");
        thread = std::thread([this] { run(); });
    }
    ~Impl() { stop(); }

    void stop() {
        {
            std::lock_guard lock(mutex);
            stopping = true;
        }
        curl_multi_wakeup(multi.get());
        if (thread.joinable()) thread.join();
    }

    void end(std::uint64_t id, bool ok, std::string message, bool aborted = false) {
        FetchEvent ev{.streamId = id, .kind = FetchEventKind::End, .ok = ok, .aborted = aborted,
                      .errorMessage = std::move(message)};
        onEvent(std::move(ev));
    }

    // Starts the stream's current hop. False: the hop was refused or failed to start.
    bool startHop(Stream& s, std::unordered_map<CURL*, std::uint64_t>& easyToId) {
        counters->requests.fetch_add(1, std::memory_order_relaxed);
        const auto route = table->classify(s.url, s.request.publicOnly);
        const bool sameProvider = s.hops == 0 || route.providerId == s.originProvider;
        if (route.kind == EgressTable::Kind::Refused) {
            counters->refused.fetch_add(1, std::memory_order_relaxed);
            end(s.id, false, "Refusing to fetch unsafe URL (must be https to a public host): " + s.url);
            return false;
        }
        if (s.hops == 0) s.originProvider = route.providerId;
        s.kind = route.kind;
        s.url = route.url;
        std::optional<std::string> key;
        if (route.kind != EgressTable::Kind::Public && sameProvider) key = table->key(route.providerId);
        const bool withKey = key.has_value();

        // The key goes only into the provider's declared auth headers, never
        // into the URL or another header. Any other header with the
        // placeholder is dropped.
        curl_slist* list = curl_slist_append(nullptr, "Expect:");
        for (const auto& [name, value] : s.request.headers) {
            const std::string lowerName = lower(name);
            const auto at = value.find(kKeyPlaceholder);
            const bool keyHeader = withKey && table->carriesKey(route.providerId, lowerName);
            if (at != std::string::npos && !keyHeader) continue;
            if (!withKey && s.hops > 0 && isAuthHeader(lowerName)) continue;
            std::string v = value;
            if (at != std::string::npos) v.replace(at, kKeyPlaceholder.size(), *key);
            const std::string line = v.empty() ? name + ";" : name + ": " + v;
            list = curl_slist_append(list, line.c_str());
        }
        s.headers.reset(list);
        s.easy.reset(curl_easy_init());
        s.status = 0;
        s.redirecting = false;
        s.errorBuf[0] = '\0';
        CURL* e = s.easy.get();
        curl_easy_setopt(e, CURLOPT_URL, s.url.c_str());
        curl_easy_setopt(e, CURLOPT_NOSIGNAL, 1L);
        curl_easy_setopt(e, CURLOPT_ERRORBUFFER, s.errorBuf);
        curl_easy_setopt(e, CURLOPT_HTTPHEADER, s.headers.get());
        curl_easy_setopt(e, CURLOPT_HEADERFUNCTION, onHeader);
        curl_easy_setopt(e, CURLOPT_HEADERDATA, &s);
        curl_easy_setopt(e, CURLOPT_WRITEFUNCTION, onWrite);
        curl_easy_setopt(e, CURLOPT_WRITEDATA, &s);
        curl_easy_setopt(e, CURLOPT_OPENSOCKETFUNCTION, openSocket);
        curl_easy_setopt(e, CURLOPT_OPENSOCKETDATA, &s);
        curl_easy_setopt(e, CURLOPT_CLOSESOCKETFUNCTION, closeSocket);
        curl_easy_setopt(e, CURLOPT_CLOSESOCKETDATA, &counters->socketsClosed);
        curl_easy_setopt(e, CURLOPT_FOLLOWLOCATION, 0L);
        curl_easy_setopt(e, CURLOPT_PROXY, "");
        const char* protocols = route.kind == EgressTable::Kind::BaseUrl ? "http,https"
                              : route.kind == EgressTable::Kind::Public ? table->policy().protocols : "https";
        curl_easy_setopt(e, CURLOPT_PROTOCOLS_STR, protocols);
        curl_easy_setopt(e, CURLOPT_ACCEPT_ENCODING, "");
        curl_easy_setopt(e, CURLOPT_CONNECTTIMEOUT_MS, 15000L);
        if (s.request.method == "HEAD") {
            curl_easy_setopt(e, CURLOPT_NOBODY, 1L);
        } else if (s.request.method != "GET" || !s.request.body.empty()) {
            s.hopBody = s.request.body;
            curl_easy_setopt(e, CURLOPT_CUSTOMREQUEST, s.request.method.c_str());
            curl_easy_setopt(e, CURLOPT_POSTFIELDS, s.hopBody.empty() ? "" : reinterpret_cast<const char*>(s.hopBody.data()));
            curl_easy_setopt(e, CURLOPT_POSTFIELDSIZE_LARGE, static_cast<curl_off_t>(s.hopBody.size()));
        }
        if (curl_multi_add_handle(multi.get(), e) != CURLM_OK) {
            end(s.id, false, "curl_multi_add_handle failed");
            return false;
        }
        easyToId[e] = s.id;
        return true;
    }

    void run() {
        std::unordered_map<std::uint64_t, std::unique_ptr<Stream>> streams;
        std::unordered_map<CURL*, std::uint64_t> easyToId;
        auto drop = [&](std::uint64_t id) {
            auto it = streams.find(id);
            if (it == streams.end()) return;
            if (it->second->easy) {
                easyToId.erase(it->second->easy.get());
                curl_multi_remove_handle(multi.get(), it->second->easy.get());
            }
            streams.erase(it);
        };
        for (;;) {
            std::deque<std::pair<std::uint64_t, FetchRequest>> newOpens;
            std::deque<std::uint64_t> newCancels;
            bool stopNow = false;
            {
                std::lock_guard lock(mutex);
                newOpens.swap(opens);
                newCancels.swap(cancels);
                stopNow = stopping;
            }
            for (auto& [id, req] : newOpens) {
                auto s = std::make_unique<Stream>();
                s->id = id;
                s->url = req.url;
                s->request = std::move(req);
                s->table = table.get();
                s->onEvent = &onEvent;
                auto* raw = s.get();
                streams.emplace(id, std::move(s));
                if (!startHop(*raw, easyToId)) streams.erase(id);
            }
            // After the opens: a cancel can name a stream opened in this batch.
            // No hop has run yet, so a cancelled stream sends nothing.
            for (auto id : newCancels) {
                if (!streams.contains(id)) continue;
                drop(id);
                end(id, false, "The operation was aborted.", true);
            }
            if (stopNow) break;
            int running = 0;
            curl_multi_perform(multi.get(), &running);
            int left = 0;
            while (CURLMsg* msg = curl_multi_info_read(multi.get(), &left)) {
                if (msg->msg != CURLMSG_DONE) continue;
                CURL* e = msg->easy_handle;
                const CURLcode res = msg->data.result;
                auto idIt = easyToId.find(e);
                if (idIt == easyToId.end()) { curl_multi_remove_handle(multi.get(), e); continue; }
                const auto id = idIt->second;
                easyToId.erase(idIt);
                curl_multi_remove_handle(multi.get(), e);
                Stream& s = *streams.at(id);
                if (res == CURLE_OK && s.redirecting) {
                    if (++s.hops > kMaxRedirects) { end(id, false, "too many redirects"); streams.erase(id); continue; }
                    s.url = resolveLocation(s.url, s.location);
                    if (s.status == 303 || ((s.status == 301 || s.status == 302) && s.request.method == "POST")) {
                        s.request.method = "GET";
                        s.request.body.clear();
                        std::erase_if(s.request.headers, [](const HeaderPair& h) {
                            auto n = lower(h.first);
                            return n == "content-type" || n == "content-length";
                        });
                    }
                    s.easy.reset();
                    if (!startHop(s, easyToId)) streams.erase(id);
                    continue;
                }
                if (res == CURLE_OK) {
                    if (s.status == 0) {
                        long code = 0;
                        curl_easy_getinfo(e, CURLINFO_RESPONSE_CODE, &code);
                        s.status = static_cast<int>(code);
                    }
                    s.emitHeaders();
                    end(id, true, {});
                } else if (s.tooLarge) {
                    end(id, false, "response body is larger than 512 MiB");
                } else if (res == CURLE_COULDNT_CONNECT && s.kind == EgressTable::Kind::Public && s.errorBuf[0] == '\0') {
                    end(id, false, "Refusing to fetch unsafe URL (must be https to a public host): " + s.url);
                } else {
                    end(id, false, s.errorBuf[0] ? std::string(s.errorBuf) : curl_easy_strerror(res));
                }
                streams.erase(id);
            }
            curl_multi_poll(multi.get(), nullptr, 0, 250, nullptr);
        }
        for (auto& [id, s] : streams) {
            if (s->easy) curl_multi_remove_handle(multi.get(), s->easy.get());
        }
        streams.clear();
    }
};

ProviderNet::ProviderNet(std::shared_ptr<const EgressTable> table, EventCallback onEvent,
                         std::shared_ptr<NetCounters> counters)
    : m_impl(std::make_unique<Impl>(std::move(table), std::move(onEvent), std::move(counters))) {}

ProviderNet::~ProviderNet() = default;

std::uint64_t ProviderNet::open(FetchRequest request) {
    const auto id = m_impl->nextId.fetch_add(1, std::memory_order_relaxed);
    {
        std::lock_guard lock(m_impl->mutex);
        if (m_impl->stopping) throw std::runtime_error("provider net is shut down");
        m_impl->opens.emplace_back(id, std::move(request));
    }
    curl_multi_wakeup(m_impl->multi.get());
    return id;
}

void ProviderNet::cancel(std::uint64_t streamId) {
    {
        std::lock_guard lock(m_impl->mutex);
        m_impl->cancels.push_back(streamId);
    }
    curl_multi_wakeup(m_impl->multi.get());
}

void ProviderNet::shutdown() { m_impl->stop(); }

NetStats ProviderNet::stats() const {
    return m_impl->counters->snapshot();
}

} // namespace nodetool::host::web
