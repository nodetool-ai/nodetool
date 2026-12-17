#include <nodetool/core/stop_link.h>
#include <nodetool/media/remote.h>
#include <nodetool/net/egress.h>

#include <nlohmann/json.hpp>

#ifndef _WIN32
#include <sys/stat.h>
#include <unistd.h>
#endif

#include <algorithm>
#include <array>
#include <cctype>
#include <charconv>
#include <cmath>
#include <condition_variable>
#include <cstdlib>
#include <fstream>
#include <random>
#include <set>
#include <string_view>

namespace nodetool::media::remote {
namespace {
namespace fs = std::filesystem;
using Json = nlohmann::json;

constexpr std::size_t kMaxMetadataResponseBytes = std::size_t{8} << 20U;

std::string refKey(const MediaRef& ref) { return std::to_string(static_cast<unsigned>(ref.kind)) + ":" + ref.id; }

std::string header(const Response& response, const std::string& name) {
    const auto found = response.headers.find(name);
    return found == response.headers.end() ? std::string{} : found->second;
}

// A handler that a rejected post and a throwing job can both reach runs once.
template<class Arg> void fire(const std::shared_ptr<std::function<void(Arg)>>& handler, Arg value) {
    if (auto call = std::exchange(*handler, {})) call(std::move(value));
}

bool permanent(const Error& error) { return error.code == Errc::NotFound || error.code == Errc::NotGranted; }

std::optional<std::uint64_t> parseUint64(std::string_view text) {
    if (text.empty()) return std::nullopt;
    std::uint64_t value = 0;
    const auto [ptr, ec] = std::from_chars(text.data(), text.data() + text.size(), value);
    if (ec != std::errc{} || ptr != text.data() + text.size()) return std::nullopt;
    return value;
}

std::optional<std::uint64_t> sizeOf(const Json& value) {
    if (value.is_number_unsigned()) {
        const auto v = value.get<std::uint64_t>();
        return v <= 9007199254740991ULL ? std::optional<std::uint64_t>(v) : std::nullopt;
    }
    if (value.is_number_integer()) {
        const auto v = value.get<std::int64_t>();
        if (v < 0 || static_cast<std::uint64_t>(v) > 9007199254740991ULL) return std::nullopt;
        return static_cast<std::uint64_t>(v);
    }
    if (value.is_number_float()) {
        const auto d = value.get<double>();
        if (!std::isfinite(d) || d < 0.0 || d > 9007199254740991.0 || std::floor(d) != d) return std::nullopt;
        return static_cast<std::uint64_t>(d);
    }
    return std::nullopt;
}

std::string stringField(const Json& object, const char* key) {
    if (!object.is_object()) return {};
    const auto it = object.find(key);
    if (it == object.end() || !it->is_string()) return {};
    return it->get<std::string>();
}

bool boolField(const Json& object, const char* key) {
    if (!object.is_object()) return false;
    const auto it = object.find(key);
    return it != object.end() && it->is_boolean() && it->get<bool>();
}

double doubleField(const Json& object, const char* key, double fallback) {
    if (!object.is_object()) return fallback;
    const auto it = object.find(key);
    if (it == object.end() || !it->is_number()) return fallback;
    return it->get<double>();
}

Error statusError(int status) {
    return {status == 404 ? Errc::NotFound : status == 401 || status == 403 ? Errc::Unauthorized : Errc::Offline,
            "HTTP " + std::to_string(status), {}, status >= 500};
}

Result<Json> trpc(Result<Response> response) {
    if (!response) return response.error();
    const auto parsed = Json::parse(response.value().body, nullptr, false);
    if (parsed.is_object() && parsed.contains("error") && parsed["error"].is_object()) {
        const auto& error = parsed["error"];
        std::string code;
        if (error.contains("data") && error["data"].is_object()) code = stringField(error["data"], "code");
        return Error{code == "NOT_FOUND" ? Errc::NotFound : code == "FORBIDDEN" ? Errc::NotGranted :
            code == "UNAUTHORIZED" ? Errc::Unauthorized : code == "WRONG_SERVER" ? Errc::WrongServer : Errc::Internal,
            stringField(error, "message"), {}};
    }
    if (response.value().status != 200) return statusError(response.value().status);
    if (!parsed.is_object() || !parsed.contains("result") || !parsed["result"].is_object() ||
        !parsed["result"].contains("data")) {
        return Error{Errc::Corrupt, "missing tRPC result.data", {}};
    }
    return parsed["result"]["data"];
}

using nodetool::StopLink;

bool isUnreservedUrlChar(unsigned char c) noexcept {
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
           c == '-' || c == '_' || c == '.' || c == '~';
}

std::string percentEncode(std::string_view input, std::string_view exclude = {}) {
    constexpr std::string_view hex = "0123456789ABCDEF";
    std::string out;
    out.reserve(input.size());
    for (unsigned char c : input) {
        if (isUnreservedUrlChar(c) || exclude.find(static_cast<char>(c)) != std::string_view::npos) {
            out.push_back(static_cast<char>(c));
        } else {
            out.push_back('%');
            out.push_back(hex[(c >> 4U) & 0x0FU]);
            out.push_back(hex[c & 0x0FU]);
        }
    }
    return out;
}

int hexValue(char c) noexcept {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
    if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
    return -1;
}

std::string percentDecode(std::string_view input) {
    std::string out;
    out.reserve(input.size());
    for (std::size_t i = 0; i < input.size(); ++i) {
        if (input[i] == '%' && i + 2 < input.size()) {
            const int hi = hexValue(input[i + 1]);
            const int lo = hexValue(input[i + 2]);
            if (hi >= 0 && lo >= 0) {
                out.push_back(static_cast<char>((hi << 4) | lo));
                i += 2;
                continue;
            }
        }
        out.push_back(input[i]);
    }
    return out;
}

std::string queryParam(std::string_view url, std::string_view name) {
    const auto qPos = url.find('?');
    if (qPos == std::string_view::npos) return {};
    const auto hashPos = url.find('#', qPos + 1);
    const auto query = url.substr(qPos + 1, hashPos == std::string_view::npos ? std::string_view::npos : hashPos - qPos - 1);
    std::size_t pos = 0;
    while (pos <= query.size()) {
        const auto amp = query.find('&', pos);
        const auto pair = query.substr(pos, amp == std::string_view::npos ? std::string_view::npos : amp - pos);
        const auto eq = pair.find('=');
        const auto key = eq == std::string_view::npos ? pair : pair.substr(0, eq);
        if (percentDecode(key) == name) {
            return eq == std::string_view::npos ? std::string{} : percentDecode(pair.substr(eq + 1));
        }
        if (amp == std::string_view::npos) break;
        pos = amp + 1;
    }
    return {};
}

// Immutable parsed base URL components.
struct BaseUrl {
    std::string raw;
    std::string scheme;
    std::string host;
    std::uint16_t port = 0;
    std::string origin;
    bool loopback = false;
};

std::optional<BaseUrl> parseBaseUrl(std::string_view url) {
    const std::string origin = net::originOf(url);
    if (origin.empty()) return std::nullopt;
    const auto sep = origin.find("://");
    if (sep == std::string::npos) return std::nullopt;
    BaseUrl parsed;
    parsed.raw = std::string(url);
    parsed.origin = origin;
    parsed.scheme = origin.substr(0, sep);
    if (parsed.scheme != "http" && parsed.scheme != "https") return std::nullopt;

    const std::string_view authority = std::string_view(origin).substr(sep + 3);
    std::string_view hostPart;
    std::string_view portPart;
    if (!authority.empty() && authority.front() == '[') {
        const auto close = authority.find(']');
        if (close == std::string_view::npos) return std::nullopt;
        hostPart = authority.substr(1, close - 1);
        if (close + 1 < authority.size()) {
            if (authority[close + 1] != ':') return std::nullopt;
            portPart = authority.substr(close + 2);
        }
    } else if (const auto colon = authority.rfind(':'); colon != std::string_view::npos) {
        hostPart = authority.substr(0, colon);
        portPart = authority.substr(colon + 1);
    } else {
        hostPart = authority;
    }
    if (hostPart.empty()) return std::nullopt;
    parsed.host = std::string(hostPart);
    if (portPart.empty()) {
        parsed.port = parsed.scheme == "https" ? 443 : 80;
    } else {
        const auto portVal = parseUint64(portPart);
        if (!portVal || *portVal == 0 || *portVal > 65535) return std::nullopt;
        parsed.port = static_cast<std::uint16_t>(*portVal);
    }
    parsed.loopback = net::isLoopbackIpLiteral(parsed.host);
    return parsed;
}

std::string resolveUrl(std::string_view base, std::string_view relative) {
    return net::resolveRedirectUrl(base, relative);
}

std::string queryUrl(const BaseUrl& base, std::string_view procedure, const Json& input) {
    const std::string encoded = percentEncode(input.dump());
    return resolveUrl(base.raw, "/trpc/" + std::string(procedure) + "?input=" + encoded);
}

std::string serverKey(const BaseUrl& base) {
    const std::string origin = base.scheme + "://" + base.host + ":" + std::to_string(base.port);
    std::string host = base.host;
    std::ranges::replace(host, ':', '_');
    std::string prefix = base.scheme + "_" + host + "_" + std::to_string(base.port);
    if (prefix.size() > 46) prefix.resize(46);
    return prefix + "-" + cache::digest(origin).substr(0, 16);
}

std::string generateNonceHex() {
    constexpr std::string_view hex = "0123456789abcdef";
    std::random_device random;
    std::string nonce;
    nonce.reserve(64);
    for (int i = 0; i != 8; ++i) {
        const std::uint32_t word = random();
        for (int shift = 28; shift >= 0; shift -= 4) {
            nonce.push_back(hex[(word >> static_cast<unsigned>(shift)) & 0x0FU]);
        }
    }
    return nonce;
}

std::optional<std::string> readSmallFile(const fs::path& file, std::size_t maxBytes) {
    std::ifstream input(file, std::ios::binary);
    if (!input) return std::nullopt;
    std::string contents;
    contents.resize(maxBytes + 1);
    input.read(contents.data(), static_cast<std::streamsize>(contents.size()));
    const auto count = static_cast<std::size_t>(input.gcount());
    if (count > maxBytes) return std::nullopt;
    contents.resize(count);
    return contents;
}

bool hasParentSegment(std::string_view key) noexcept {
    std::size_t pos = 0;
    while (pos <= key.size()) {
        const auto slash = key.find('/', pos);
        const auto segment = key.substr(pos, slash == std::string_view::npos ? std::string_view::npos : slash - pos);
        if (segment == "..") return true;
        if (slash == std::string_view::npos) break;
        pos = slash + 1;
    }
    return false;
}

// Thread-safe active-job counter for draining a single store's work on an external Lane.
struct JobCounter {
    std::mutex mutex;
    std::condition_variable cv;
    std::size_t active = 0;

    void enter() {
        std::lock_guard lock(mutex);
        ++active;
    }
    void leave() {
        std::lock_guard lock(mutex);
        if (active > 0) {
            --active;
            if (active == 0) cv.notify_all();
        }
    }
    bool waitIdle(std::chrono::steady_clock::time_point deadline) {
        std::unique_lock lock(mutex);
        if (deadline == std::chrono::steady_clock::time_point::max()) {
            cv.wait(lock, [&] { return active == 0; });
            return true;
        }
        return cv.wait_until(lock, deadline, [&] { return active == 0; });
    }
};

// RAII job guard ensuring counter->leave() runs on normal exit, exception, or lane rejection.
struct JobGuard {
    std::shared_ptr<JobCounter> counter;
    explicit JobGuard(std::shared_ptr<JobCounter> c) : counter(std::move(c)) {
        if (counter) counter->enter();
    }
    ~JobGuard() {
        if (counter) counter->leave();
    }
    JobGuard(const JobGuard&) = delete;
    JobGuard& operator=(const JobGuard&) = delete;
};

// Part-file writes and bitmap sync of ranged entries run on Work. A job that Work refuses
// (Busy or stopped) runs on the calling thread, so an entry never stalls.
std::function<void(Priority, std::function<void()>)> filePost(const std::shared_ptr<Lane>& lane,
                                                              const std::shared_ptr<JobCounter>& counter) {
    return [weak = std::weak_ptr<Lane>(lane), counter](Priority priority, std::function<void()> job) {
        auto shared = std::make_shared<std::function<void()>>(std::move(job));
        auto work = weak.lock();
        if (!work) { (*shared)(); return; }
        auto guard = std::make_shared<JobGuard>(counter);
        if (!work->post(priority, [shared, guard](std::stop_token) { (*shared)(); })) {
            guard.reset();
            (*shared)();
        }
    };
}

// Immutable after resolution. localPath is exclusively from storage.localPaths or local file refs.
struct Representation {
    cache::Key key;
    std::string url;
    // The SHA-256 the whole file must have, or empty. A workspace game asset is
    // named by its digest, so its bytes are checked before the cache keeps them.
    std::string sha256;
    fs::path localPath;
    std::optional<double> modifiedAt;
    std::string cacheKey;
};

// Immutable resolution snapshot once stored under State's mutex.
struct Resolved {
    Representation original;
    std::optional<Representation> proxy, thumbnail;
};

// Receiver thread only during delivery. Store mutex guards the weak listener list.
struct Watch {
    std::weak_ptr<Receiver> receiver;
    std::function<void(const MediaProgress&)> callback;
};

// Immutable queued request. Work owns the authorizer and Net owns its resulting request.
struct PendingRequest { Request request; Sink sink; Reply reply; std::stop_token opStop = {}; };

// Thread-safe. mutex guards grants, resolution, proof, authorizer queue and admission.
struct State : std::enable_shared_from_this<State> {
    State(BaseUrl baseUrl, Options options, MediaGrants initial)
        : base(std::move(baseUrl)),
          grants(std::move(initial)),
          authorizer(std::move(options.authorizer)),
          token(std::move(options.token)),
          folders(std::move(options.sharedFolders)),
          ownsLane(!options.work),
          jobCounter(std::make_shared<JobCounter>()),
          work(options.work ? std::move(options.work) : std::make_shared<Lane>(options.workThreads ? options.workThreads : Lane::workThreads())),
          cache(cache::Options{std::move(options.cacheRoot), serverKey(base),
              !options.accountKey.empty() ? "account-" + cache::digest(options.accountKey).substr(0, 24) :
              !token.empty() ? "token-" + cache::digest(token).substr(0, 12) : "1", options.cacheBudget, {}, filePost(work, jobCounter)}),
          net(options.transport ? std::move(options.transport) : makeNetTransport(options.connections, options.streamInactivityTimeout)) {} // NOLINT(clang-analyzer-cplusplus.NewDeleteLeaks): libc++ function capture owns and destroys its allocation.

    const BaseUrl base;
    mutable std::mutex mutex;
    MediaGrants grants;
    const Authorizer authorizer;
    const std::string token;
    const std::vector<fs::path> folders;
    const bool ownsLane;
    // Shared with queued jobs and cache filePost so external-lane shutdown drains only this store's work.
    std::shared_ptr<JobCounter> jobCounter;
    // Admitted continuations and facade have independent lifetimes. Declared before the cache that posts to it.
    std::shared_ptr<Lane> work;
    cache::Cache cache;
    std::unique_ptr<Transport> net;
    std::stop_source stop;
    std::vector<std::weak_ptr<detail::TaskState>> cancellations;
    std::size_t nextPrune = 256;
    std::vector<std::weak_ptr<Watch>> watches;
    std::map<std::string, Result<Resolved>> resolved;
    std::map<std::string, fs::path> compatibilityPaths;
    std::map<std::string, std::vector<std::function<void(Result<Resolved>)>>> resolving;
    std::vector<PendingRequest> authorizing;
    bool authRunning = false;
    std::function<bool()> signedOut;
    bool proofStarted = false, proofDone = false;
    // A disconnect or WrongServer advances the epoch. A proof of an older epoch proves nothing.
    std::uint64_t proofEpoch = 0;
    fs::path provedFolder;
    std::vector<std::function<void()>> proofWaiters;
    // Origins that answered a Range with 200. Their media uses the whole-file path.
    std::set<std::string> sequentialOrigins;
    // Value handed through the mutex-guarded path batch queue.
    struct PathRequest { MediaRef ref; Resolved value; Priority priority; };
    std::vector<PathRequest> pathRequests;
    bool pathsScheduled = false;

    template<class T> void track(const Completion<T>& completion) {
        std::lock_guard lock(mutex);
        if (stop.stop_requested()) completion.cancel();
        else {
            if (cancellations.size() >= nextPrune) {
                std::erase_if(cancellations, [](const auto& weak) { return weak.expired(); });
                nextPrune = std::max<std::size_t>(256, cancellations.size() * 2);
            }
            cancellations.push_back(completion.weakState());
        }
    }

    // failed runs once, on the caller's thread when the lane rejects the job (Busy or
    // Cancelled), or on Work when the job throws. A job error stays with its own operation.
    bool post(Priority priority, std::function<void()> function, std::function<void(Error)> failed = {}) {
        // The queued job and a rejected admission share the failure handler.
        auto handler = std::make_shared<std::function<void(Error)>>(std::move(failed));
        auto guard = std::make_shared<JobGuard>(jobCounter);
        auto queued = work->post(priority, [function = std::move(function), handler, guard](std::stop_token) { // NOLINT(clang-analyzer-cplusplus.NewDeleteLeaks): libc++ function capture owns and destroys its allocation.
            try { function(); }
            catch (const std::exception& exception) { fire(handler, Error{Errc::Internal, exception.what(), {}}); }
        });
        if (!queued) {
            guard.reset();
            fire(handler, queued.error());
        }
        return bool(queued);
    }

    // Resolutions with local paths came from the old proof, so they go too.
    void reprove() {
        std::lock_guard lock(mutex);
        ++proofEpoch;
        proofDone = false;
        proofStarted = false;
        provedFolder.clear();
        resolved.clear();
    }

    std::optional<Error> denied(const MediaRef& ref) const {
        MediaGrants snapshot;
        { std::lock_guard lock(mutex); snapshot = grants; }
        return detail::checkMediaGrant(snapshot, ref, true);
    }

    bool expired() {
        std::function<bool()> check;
        { std::lock_guard lock(mutex); check = signedOut; }
        if (!check || !check()) return false;
        cache.signOut();
        return true;
    }

    void request(Request request, Sink sink, Reply reply, std::stop_token opStop = {}) {
        if (stop.stop_requested()) { reply(detail::cancelled()); return; }
        if (expired()) { reply(Error{Errc::SignedOut, "account signed out", {}}); return; }
        const std::string resolvedUrl = resolveUrl(base.raw, request.url);
        const std::string urlOrigin = net::originOf(resolvedUrl);
        if (urlOrigin.empty() || (!urlOrigin.starts_with("http://") && !urlOrigin.starts_with("https://"))) {
            reply(Error{Errc::Invalid, "unusable media URL", {}});
            return;
        }
        request.url = resolvedUrl;
        request.headers["accept-encoding"] = "identity";
        if (urlOrigin != base.origin) { dispatch({std::move(request), std::move(sink), std::move(reply), std::move(opStop)}, {}); return; }
        request.headers["x-nodetool-client"] = "native-host/0.1.0";
        if (!authorizer) { dispatch({std::move(request), std::move(sink), std::move(reply), std::move(opStop)}, Authorization{token, {}}); return; }
        bool start = false;
        {
            std::lock_guard lock(mutex);
            authorizing.push_back({std::move(request), std::move(sink), std::move(reply), std::move(opStop)});
            start = !authRunning;
            authRunning = true;
        }
        if (!start) return;
        auto self = shared_from_this();
        (void)post(Priority::Interactive, [self] {
            auto authorization = self->authorizer(self->stop.get_token());
            std::vector<PendingRequest> waiting;
            {
                std::lock_guard lock(self->mutex);
                waiting.swap(self->authorizing);
                self->authRunning = false;
                if (authorization) self->signedOut = authorization.value().signedOut;
            }
            for (auto& pending : waiting) {
                if (!authorization) pending.reply(authorization.error());
                else self->dispatch(std::move(pending), authorization.value());
            }
        }, [self](Error error) {
            std::vector<PendingRequest> waiting;
            { std::lock_guard lock(self->mutex); waiting.swap(self->authorizing); self->authRunning = false; }
            for (auto& pending : waiting) pending.reply(error);
        });
    }

    void dispatch(PendingRequest pending, const Authorization& auth) {
        if (auth.signedOut && auth.signedOut()) {
            cache.signOut();
            pending.reply(Error{Errc::SignedOut, "account signed out", {}});
            return;
        }
        if (!auth.token.empty()) pending.request.headers["authorization"] = "Bearer " + auth.token;
        auto self = shared_from_this();
        if (auth.signedOut) {
            net->watchSession(auth.signedOut, [weak = weak_from_this()] {
                if (auto state = weak.lock()) (void)state->post(Priority::Interactive, [state] { state->cache.signOut(); });
            });
        }
        // A Net reply never waits behind the Background gate, so a token refresh
        // that holds one of two Work threads delays no transfer.
        const auto priority = std::min(pending.request.priority, Priority::Default);
        // The reply keeps the combined stop registered until the transfer ends.
        auto link = std::make_shared<StopLink>(stop.get_token(), pending.opStop);
        auto transferStop = link->source.get_token();
        net->send(std::move(pending.request), std::move(pending.sink),
            [self, reply = std::move(pending.reply), priority, link](Result<Response> response) mutable {
                if (!response && (response.error().code == Errc::Offline || response.error().code == Errc::Timeout)) self->reprove();
                // The Work job and a rejected post share the reply. No file work or metadata parse takes place on Net.
                auto deliver = std::make_shared<Reply>(std::move(reply));
                (void)self->post(priority, [self, deliver, response = std::move(response)]() mutable {
                    if (self->expired()) fire(deliver, Result<Response>(Error{Errc::SignedOut, "account signed out", {}}));
                    else fire(deliver, std::move(response));
                }, [deliver](Error error) { fire(deliver, Result<Response>(std::move(error))); });
            }, transferStop);
    }

    void query(std::string_view procedure, const Json& input, Priority priority, std::function<void(Result<Json>)> done) {
        request(Request{.url = queryUrl(base, procedure, input), .priority = priority, .maxResponseBytes = kMaxMetadataResponseBytes}, {}, [weak = weak_from_this(), done = std::move(done)](Result<Response> response) { // NOLINT(clang-analyzer-cplusplus.NewDeleteLeaks): libc++ function capture owns and destroys its allocation.
            auto value = trpc(std::move(response));
            if (!value && value.error().code == Errc::WrongServer) {
                if (auto self = weak.lock()) self->reprove();
            }
            done(std::move(value));
        });
    }

    void prove(std::function<void()> continuation) {
        bool start = false;
        bool ready = false;
        std::uint64_t epoch = 0;
        {
            std::lock_guard lock(mutex);
            epoch = proofEpoch;
            ready = proofDone;
            if (!ready) {
                proofWaiters.push_back(continuation);
                start = !proofStarted;
                proofStarted = true;
            }
        }
        if (ready) { continuation(); return; }
        if (!start) return;
        auto self = shared_from_this();
        if (!base.loopback || folders.empty()) { finishProof(epoch, {}); return; }
        // Fresh nonce for every proof, including a new store for the same folder.
        const std::string nonce = generateNonceHex();
        struct Candidate { fs::path folder; std::string secret; };
        std::vector<Candidate> candidates;
        for (const auto& folder : folders) {
            std::error_code error;
            const auto canonical = fs::canonical(folder, error);
            if (error) continue;
            const auto file = canonical / "server.instance.json";
#ifndef _WIN32
            struct stat info{};
            if (::lstat(file.c_str(), &info) || !S_ISREG(info.st_mode) || (static_cast<unsigned>(info.st_mode) & 0777U) != 0600 || info.st_uid != ::geteuid()) continue;
#endif
            const auto contents = readSmallFile(file, 4096);
            if (!contents) continue;
            const auto object = Json::parse(*contents, nullptr, false);
            const auto secret = stringField(object, "secret");
            if (secret.size() != 64 || !std::ranges::all_of(secret, [](char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); }) ||
                !object.is_object() || !object.contains("schema_version") || !object["schema_version"].is_string()) continue;
            candidates.push_back({canonical, secret});
        }
        if (candidates.empty()) { finishProof(epoch, {}); return; }
        request(Request{.url = resolveUrl(base.raw, "/ready"), .headers = {{"x-nodetool-folder-nonce", nonce}}, .priority = Priority::Interactive, .maxResponseBytes = kMaxMetadataResponseBytes}, {},
            [self, epoch, nonce, candidates = std::move(candidates)](Result<Response> response) {
                fs::path proved;
                if (response && response.value().status == 200) {
                    const std::string path = percentDecode(header(response.value(), "x-nodetool-folder-path"));
                    const std::string actual = header(response.value(), "x-nodetool-folder-proof");
                    for (const auto& candidate : candidates) {
                        if (path != candidate.folder.string()) continue;
                        const auto folderKey = cache::hmacSha256Raw(candidate.secret, "folder-v1");
                        const std::string_view keyView(reinterpret_cast<const char*>(folderKey.data()), folderKey.size());
                        const std::string proof = "v1 " + cache::hmacSha256Hex(keyView, nonce + "\n" + path);
                        unsigned difference = static_cast<unsigned>(proof.size() ^ actual.size());
                        const std::size_t sharedLen = std::min(proof.size(), actual.size());
                        for (std::size_t i = 0; i < sharedLen; ++i) {
                            difference |= static_cast<unsigned>(static_cast<unsigned char>(proof[i])) ^
                                          static_cast<unsigned>(static_cast<unsigned char>(actual[i]));
                        }
                        if (!difference) proved = candidate.folder;
                    }
                }
                self->finishProof(epoch, std::move(proved));
            });
    }

    // A stale proof leaves its waiters to a newer proof that is running. With none
    // running, it releases them without a folder, and the next ensure proves again.
    void finishProof(std::uint64_t epoch, fs::path proved) {
        std::vector<std::function<void()>> waiting;
        {
            std::lock_guard lock(mutex);
            if (epoch == proofEpoch) { proofDone = true; provedFolder = std::move(proved); }
            else if (proofStarted) return;
            waiting.swap(proofWaiters);
        }
        for (auto& next : waiting) next();
    }

    void ensure(MediaRef ref, Priority priority, std::function<void(Result<Resolved>)> done) {
        if (auto error = denied(ref)) { done(*error); return; }
        if (expired()) { done(Error{Errc::SignedOut, "account signed out", ref.id}); return; }
        if (stop.stop_requested()) { done(detail::cancelled()); return; }
        const auto key = refKey(ref);
        std::optional<Result<Resolved>> hit;
        bool start = false;
        {
            std::lock_guard lock(mutex);
            const auto found = resolved.find(key);
            if (found != resolved.end()) hit.emplace(found->second);
            else {
                auto& waiting = resolving[key];
                start = waiting.empty();
                waiting.push_back(done);
            }
        }
        if (hit) { done(std::move(*hit)); return; }
        if (!start) return;
        if (ref.kind == MediaRef::Kind::File && !detail::isWorkspaceRef(ref)) { lookup(ref, priority); return; }
        auto self = shared_from_this();
        prove([self, ref = std::move(ref), priority] { self->lookup(ref, priority); });
    }

    void save(const MediaRef& ref, Result<Resolved> value) {
        std::vector<std::function<void(Result<Resolved>)>> waiting;
        {
            std::lock_guard lock(mutex);
            if (stop.stop_requested()) return;
            // A transient error resolves again on the next request.
            if (value || permanent(value.error())) resolved.insert_or_assign(refKey(ref), value);
            waiting = std::move(resolving[refKey(ref)]);
            resolving.erase(refKey(ref));
        }
        for (auto& done : waiting) done(value);
    }

    void lookup(MediaRef ref, Priority priority) {
        auto self = shared_from_this();
        if (detail::isWorkspaceRef(ref)) {
            auto file = detail::parseWorkspaceRef(ref);
            if (!file) { save(ref, file.error()); return; }
            // The digest in the path names the content, so it is the revision. The
            // download route serves whole files without validators.
            Resolved value;
            value.original.key = {ref.id, MediaVariant::Original, file.value().digest, {}, {}};
            value.original.url = resolveUrl(base.raw, "/api/workspaces/" + percentEncode(file.value().workspaceId) +
                                                          "/download/" + percentEncode(file.value().path, "/"));
            value.original.sha256 = file.value().digest;
            save(ref, value);
            return;
        }
        if (ref.kind == MediaRef::Kind::File) {
            std::error_code error;
            const auto canonical = fs::canonical(ref.id, error);
            if (error) { save(ref, Error{Errc::NotFound, "file not found", ref.id}); return; }
            Resolved value;
            value.original.key = {canonical.string(), MediaVariant::Original, "local", {}, {}};
            value.original.localPath = canonical;
            save(ref, value);
            return;
        }
        if (ref.kind == MediaRef::Kind::Package) {
            std::string_view key = ref.id;
            if (key.starts_with("package://")) key.remove_prefix(10);
            if (key.empty() || key.front() == '/' || hasParentSegment(key)) {
                save(ref, Error{Errc::Invalid, "invalid package key", ref.id});
                return;
            }
            const std::string url = resolveUrl(base.raw, "/api/assets/packages/" + percentEncode(key, "/"));
            request(Request{.url = url, .priority = priority, .head = true, .maxResponseBytes = kMaxMetadataResponseBytes}, {},
                [self, ref, priority, url](Result<Response> response) { // NOLINT(bugprone-exception-escape): Reply std::function wraps throwing std::string/MediaRef move cleanly.
                if (!response) { self->save(ref, response.error()); return; }
                if (response.value().status != 200) { self->save(ref, statusError(response.value().status)); return; }
                auto revision = header(response.value(), "etag");
                if (revision.empty()) revision = header(response.value(), "last-modified") + ":" + header(response.value(), "content-length");
                if (revision == ":") { self->save(ref, Error{Errc::Corrupt, "package has no revision", ref.id}); return; }
                Resolved resolved;
                const auto size = parseUint64(header(response.value(), "content-length"));
                resolved.original = {{ref.id, MediaVariant::Package, cache::digest(revision), header(response.value(), "content-type"), size}, url, {}, {}, {}};
                self->localPaths(ref, std::move(resolved), priority);
            });
            return;
        }
        query("assets.get", Json{{"id", ref.id}}, priority, [self, ref, priority](Result<Json> response) {
            if (!response) { auto error = response.error(); error.subject = ref.id; self->save(ref, error); return; }
            const auto& asset = response.value();
            if (!asset.is_object()) { self->save(ref, Error{Errc::Corrupt, "invalid asset payload", ref.id}); return; }
            const auto contentType = stringField(asset, "content_type");
            if (contentType == "folder") { self->save(ref, Error{Errc::NotFound, "asset is a folder", ref.id}); return; }
            if (boolField(asset, "offline")) { self->save(ref, Error{Errc::Offline, "asset file is offline", ref.id}); return; }
            const auto url = stringField(asset, "get_url");
            if (url.empty()) { self->save(ref, Error{Errc::NotFound, "asset has no URL", ref.id}); return; }
            // assets.get gives the type and size of the original only.
            auto make = [&](std::string_view entryUrl, MediaVariant variant, const std::string& revision, std::optional<std::uint64_t> size) {
                return Representation{{ref.id, variant, cache::digest(revision),
                    variant == MediaVariant::Original ? contentType : std::string{}, size},
                    resolveUrl(self->base.raw, entryUrl), {}, {}, {}};
            };
            const auto revision = stringField(asset, "updated_at") + ":" +
                std::to_string(doubleField(asset, "size", -1.0)) + ":" + contentType;
            const auto sizeIt = asset.find("size");
            const auto assetSize = sizeIt != asset.end() ? sizeOf(*sizeIt) : std::nullopt;
            Resolved resolved;
            resolved.original = make(url, MediaVariant::Original, revision, assetSize);
            const auto proxy = stringField(asset, "proxy_url");
            const auto version = queryParam(proxy, "v");
            if (stringField(asset, "proxy_status") == "ready" && !proxy.empty() && !version.empty()) {
                resolved.proxy = make(proxy, MediaVariant::Proxy, version, std::nullopt);
            }
            const auto thumbnail = stringField(asset, "thumb_url");
            if (!thumbnail.empty()) resolved.thumbnail = make(thumbnail, MediaVariant::Thumbnail, revision, std::nullopt);
            self->localPaths(ref, std::move(resolved), priority);
        });
    }

    void localPaths(MediaRef ref, Resolved value, Priority priority) {
        bool proven = false;
        bool schedule = false;
        {
            std::lock_guard lock(mutex);
            proven = !provedFolder.empty();
            if (proven) {
                pathRequests.push_back({ref, value, priority});
                schedule = !pathsScheduled;
                pathsScheduled = true;
            }
        }
        if (!proven) { save(ref, std::move(value)); return; }
        if (schedule) {
            auto self = shared_from_this();
            // A rejected batch falls back to the HTTP cache for its resolutions.
            (void)post(priority, [self] { self->flushPaths(); }, [self](Error) {
                std::vector<PathRequest> pending;
                { std::lock_guard lock(self->mutex); pending.swap(self->pathRequests); self->pathsScheduled = false; }
                for (auto& item : pending) self->save(item.ref, std::move(item.value));
            });
        }
    }

    void flushPaths() {
        std::vector<PathRequest> pending;
        { std::lock_guard lock(mutex); pending.swap(pathRequests); pathsScheduled = false; }
        // Work thread only until its response continuation takes ownership.
        struct BatchPaths { MediaRef ref; Resolved value; };
        // Batches and response continuations independently retain their resolution records.
        std::vector<std::shared_ptr<BatchPaths>> records;
        for (auto& item : pending) records.push_back(std::make_shared<BatchPaths>(BatchPaths{std::move(item.ref), std::move(item.value)}));
        // One resolution's three variants stay in the same request.
        auto self = shared_from_this();
        std::size_t offset = 0;
        while (offset < records.size()) {
            Json uris = Json::array();
            std::vector<std::shared_ptr<BatchPaths>> batch;
            while (offset < records.size()) {
                const auto& record = records[offset];
                const auto count = std::size_t{1} + std::size_t(bool(record->value.proxy)) + std::size_t(bool(record->value.thumbnail));
                if (uris.size() + count > 200) break;
                uris.push_back(record->value.original.url);
                if (record->value.proxy) uris.push_back(record->value.proxy->url);
                if (record->value.thumbnail) uris.push_back(record->value.thumbnail->url);
                batch.push_back(record);
                ++offset;
            }
            query("storage.localPaths", Json{{"uris", std::move(uris)}, {"asset_ids", Json::array()}}, Priority::Default,
                [self, batch = std::move(batch)](Result<Json> response) mutable {
                    Json paths = Json::array();
                    if (response && response.value().is_object()) {
                        const auto it = response.value().find("uris");
                        if (it != response.value().end() && it->is_array()) paths = *it;
                    }
                    for (auto& record : batch) {
                        auto apply = [&](Representation& representation) {
                            for (const auto& row : paths) {
                                if (!row.is_object()) continue;
                                if (stringField(row, "uri") != representation.url) continue;
                                const auto path = stringField(row, "path");
                                const auto sizeIt = row.find("size");
                                const auto size = sizeIt != row.end() ? sizeOf(*sizeIt) : std::nullopt;
                                const auto modIt = row.find("modified_at");
                                if (path.empty() || !size || modIt == row.end() || !modIt->is_number()) continue;
                                std::error_code error;
                                const auto canonical = fs::canonical(path, error);
                                const auto named = fs::path(path).lexically_normal();
                                if (error || !named.is_absolute() || fs::is_symlink(fs::symlink_status(named, error)) || error) continue;
                                fs::path proved;
                                { std::lock_guard lock(self->mutex); proved = self->provedFolder; }
                                if (proved.empty() || (detail::pathInsideRoot(named, proved) && !detail::pathInsideRoot(canonical, proved))) continue;
                                if (representation.key.size && *representation.key.size != *size) continue;
                                representation.key.size = size;
                                representation.localPath = canonical;
                                representation.modifiedAt = modIt->get<double>();
                            }
                        };
                        apply(record->value.original);
                        if (record->value.proxy) apply(*record->value.proxy);
                        if (record->value.thumbnail) apply(*record->value.thumbnail);
                        self->save(record->ref, std::move(record->value));
                    }
                });
        }
    }

    void progress(const std::string& key, std::uint64_t present, std::uint64_t size) {
        std::vector<std::weak_ptr<Watch>> listeners;
        { std::lock_guard lock(mutex); std::erase_if(watches, [](const auto& weak) { return weak.expired(); }); listeners = watches; }
        for (const auto& weak : listeners) {
            if (auto watch = weak.lock()) {
                if (auto receiver = watch->receiver.lock()) {
                    receiver->post([weak, progress = MediaProgress{key, present, size}, stop = stop.get_token()] {
                        if (auto live = weak.lock(); live && !live->receiver.expired() && !stop.stop_requested()) live->callback(progress);
                    });
                }
            }
        }
    }

    void download(Representation representation, std::shared_ptr<cache::Writer> writer, Priority priority, unsigned attempt = 0, unsigned redirects = 0) {
        auto self = shared_from_this();
        // Acknowledgements and response completion independently retain transfer progress.
        // Work lane only, serialized by Net acknowledgements between continuations.
        struct TransferProgress { std::uint64_t received = 0; std::string key; std::optional<std::uint64_t> size; cache::Sha256 hash; };
        auto progress = std::make_shared<TransferProgress>();
        progress->key = representation.cacheKey;
        progress->size = representation.key.size;
        Sink sink = [self, writer, progress, priority](Bytes bytes, std::function<void(Result<void>)> ack) {
            // Both the queued write and failed admission can acknowledge the buffer.
            auto acknowledge = std::make_shared<std::function<void(Result<void>)>>(std::move(ack));
            (void)self->post(std::min(priority, Priority::Default), [self, writer, progress, bytes = std::move(bytes), acknowledge]() mutable {
                if (self->expired()) { auto error = Error{Errc::SignedOut, "account signed out", progress->key}; writer->fail(error); fire(acknowledge, Result<void>(error)); return; }
                auto result = writer->append(bytes.view());
                if (result) {
                    progress->hash.update(bytes.view());
                    progress->received += bytes.size();
                    self->progress(progress->key, progress->received, progress->size.value_or(progress->received));
                }
                fire(acknowledge, std::move(result));
            }, [acknowledge](Error error) { fire(acknowledge, Result<void>(std::move(error))); });
        };
        auto url = representation.url;
        request(Request{.url = std::move(url), .priority = priority}, std::move(sink),
            [self, representation = std::move(representation), writer, priority, attempt, redirects, progress](Result<Response> response) mutable {
                if (!response) {
                    if (response.error().retryable && attempt < 3 && progress->received == 0) {
                        self->download(std::move(representation), writer, priority, attempt + 1, redirects);
                        return;
                    }
                    writer->fail(response.error());
                    return;
                }
                const auto status = response.value().status;
                if (status >= 300 && status < 400 && redirects < 5 && progress->received == 0) {
                    const auto location = header(response.value(), "location");
                    if (!location.empty()) {
                        const auto nextUrl = resolveUrl(representation.url, location);
                        if (!nextUrl.empty()) {
                            representation.url = nextUrl;
                            self->download(std::move(representation), writer, priority, attempt, redirects + 1);
                            return;
                        }
                    }
                }
                if ((status >= 500 || status == 429) && attempt < 3 && progress->received == 0) {
                    self->download(std::move(representation), writer, priority, attempt + 1, redirects);
                    return;
                }
                if (status != 200) { writer->fail(statusError(status)); return; }
                const auto encoding = header(response.value(), "content-encoding");
                if (!encoding.empty() && encoding != "identity") { writer->fail(Error{Errc::Corrupt, "encoded storage response", representation.key.asset}); return; }
                const auto lengthText = header(response.value(), "content-length");
                const auto length = parseUint64(lengthText);
                if ((!lengthText.empty() && (!length || *length != progress->received)) ||
                    (representation.key.size && *representation.key.size != progress->received)) {
                    writer->fail(Error{Errc::Corrupt, "download byte count mismatch", representation.key.asset});
                    return;
                }
                // A close-delimited body looks complete even when the connection was cut.
                if (lengthText.empty() && !representation.key.size && !response.value().framed) {
                    writer->fail(Error{Errc::Corrupt, "download length unknown", representation.key.asset});
                    return;
                }
                if (!representation.sha256.empty()) {
                    const auto digest = progress->hash.finish();
                    if (cache::digestHex(digest) != representation.sha256) {
                        writer->fail(Error{Errc::Corrupt, "download digest mismatch", representation.key.asset});
                        return;
                    }
                }
                if (auto result = writer->publish(); !result) { writer->fail(result.error()); return; }
            });
    }

    // Requests go through request(), so the authorizer and URL checks apply to every range.
    cache::RangeSource rangeSource(const MediaRef& ref, const Representation& representation) {
        const std::weak_ptr<State> weak = weak_from_this();
        const auto variant = representation.key.variant;
        const auto origin = net::originOf(representation.url);
        auto send = [weak](Request request, Sink sink, Reply reply, std::stop_token stop) {
            auto self = weak.lock();
            if (!self) { reply(detail::cancelled()); return; }
            self->request(std::move(request), std::move(sink), std::move(reply), std::move(stop));
        };
        // Chains range URL refresh asynchronously from metadata resolution so a 1-worker Lane never deadlocks.
        auto refPtr = std::make_shared<const MediaRef>(ref);
        auto originPtr = std::make_shared<const std::string>(origin);
        const auto expectedRevision = representation.key.revision;
        const auto expectedSize = representation.key.size;
        AsyncRefresh refresh = [weak, refPtr, variant, expectedRevision, expectedSize](std::stop_token stop, std::function<void(Result<std::string>)> done) {
            auto self = weak.lock();
            if (!self || stop.stop_requested()) { done(detail::cancelled()); return; }
            { std::lock_guard lock(self->mutex); self->resolved.erase(refKey(*refPtr)); }
            // Thread-safe one-shot delivery shared by stop callback and ensure() continuation.
            struct Once {
                explicit Once(std::function<void(Result<std::string>)> cb) : callback(std::move(cb)) {}
                std::mutex mutex;
                std::function<void(Result<std::string>)> callback;
                void fire(Result<std::string> value) {
                    std::function<void(Result<std::string>)> fn;
                    { std::lock_guard lock(mutex); fn = std::exchange(callback, {}); }
                    if (fn) fn(std::move(value));
                }
            };
            auto once = std::make_shared<Once>(std::move(done));
            using StopCb = std::stop_callback<std::function<void()>>;
            auto stopHolder = std::make_shared<std::unique_ptr<StopCb>>();
            *stopHolder = std::make_unique<StopCb>(stop, std::function<void()>([once] {
                once->fire(detail::cancelled());
            }));
            self->ensure(*refPtr, Priority::Interactive, [refPtr, variant, expectedRevision, expectedSize, once, stopHolder](Result<Resolved> value) mutable {
                stopHolder->reset();
                if (!value) { once->fire(value.error()); return; }
                const auto& resolved = value.value();
                const auto* chosen = variant == MediaVariant::Proxy ? (resolved.proxy ? &*resolved.proxy : nullptr) :
                    variant == MediaVariant::Thumbnail ? (resolved.thumbnail ? &*resolved.thumbnail : nullptr) : &resolved.original;
                if (!chosen) { once->fire(Error{Errc::NotFound, "media variant is gone", refPtr->id}); return; }
                if (chosen->key.revision != expectedRevision || (expectedSize && chosen->key.size != expectedSize)) {
                    once->fire(Error{Errc::Conflict, "media revision changed during URL refresh", refPtr->id});
                    return;
                }
                once->fire(chosen->url);
            });
        };
        return {makeRangeFetcherAsync(std::move(send), representation.url, {}, std::move(refresh)), false, [weak, originPtr] {
            if (auto self = weak.lock()) { std::lock_guard lock(self->mutex); self->sequentialOrigins.insert(*originPtr); }
        }};
    }

    void acquire(MediaRef ref, MediaRequest request, Completion<MediaLease> done) {
        auto self = shared_from_this();
        ensure(ref, request.priority, [self, ref, request, done](Result<Resolved> response) mutable {
            if (auto error = self->denied(ref)) { done.complete(*error); return; }
            if (!response) { done.complete(response.error()); return; }
            auto representation = response.value().original;
            if (request.use == MediaUse::Thumbnail && response.value().thumbnail) representation = *response.value().thumbnail;
            else if ((request.use == MediaUse::Picture || request.use == MediaUse::Thumbnail) && response.value().proxy) representation = *response.value().proxy;
            if (!representation.localPath.empty()) {
                auto opened = detail::openFile(representation.localPath, self->stop.get_token());
                if (opened && opened.value().canonicalPath == representation.localPath &&
                    (!representation.key.size || opened.value().source->size() == *representation.key.size) &&
                    (!representation.modifiedAt || std::trunc(opened.value().modifiedAt) == *representation.modifiedAt)) {
                    if (ref.kind == MediaRef::Kind::File) {
                        if (auto error = self->denied(MediaRef{MediaRef::Kind::File, opened.value().canonicalPath.string()})) { done.complete(*error); return; }
                    }
                    const auto path = opened.value().canonicalPath;
                    auto lease = self->cache.inPlace(representation.key, std::move(opened).value());
                    if (lease) {
                        const std::lock_guard lock(self->mutex);
                        self->compatibilityPaths[std::string(lease.value().cacheKey())] = path;
                    }
                    if (lease) self->progress(std::string(lease.value().cacheKey()), lease.value().size(), lease.value().size());
                    done.complete(std::move(lease));
                    return;
                }
                if (ref.kind == MediaRef::Kind::File) { done.complete(opened ? Error{Errc::Conflict, "file changed at open", ref.id} : opened.error()); return; }
            }
            // Playback reads ranges as it needs them. Export and thumbnails read whole files.
            // A file checked against its digest is read whole.
            bool ranged = (request.use == MediaUse::Picture || request.use == MediaUse::Audio) && representation.sha256.empty();
            if (ranged) { std::lock_guard lock(self->mutex); ranged = !self->sequentialOrigins.contains(net::originOf(representation.url)); }
            if (ranged) {
                auto lease = self->cache.acquireRanged(representation.key, self->rangeSource(ref, representation));
                if (!lease) { done.complete(lease.error()); return; }
                representation.cacheKey = lease.value().cacheKey();
                {
                    const std::lock_guard lock(self->mutex);
                    self->compatibilityPaths[representation.cacheKey] = self->cache.pathFor(representation.key);
                }
                self->progress(representation.cacheKey, lease.value().complete() ? lease.value().size() : 0, lease.value().size());
                done.complete(std::move(lease));
                return;
            }
            auto admission = self->cache.acquire(representation.key);
            if (!admission) { done.complete(admission.error()); return; }
            auto writer = admission.value().writer;
            representation.cacheKey = admission.value().lease.cacheKey();
            {
                const std::lock_guard lock(self->mutex);
                self->compatibilityPaths[representation.cacheKey] = self->cache.pathFor(representation.key);
            }
            self->progress(representation.cacheKey, admission.value().lease.complete() ? admission.value().lease.size() : 0, admission.value().lease.size());
            done.complete(std::move(admission).value().lease);
            if (writer) self->download(std::move(representation), std::move(writer), request.priority);
        });
    }
};

// Thread-safe. Every callback captures retained State, never this facade.
class RemoteMediaStore final : public MediaStore {
public:
    explicit RemoteMediaStore(std::shared_ptr<State> state) : m_state(std::move(state)) {}
    RemoteMediaStore(const RemoteMediaStore&) = delete;
    RemoteMediaStore& operator=(const RemoteMediaStore&) = delete;
    ~RemoteMediaStore() override { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::milliseconds(20)); }

    Op<void> resolve(std::span<const MediaRef> refs, Priority priority) override {
        Completion<void> completion;
        auto op = completion.operation();
        m_state->track(completion);
        std::vector<MediaRef> copied(refs.begin(), refs.end());
        auto state = m_state;
        (void)state->post(priority, [state, copied = std::move(copied), priority, completion] {
            // A denied reference fails only its own acquire, never the batch.
            std::vector<MediaRef> allowed;
            for (const auto& ref : copied) if (!state->denied(ref)) allowed.push_back(ref);
            if (allowed.empty()) { completion.complete({}); return; }
            { std::lock_guard lock(state->mutex); for (const auto& ref : allowed) state->resolved.erase(refKey(ref)); }
            // Thread-safe batch count, guarded by its mutex across Work callbacks.
            struct Batch { std::mutex mutex; std::size_t remaining = 0; };
            auto batch = std::make_shared<Batch>();
            batch->remaining = allowed.size();
            for (const auto& ref : allowed) {
                state->ensure(ref, priority, [batch, completion](Result<Resolved>) {
                    std::lock_guard lock(batch->mutex);
                    if (--batch->remaining == 0) completion.complete({});
                });
            }
        }, [completion](Error error) { completion.complete(std::move(error)); });
        return op;
    }

    Op<MediaLease> acquire(MediaRef ref, MediaRequest request) override {
        Completion<MediaLease> completion;
        auto op = completion.operation();
        m_state->track(completion);
        auto state = m_state;
        (void)state->post(request.priority, [state, ref = std::move(ref), request, completion] { state->acquire(ref, request, completion); },
            [completion](Error error) { completion.complete(std::move(error)); });
        return op;
    }

    void prefetch(MediaRef ref, MediaRequest request) override {
        auto state = m_state;
        (void)state->post(request.priority, [state, ref = std::move(ref), request] {
            Completion<MediaLease> ignored;
            state->acquire(ref, request, ignored);
        });
    }

    Subscription watchProgress(std::shared_ptr<Receiver> receiver, std::function<void(const MediaProgress&)> fn) override {
        auto watch = std::make_shared<Watch>(Watch{std::move(receiver), std::move(fn)});
        std::lock_guard lock(m_state->mutex);
        m_state->watches.push_back(watch);
        return Subscription(std::move(watch));
    }

    MediaGrants grants() const override {
        std::lock_guard lock(m_state->mutex);
        return m_state->grants;
    }

    void setProject(std::string id) override {
        std::lock_guard lock(m_state->mutex);
        m_state->grants.projectId = std::move(id);
        m_state->resolved.clear();
    }

    void grantMediaRoot(fs::path root) override {
        std::lock_guard lock(m_state->mutex);
        m_state->grants.mediaRoots.push_back(std::move(root));
    }

    fs::path compatibilityPath(const MediaLease& lease) const override {
        const std::lock_guard lock(m_state->mutex);
        if (m_state->stop.stop_requested()) return {};
        const auto found = m_state->compatibilityPaths.find(std::string(lease.cacheKey()));
        return found == m_state->compatibilityPaths.end() ? fs::path{} : found->second;
    }

    void requestStop() override {
        m_state->stop.request_stop();
        std::vector<std::weak_ptr<detail::TaskState>> cancel;
        {
            std::lock_guard lock(m_state->mutex);
            cancel.swap(m_state->cancellations);
            m_state->compatibilityPaths.clear();
            m_state->resolving.clear();
            m_state->proofWaiters.clear();
            m_state->authorizing.clear();
        }
        for (auto& weak : cancel) if (auto completion = weak.lock()) completion->cancel(false);
        m_state->cache.stop();
    }

    void signOut() override {
        // The cache removes files, so the caller's thread never does.
        (void)m_state->post(Priority::Interactive, [state = m_state] { state->cache.signOut(); });
    }

    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override {
        requestStop();
        const auto net = m_state->net->shutdown(deadline);
        if (m_state->ownsLane) {
            const auto work = m_state->work->shutdown(deadline);
            return net == ShutdownStatus::Complete && work == ShutdownStatus::Complete ? ShutdownStatus::Complete : ShutdownStatus::TimedOut;
        }
        // External Lane: drain only this store's own jobs and never shut down the shared lane.
        const bool drained = m_state->jobCounter->waitIdle(deadline);
        return net == ShutdownStatus::Complete && drained ? ShutdownStatus::Complete : ShutdownStatus::TimedOut;
    }

private:
    // Facade, admitted operations and Net retain independent state ownership.
    std::shared_ptr<State> m_state;
};

} // namespace

std::unique_ptr<Transport> makeNetTransport(unsigned connections, std::chrono::milliseconds streamInactivityTimeout) {
    return nodetool::session::makeTransport(connections, streamInactivityTimeout);
}

Result<std::unique_ptr<MediaStore>> open(Options options, MediaGrants grants) {
    const auto base = parseBaseUrl(options.baseUrl);
    if (!base || options.cacheRoot.empty() || (options.authorizer && options.accountKey.empty()) ||
        (!base->loopback && options.token.empty() && options.accountKey.empty())) {
        return Error{Errc::Invalid, "remote media store needs a base URL, cache root and stable account key", {}};
    }
    if (options.sharedFolders.empty()) {
#ifdef _WIN32
        if (const char* appData = std::getenv("APPDATA"); appData && *appData) {
            options.sharedFolders.push_back(fs::path(appData) / "nodetool");
        } else if (const char* userProfile = std::getenv("USERPROFILE"); userProfile && *userProfile) {
            options.sharedFolders.push_back(fs::path(userProfile) / "AppData" / "Roaming" / "nodetool");
        }
#else
        if (const char* xdg = std::getenv("XDG_DATA_HOME"); xdg && *xdg) {
            options.sharedFolders.push_back(fs::path(xdg) / "nodetool");
        } else if (const char* home = std::getenv("HOME"); home && *home) {
            options.sharedFolders.push_back(fs::path(home) / ".local" / "share" / "nodetool");
        }
#endif
    }
    try {
        auto state = std::make_shared<State>(*base, std::move(options), std::move(grants));
        return std::unique_ptr<MediaStore>(std::make_unique<RemoteMediaStore>(std::move(state)));
    } catch (const std::exception& error) {
        return Error{Errc::Internal, error.what(), {}};
    }
}

} // namespace nodetool::media::remote
