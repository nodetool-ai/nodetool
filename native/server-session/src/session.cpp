#include <nodetool/session/session.h>

#include <nodetool/net/egress.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::session {
namespace {

using Clock = std::chrono::steady_clock;
using Json = nlohmann::json;

std::string hostOfOrigin(std::string_view origin) {
    const auto sep = origin.find("://");
    if (sep == std::string_view::npos) return {};
    std::string_view authority = origin.substr(sep + 3);
    if (!authority.empty() && authority.front() == '[') {
        const auto close = authority.find(']');
        if (close != std::string_view::npos) {
            return std::string(authority.substr(1, close - 1));
        }
    }
    if (const auto colon = authority.rfind(':'); colon != std::string_view::npos) {
        return std::string(authority.substr(0, colon));
    }
    return std::string(authority);
}

std::string jsonString(const Json& obj, std::string_view key) {
    if (!obj.is_object()) return {};
    const auto it = obj.find(key);
    if (it == obj.end() || !it->is_string()) return {};
    return it->get<std::string>();
}

int jsonInt(const Json& obj, std::string_view key, int fallback = 0) {
    if (!obj.is_object()) return fallback;
    const auto it = obj.find(key);
    if (it == obj.end() || !it->is_number()) return fallback;
    return it->get<int>();
}

Error mapTrpcError(const Json& error, int status) {
    const Json emptyObj = Json::object();
    const Json& data =
        (error.is_object() && error.contains("data") && error["data"].is_object()) ? error["data"] : emptyObj;
    const std::string code = jsonString(data, "code");
    const std::string apiCode = jsonString(data, "apiCode");
    const int http = jsonInt(data, "httpStatus", status);
    std::string message = jsonString(error, "message");
    if (code == "CONFLICT" || apiCode == "ALREADY_EXISTS") {
        return {Errc::Conflict, std::move(message), jsonString(data, "currentUpdatedAt")};
    }
    if (code == "NOT_FOUND") return {Errc::NotFound, std::move(message), {}};
    if (apiCode == "UNKNOWN_FIELDS") {
        std::string joined;
        std::vector<std::string> fields;
        if (const auto it = data.find("unknownFields"); it != data.end() && it->is_array()) {
            for (const auto& entry : *it) {
                std::string path = entry.is_string() ? entry.get<std::string>() : std::string{};
                if (!joined.empty() || !fields.empty()) joined.push_back(',');
                joined += path;
                fields.push_back(std::move(path));
            }
        }
        return {Errc::Invalid, std::move(message), std::move(joined), false, std::move(fields)};
    }
    if (code == "BAD_REQUEST") return {Errc::Invalid, std::move(message), {}};
    if (code == "UNAUTHORIZED") return {Errc::Unauthorized, std::move(message), {}};
    if (code == "FORBIDDEN") return {Errc::NotGranted, std::move(message), {}};
    if (code == "WRONG_SERVER") return {Errc::WrongServer, std::move(message), {}};
    if (http == 0) return {Errc::Offline, std::move(message), {}, true};
    if (http == 408 || http == 429 || http >= 500) {
        return {Errc::Internal, std::move(message), code, true};
    }
    return {Errc::Invalid, std::move(message), code};
}

net::ClientOptions makeSessionClientOptions(unsigned connections) {
    net::ClientOptions opts;
    opts.maxConcurrent = std::max(1U, connections);
    opts.maxQueued = 1024;
    opts.maxBackgroundQueued = 256;
    opts.defaultConnectTimeout = std::chrono::milliseconds(15000);
    opts.defaultTimeout = std::chrono::milliseconds(0);
    opts.useSystemProxy = true; // Loopback is always direct in nodetool_net.
    return opts;
}

// Copyable stop-callback functor (no raw pointers).
struct ForwardStop {
    mutable std::stop_source target;
    void operator()() const noexcept { target.request_stop(); }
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

std::string percentEncode(std::string_view raw) {
    static constexpr char kHex[] = "0123456789ABCDEF";
    std::string out;
    out.reserve(raw.size());
    for (unsigned char c : raw) {
        if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
            c == '-' || c == '_' || c == '.' || c == '~') {
            out.push_back(static_cast<char>(c));
        } else {
            const unsigned v = c;
            out.push_back('%');
            out.push_back(kHex[(v >> 4U) & 0xfU]);
            out.push_back(kHex[v & 0xfU]);
        }
    }
    return out;
}

std::string trpcQueryUrl(std::string_view baseUrl, std::string_view procedure, std::string_view inputJson) {
    const std::string pathAndQuery = "/trpc/" + std::string(procedure) + "?input=" + percentEncode(inputJson);
    return nodetool::net::resolveRedirectUrl(baseUrl, pathAndQuery);
}

std::string trpcMutationUrl(std::string_view baseUrl, std::string_view procedure) {
    return nodetool::net::resolveRedirectUrl(baseUrl, "/trpc/" + std::string(procedure));
}

bool isHttpOrigin(std::string_view origin) noexcept {
    return origin.starts_with("http://") || origin.starts_with("https://");
}

bool isLoopbackOrigin(std::string_view origin) {
    const std::string host = hostOfOrigin(origin);
    return !host.empty() && nodetool::net::isLoopbackIpLiteral(host);
}

Result<std::string> parseTrpcDataJson(Result<Response> response) {
    if (!response) return response.error();
    const Json parsed = Json::parse(response.value().body, nullptr, false);
    const Json object = (!parsed.is_discarded() && parsed.is_object()) ? parsed : Json::object();
    if (object.contains("error")) {
        const Json errObj = object["error"].is_object() ? object["error"] : Json::object();
        return mapTrpcError(errObj, response.value().status);
    }
    if (response.value().status != 200) {
        return mapTrpcError(Json::object(), response.value().status);
    }
    const auto resIt = object.find("result");
    if (resIt == object.end() || !resIt->is_object() || !resIt->contains("data")) {
        return Error{Errc::Corrupt, "missing tRPC result.data", {}};
    }
    return (*resIt)["data"].dump();
}

ServerSession::ServerSession(PrivateTag,
                             SessionOptions options,
                             std::string baseOrigin,
                             std::shared_ptr<nodetool::net::Client> client,
                             std::unique_ptr<Transport> transport)
    : m_baseUrl(std::move(options.baseUrl)),
      m_baseOrigin(std::move(baseOrigin)),
      m_authorizer(std::move(options.authorizer)),
      m_token(std::move(options.token)),
      m_accountKey(std::move(options.accountKey)),
      m_expectedInstance(std::move(options.expectedInstance)),
      m_client(std::move(client)),
      m_transport(std::move(transport)),
      m_changeFeed(ChangeFeedOptions{
          m_baseUrl,
          m_authorizer,
          m_token,
          m_client,
          options.feedInitialBackoff,
          options.feedMaxBackoff,
          options.feedConnectTimeout,
          options.feedPingInterval,
      }) {}

ServerSession::~ServerSession() {
    (void)shutdown(Clock::now() + std::chrono::seconds(2));
}

Result<std::shared_ptr<ServerSession>> ServerSession::create(SessionOptions options) {
    const std::string origin = nodetool::net::originOf(options.baseUrl);
    if (!isHttpOrigin(origin) || (options.authorizer && options.accountKey.empty()) ||
        (!isLoopbackOrigin(origin) && options.token.empty() && options.accountKey.empty())) {
        return Error{Errc::Invalid, "ServerSession needs a valid base URL and credentials for remote hosts", {}};
    }
    try {
        auto client = std::make_shared<net::Client>(makeSessionClientOptions(options.connections));
        auto transport = options.transport
                             ? std::move(options.transport)
                             : makeTransport(client, /*ownsClientShutdown=*/false, options.streamInactivityTimeout);
        return std::make_shared<ServerSession>(
            PrivateTag{}, std::move(options), origin, std::move(client), std::move(transport));
    } catch (const std::exception& error) {
        return Error{Errc::Internal, error.what(), {}};
    }
}

Result<Response> ServerSession::pinnedRequest(const Request& request, int timeoutMs, std::stop_token stop) {
    return pinnedIdentityRequest(*m_client, request, m_expectedInstance, timeoutMs, std::move(stop));
}

Subscription ServerSession::watch(std::shared_ptr<Receiver> on,
                                  std::function<void(const ResourceChangeEvent&)> fn) {
    return m_changeFeed.subscribe(std::move(on), std::move(fn));
}

Subscription ServerSession::watch(std::vector<std::string> resourceTypes,
                                  std::shared_ptr<Receiver> on,
                                  std::function<void(const ResourceChangeEvent&)> fn) {
    return m_changeFeed.subscribe(std::move(resourceTypes), std::move(on), std::move(fn));
}

Op<std::string> ServerSession::callTrpc(std::string procedure,
                                        std::string inputJson,
                                        bool mutation,
                                        Priority priority,
                                        std::stop_token stop) {
    Completion<std::string> completion;
    auto op = completion.operation();

    if (m_stop.stop_requested()) {
        completion.complete(nodetool::detail::cancelled());
        return op;
    }

    const Json parsedInput = Json::parse(inputJson, nullptr, false);
    if (parsedInput.is_discarded() || !parsedInput.is_object()) {
        completion.complete(Error{Errc::Invalid, "tRPC input is not a JSON object", {}});
        return op;
    }

    Request req;
    req.url = mutation ? trpcMutationUrl(m_baseUrl, procedure) : trpcQueryUrl(m_baseUrl, procedure, inputJson);
    req.priority = priority;
    req.post = mutation;
    if (mutation) {
        req.body = std::move(inputJson);
    }
    req.headers["accept-encoding"] = "identity";
    req.headers["x-nodetool-client"] = "native-session/0.1.0";

    std::shared_ptr<Lane> lane;
    {
        std::lock_guard lock(m_mutex);
        if (!m_work) {
            m_work = std::make_shared<Lane>(Lane::workThreads());
        }
        lane = m_work;
    }

    auto self = shared_from_this();
    auto link = std::make_shared<StopLink>(m_stop.get_token(), completion.stopToken());
    auto outerLink = stop.stop_possible()
                         ? std::make_shared<StopLink>(link->source.get_token(), std::move(stop))
                         : link;
    auto combinedStop = outerLink->source.get_token();

    auto queued = lane->post(priority, [self, req = std::move(req), completion, outerLink, combinedStop](
                                           std::stop_token laneStop) mutable {
        if (laneStop.stop_requested() || combinedStop.stop_requested()) {
            completion.complete(nodetool::detail::cancelled());
            return;
        }
        std::function<bool()> signedOutCheck;
        {
            std::lock_guard lock(self->m_mutex);
            signedOutCheck = self->m_signedOut;
        }
        if (signedOutCheck && signedOutCheck()) {
            completion.complete(Error{Errc::SignedOut, "account signed out", {}});
            return;
        }

        Authorization auth{self->m_token, {}};
        if (self->m_authorizer) {
            auto authRes = self->m_authorizer(combinedStop);
            if (!authRes) {
                completion.complete(authRes.error());
                return;
            }
            auth = std::move(authRes).value();
            std::lock_guard lock(self->m_mutex);
            self->m_signedOut = auth.signedOut;
        }
        if (auth.signedOut && auth.signedOut()) {
            completion.complete(Error{Errc::SignedOut, "account signed out", {}});
            return;
        }
        if (!auth.token.empty()) {
            req.headers["authorization"] = "Bearer " + auth.token;
        }
        if (auth.signedOut) {
            self->m_transport->watchSession(auth.signedOut, {});
        }

        if (!self->m_expectedInstance.empty()) {
            auto pinnedOp = pinnedIdentityExchange(
                *self->m_client, std::move(req), self->m_expectedInstance, 30000, combinedStop);
            (void)std::move(pinnedOp).forward([completion, outerLink = std::move(outerLink)](
                                                  Result<Response> response) mutable {
                outerLink.reset();
                completion.complete(parseTrpcDataJson(std::move(response)));
            });
            return;
        }

        self->m_transport->send(
            std::move(req),
            [completion, outerLink = std::move(outerLink)](Result<Response> response) mutable {
                outerLink.reset();
                completion.complete(parseTrpcDataJson(std::move(response)));
            },
            combinedStop);
    });
    if (!queued) {
        completion.complete(queued.error());
    }
    return op;
}

ShutdownStatus ServerSession::shutdown(Clock::time_point deadline) {
    std::unique_lock shutdownLock(m_shutdownMutex, std::defer_lock);
    if (deadline == Clock::time_point::max()) {
        shutdownLock.lock();
    } else if (!shutdownLock.try_lock_until(deadline)) {
        return ShutdownStatus::TimedOut;
    }

    m_stop.request_stop();
    const auto feedStatus = m_changeFeed.shutdown(deadline);
    const auto transportStatus = m_transport->shutdown(deadline);
    std::shared_ptr<Lane> lane;
    {
        std::lock_guard lock(m_mutex);
        lane = m_work;
    }
    const auto workStatus = lane ? lane->shutdown(deadline) : ShutdownStatus::Complete;
    const auto clientStatus = m_client->shutdown(deadline);
    return (feedStatus == ShutdownStatus::Complete && transportStatus == ShutdownStatus::Complete &&
            workStatus == ShutdownStatus::Complete && clientStatus == ShutdownStatus::Complete)
               ? ShutdownStatus::Complete
               : ShutdownStatus::TimedOut;
}

} // namespace nodetool::session
