#include <nodetool/rows/server.h>

#include <nodetool/net/egress.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <mutex>
#include <optional>
#include <random>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::rows::server {
namespace {

using Json = nlohmann::json;

template<class Arg> void fire(const std::shared_ptr<std::function<void(Arg)>>& handler, Arg value) {
    if (auto call = std::exchange(*handler, {})) call(std::move(value));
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

Error statusError(int status) {
    return {status == 404 ? Errc::NotFound : (status == 401 || status == 403) ? Errc::Unauthorized : Errc::Offline,
            "HTTP " + std::to_string(status), {}, status >= 500 || status == 429 || status == 408};
}

Result<Json> trpcReply(Result<Response> response) {
    if (!response) return response.error();
    const Json parsed = Json::parse(response.value().body, nullptr, false);
    const Json object = (!parsed.is_discarded() && parsed.is_object()) ? parsed : Json::object();
    if (object.contains("error")) {
        const Json emptyObj = Json::object();
        const Json& error = object["error"].is_object() ? object["error"] : emptyObj;
        const Json& data = (error.contains("data") && error["data"].is_object()) ? error["data"] : emptyObj;
        const std::string code = jsonString(data, "code");
        const int http = jsonInt(data, "httpStatus", response.value().status);
        std::string message = jsonString(error, "message");
        if (code == "NOT_FOUND") return Error{Errc::NotFound, std::move(message), {}};
        if (code == "FORBIDDEN") return Error{Errc::NotGranted, std::move(message), {}};
        if (code == "UNAUTHORIZED") return Error{Errc::Unauthorized, std::move(message), {}};
        if (code == "BAD_REQUEST") return Error{Errc::Invalid, std::move(message), {}};
        if (code == "WRONG_SERVER") return Error{Errc::WrongServer, std::move(message), {}};
        return Error{Errc::Internal, std::move(message), code, http == 408 || http == 429 || http >= 500};
    }
    if (response.value().status != 200) return statusError(response.value().status);
    const auto resIt = object.find("result");
    if (resIt == object.end() || !resIt->is_object() || !resIt->contains("data")) {
        return Error{Errc::Corrupt, "missing tRPC result.data", {}};
    }
    return (*resIt)["data"];
}

Bytes jsonBytes(const Json& value) {
    auto encoded = std::make_shared<const std::string>(value.dump());
    const auto view = std::as_bytes(std::span(encoded->data(), encoded->size()));
    return Bytes::adopt(std::move(encoded), view);
}

// Copyable stop-callback functor (no raw pointers).
struct ForwardStop {
    mutable std::stop_source target;
    void operator()() const noexcept { target.request_stop(); }
};

// Thread-safe. One stop of either source stops the combined token.
struct StopLink {
    StopLink(std::stop_token a, std::stop_token b)
        : first(std::move(a), ForwardStop{source}), second(std::move(b), ForwardStop{source}) {}
    std::stop_source source;
    std::stop_callback<ForwardStop> first;
    std::stop_callback<ForwardStop> second;
};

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

std::string queryUrl(std::string_view baseUrl, std::string_view procedure, std::string_view inputJson) {
    const std::string pathAndQuery = "/trpc/" + std::string(procedure) + "?input=" + percentEncode(inputJson);
    return nodetool::net::resolveRedirectUrl(baseUrl, pathAndQuery);
}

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

bool isHttpOrigin(std::string_view origin) noexcept {
    return origin.starts_with("http://") || origin.starts_with("https://");
}

bool loopbackOrigin(std::string_view origin) {
    const std::string host = hostOfOrigin(origin);
    return !host.empty() && nodetool::net::isLoopbackIpLiteral(host);
}

std::string newInstanceId() {
    std::random_device random;
    static constexpr char hex[] = "0123456789abcdef";
    std::string id;
    id.reserve(32);
    for (int i = 0; i < 32; ++i) id.push_back(hex[random() & 0xfU]);
    return id;
}

template<class K> bool listed(const std::vector<K>& kinds, K kind) {
    return std::find(kinds.begin(), kinds.end(), kind) != kinds.end();
}

// Immutable queued request. Work owns the authorizer and Net owns its resulting request.
struct PendingRequest {
    Request request;
    Reply reply;
    std::stop_token opStop = {};
};

// Thread-safe. mutex guards grants, authorizer queue, signedOut, and tracked cancellations.
struct State : std::enable_shared_from_this<State> {
    State(ServerOptions options, RowGrants initial, std::string normalizedOrigin)
        : baseUrl(std::move(options.baseUrl)), baseOrigin(std::move(normalizedOrigin)), grants(std::move(initial)),
          authorizer(std::move(options.authorizer)), token(std::move(options.token)),
          work(std::make_shared<Lane>(options.workThreads ? options.workThreads : Lane::workThreads())),
          net(options.transport ? std::move(options.transport) : makeTransport(options.connections)) {}

    const std::string baseUrl;
    const std::string baseOrigin;
    mutable std::mutex mutex;
    RowGrants grants;
    const Authorizer authorizer;
    const std::string token;
    // Admitted continuations and facade have independent lifetimes.
    std::shared_ptr<Lane> work;
    std::unique_ptr<Transport> net;
    std::stop_source stop;
    std::vector<std::weak_ptr<nodetool::detail::TaskState>> cancellations;
    std::size_t nextPrune = 256;
    std::vector<PendingRequest> authorizing;
    bool authRunning = false;
    std::function<bool()> signedOut;

    template<class T> void track(const Completion<T>& completion) {
        std::lock_guard lock(mutex);
        if (stop.stop_requested()) {
            completion.cancel();
        } else {
            if (cancellations.size() >= nextPrune) {
                std::erase_if(cancellations, [](const auto& weak) { return weak.expired(); });
                nextPrune = std::max<std::size_t>(256, cancellations.size() * 2);
            }
            cancellations.push_back(completion.weakState());
        }
    }

    bool post(Priority priority, std::function<void()> function, std::function<void(Error)> failed = {}) {
        auto handler = std::make_shared<std::function<void(Error)>>(std::move(failed));
        auto queued = work->post(priority, [function = std::move(function), handler](std::stop_token) {  // NOLINT(clang-analyzer-cplusplus.NewDeleteLeaks): libc++ function capture owns and destroys its allocation.
            try {
                function();
            } catch (const std::exception& exception) {
                fire(handler, Error{Errc::Internal, exception.what(), {}});
            }
        });
        if (!queued) fire(handler, queued.error());
        return bool(queued);
    }

    bool expired() {
        std::function<bool()> check;
        {
            std::lock_guard lock(mutex);
            check = signedOut;
        }
        return check && check();
    }

    void request(Request request, Reply reply, std::stop_token opStop = {}) {
        if (stop.stop_requested()) {
            reply(nodetool::detail::cancelled());
            return;
        }
        if (expired()) {
            reply(Error{Errc::SignedOut, "account signed out", {}});
            return;
        }
        const std::string resolved = nodetool::net::resolveRedirectUrl(baseUrl, request.url);
        const std::string resolvedOrigin = nodetool::net::originOf(resolved);
        if (resolved.empty() || !isHttpOrigin(resolvedOrigin)) {
            reply(Error{Errc::Invalid, "unusable server URL", {}});
            return;
        }
        request.url = resolved;
        request.headers["accept-encoding"] = "identity";
        if (resolvedOrigin != baseOrigin) {
            dispatch({std::move(request), std::move(reply), opStop}, {});
            return;
        }
        request.headers["x-nodetool-client"] = "native-rows/0.1.0";
        if (!authorizer) {
            dispatch({std::move(request), std::move(reply), opStop}, Authorization{token, {}});
            return;
        }
        bool start = false;
        {
            std::lock_guard lock(mutex);
            authorizing.push_back({std::move(request), std::move(reply), opStop});
            start = !authRunning;
            authRunning = true;
        }
        if (!start) return;
        auto self = shared_from_this();
        (void)post(
            Priority::Interactive,
            [self] {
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
            },
            [self](Error error) {
                std::vector<PendingRequest> waiting;
                {
                    std::lock_guard lock(self->mutex);
                    waiting.swap(self->authorizing);
                    self->authRunning = false;
                }
                for (auto& pending : waiting) pending.reply(error);
            });
    }

    void dispatch(PendingRequest pending, const Authorization& auth) {
        if (auth.signedOut && auth.signedOut()) {
            pending.reply(Error{Errc::SignedOut, "account signed out", {}});
            return;
        }
        if (!auth.token.empty()) pending.request.headers["authorization"] = "Bearer " + auth.token;
        if (auth.signedOut) net->watchSession(auth.signedOut, {});
        auto self = shared_from_this();
        const auto priority = std::min(pending.request.priority, Priority::Default);
        auto link = std::make_shared<StopLink>(stop.get_token(), pending.opStop);
        auto transferStop = link->source.get_token();
        net->send(
            std::move(pending.request),
            [self, reply = std::move(pending.reply), priority, link](Result<Response> response) mutable {
                auto deliver = std::make_shared<Reply>(std::move(reply));
                (void)self->post(
                    priority,
                    [self, deliver, response = std::move(response)]() mutable {
                        if (self->expired()) fire(deliver, Result<Response>(Error{Errc::SignedOut, "account signed out", {}}));
                        else fire(deliver, std::move(response));
                    },
                    [deliver](Error error) { fire(deliver, Result<Response>(std::move(error))); });
            },
            transferStop);
    }

    void query(std::string_view procedure, std::string_view inputJson, Priority priority, std::stop_token opStop,
               std::function<void(Result<Json>)> done) {
        const auto url = queryUrl(baseUrl, procedure, inputJson);
        request(
            Request{url, {}, priority, false, false, {}},
            [done = std::move(done)](Result<Response> response) { done(trpcReply(std::move(response))); },  // NOLINT(clang-analyzer-cplusplus.NewDeleteLeaks): libc++ function capture owns and destroys its allocation.
            std::move(opStop));
    }
};

// Thread-safe. Every job retains State and copies of its inputs, never this facade.
class ServerRows final : public Rows {
public:
    ServerRows(std::shared_ptr<State> state, std::string instance)
        : m_state(std::move(state)), m_instance(std::move(instance)) {}
    ServerRows(const ServerRows&) = delete;
    ServerRows& operator=(const ServerRows&) = delete;
    ~ServerRows() override { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::milliseconds(500)); }

    Op<Bytes> get(Kind kind, std::string_view id, Priority priority) override {
        Completion<Bytes> completion;
        auto op = completion.operation();
        m_state->track(completion);
        if (auto err = checkRow(kind)) {
            completion.complete(*err);
            return op;
        }
        const auto router = trpcRouterName(kind);
        if (router.empty()) {
            completion.complete(Error{Errc::Unsupported, "row kind is not supported on server", {}});
            return op;
        }
        const std::string proc = std::string(router) + ".get";
        const std::string input = Json{{"id", std::string(id)}}.dump();
        m_state->query(proc, input, priority, completion.stopToken(), [completion](Result<Json> data) {
            if (!data) {
                if (data.error().code == Errc::NotFound) {
                    static constexpr char kNull[] = "null";
                    const auto span = std::as_bytes(std::span(kNull, 4));
                    completion.complete(Bytes(std::vector<std::byte>(span.begin(), span.end())));
                    return;
                }
                completion.complete(data.error());
                return;
            }
            completion.complete(jsonBytes(data.value()));
        });
        return op;
    }

    Op<Bytes> getMany(Kind kind, std::span<const std::string> ids, Priority priority) override {
        Completion<Bytes> completion;
        auto op = completion.operation();
        m_state->track(completion);
        if (auto err = checkRow(kind)) {
            completion.complete(*err);
            return op;
        }
        const auto router = trpcRouterName(kind);
        if (router.empty()) {
            completion.complete(Error{Errc::Unsupported, "row kind is not supported on server", {}});
            return op;
        }
        if (ids.empty()) {
            static constexpr char kEmpty[] = "[]";
            const auto span = std::as_bytes(std::span(kEmpty, 2));
            completion.complete(Bytes(std::vector<std::byte>(span.begin(), span.end())));
            return op;
        }
        // Fan out .get queries in parallel and assemble results in caller order.
        // Thread-safe: mutex guards slots, remaining, and failed.
        struct Batch {
            std::mutex mutex;
            std::vector<std::optional<Json>> items;
            std::size_t remaining = 0;
            bool failed = false;
        };
        auto batch = std::make_shared<Batch>();
        batch->items.resize(ids.size());
        batch->remaining = ids.size();
        const std::string proc = std::string(router) + ".get";
        for (std::size_t i = 0; i < ids.size(); ++i) {
            const std::string input = Json{{"id", ids[i]}}.dump();
            m_state->query(proc, input, priority, completion.stopToken(),
                           [batch, i, completion](Result<Json> data) {
                               std::optional<Result<Bytes>> finalResult;
                               {
                                   std::lock_guard lock(batch->mutex);
                                   if (batch->failed) return;
                                   if (!data) {
                                       if (data.error().code != Errc::NotFound) {
                                           batch->failed = true;
                                           finalResult.emplace(data.error());
                                       }
                                   } else if (!data.value().is_null()) {
                                       batch->items[i] = std::move(data).value();
                                   }
                                   if (!finalResult && --batch->remaining == 0) {
                                       Json array = Json::array();
                                       for (const auto& slot : batch->items) {
                                           if (slot) array.push_back(*slot);
                                       }
                                       finalResult.emplace(jsonBytes(array));
                                   }
                               }
                               if (finalResult) completion.complete(std::move(*finalResult));
                           });
        }
        return op;
    }

    Op<Bytes> list(Kind kind, std::string query, Priority priority) override {
        Completion<Bytes> completion;
        auto op = completion.operation();
        m_state->track(completion);
        if (auto err = checkRow(kind)) {
            completion.complete(*err);
            return op;
        }
        const auto router = trpcRouterName(kind);
        if (router.empty()) {
            completion.complete(Error{Errc::Unsupported, "row kind is not supported on server", {}});
            return op;
        }
        const std::string proc = std::string(router) + ".list";
        const std::string input = query.empty() ? std::string("{}") : std::move(query);
        m_state->query(proc, input, priority, completion.stopToken(), [completion](Result<Json> data) {
            if (!data) {
                completion.complete(data.error());
                return;
            }
            completion.complete(jsonBytes(data.value()));
        });
        return op;
    }

    Op<RowPage> listPage(Kind kind, ListOptions options, Priority priority) override {
        Completion<RowPage> completion;
        auto op = completion.operation();
        m_state->track(completion);
        if (auto err = checkRow(kind)) {
            completion.complete(*err);
            return op;
        }
        const auto router = trpcRouterName(kind);
        if (router.empty()) {
            completion.complete(Error{Errc::Unsupported, "row kind is not supported on server", {}});
            return op;
        }
        const std::string proc = std::string(router) + ".list";
        const std::string input = serializeListOptions(kind, options);
        const auto cursorKey = listNextCursorKey(kind);
        m_state->query(proc, input, priority, completion.stopToken(), [completion, cursorKey](Result<Json> data) {
            if (!data) {
                completion.complete(data.error());
                return;
            }
            std::string nextCursor;
            if (data.value().is_object()) {
                if (!cursorKey.empty()) {
                    nextCursor = jsonString(data.value(), cursorKey);
                }
                if (nextCursor.empty()) {
                    nextCursor = jsonString(data.value(), "next_cursor");
                }
                if (nextCursor.empty()) {
                    nextCursor = jsonString(data.value(), "nextCursor");
                }
            }
            const bool hasMore = !nextCursor.empty();
            completion.complete(RowPage{jsonBytes(data.value()), std::move(nextCursor), hasMore});
        });
        return op;
    }

    Op<Bytes> loadDocument(DocumentKind kind, std::string_view id, Priority priority) override {
        Completion<Bytes> completion;
        auto op = completion.operation();
        m_state->track(completion);
        if (auto err = checkDocument(kind)) {
            completion.complete(*err);
            return op;
        }
        const auto router = documentTrpcRouterName(kind);
        const std::string proc = std::string(router) + ".get";
        const std::string input = Json{{"id", std::string(id)}}.dump();
        m_state->query(proc, input, priority, completion.stopToken(),
                       [completion, id = std::string(id)](Result<Json> data) {
                           if (!data) {
                               completion.complete(data.error());
                               return;
                           }
                           if (data.value().is_null()) {
                               completion.complete(Error{Errc::NotFound, "document not found", id});
                               return;
                           }
                           completion.complete(jsonBytes(data.value()));
                       });
        return op;
    }

    Subscription watch(Kind, std::shared_ptr<Receiver>, std::function<void(const RowEvent&)>) override { return {}; }

    std::string_view backend() const noexcept override { return "server"; }
    std::string_view instanceId() const noexcept override { return m_instance; }

    RowGrants grants() const override {
        std::lock_guard lock(m_state->mutex);
        return m_state->grants;
    }

    void setProject(std::string projectId) override {
        std::lock_guard lock(m_state->mutex);
        m_state->grants.projectId = std::move(projectId);
    }

    void requestStop() {
        m_state->stop.request_stop();
        std::vector<std::weak_ptr<nodetool::detail::TaskState>> cancel;
        {
            std::lock_guard lock(m_state->mutex);
            cancel.swap(m_state->cancellations);
            m_state->authorizing.clear();
        }
        for (auto& weak : cancel) {
            if (auto completion = weak.lock()) completion->cancel(false);
        }
    }

    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override {
        requestStop();
        const auto net = m_state->net->shutdown(deadline);
        const auto work = m_state->work->shutdown(deadline);
        return net == ShutdownStatus::Complete && work == ShutdownStatus::Complete ? ShutdownStatus::Complete
                                                                                   : ShutdownStatus::TimedOut;
    }

private:
    std::optional<Error> checkRow(Kind kind) const {
        std::lock_guard lock(m_state->mutex);
        if (!listed(m_state->grants.readRows, kind)) {
            return Error{Errc::NotGranted, "row grant denied", "readRows"};
        }
        return {};
    }

    std::optional<Error> checkDocument(DocumentKind kind) const {
        std::lock_guard lock(m_state->mutex);
        if (!listed(m_state->grants.readDocuments, kind)) {
            return Error{Errc::NotGranted, "document grant denied", "readDocuments"};
        }
        return {};
    }

    // Facade and admitted operations retain State independently.
    std::shared_ptr<State> m_state;
    const std::string m_instance;
};

} // namespace

void requestStop(Rows& rows) {
    if (auto* server = dynamic_cast<ServerRows*>(&rows)) server->requestStop();
}

Result<std::unique_ptr<Rows>> open(ServerOptions options, RowGrants grants) {
    const std::string origin = nodetool::net::originOf(options.baseUrl);
    if (!isHttpOrigin(origin) || (options.authorizer && options.accountKey.empty()) ||
        (!loopbackOrigin(origin) && options.token.empty() && options.accountKey.empty())) {
        return Error{Errc::Invalid, "server Rows needs a valid base URL and credentials for remote hosts", {}};
    }
    try {
        auto state = std::make_shared<State>(std::move(options), std::move(grants), origin);
        return std::unique_ptr<Rows>(std::make_unique<ServerRows>(std::move(state), newInstanceId()));
    } catch (const std::exception& error) {
        return Error{Errc::Internal, error.what(), {}};
    }
}

} // namespace nodetool::rows::server
