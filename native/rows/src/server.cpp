#include <nodetool/rows/server.h>

#include <QHostAddress>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QUrl>

#include <algorithm>
#include <mutex>
#include <optional>
#include <random>
#include <utility>
#include <vector>

namespace nodetool::rows::server {
namespace {

template<class Arg> void fire(const std::shared_ptr<std::function<void(Arg)>>& handler, Arg value) {
    if (auto call = std::exchange(*handler, {})) call(std::move(value));
}

Error statusError(int status) {
    return {status == 404 ? Errc::NotFound : (status == 401 || status == 403) ? Errc::Unauthorized : Errc::Offline,
            "HTTP " + std::to_string(status), {}, status >= 500 || status == 429 || status == 408};
}

Result<QJsonValue> trpcReply(Result<Response> response) {
    if (!response) return response.error();
    const auto object = QJsonDocument::fromJson(QByteArray::fromStdString(response.value().body)).object();
    if (object.contains("error")) {
        const auto error = object.value("error").toObject();
        const auto data = error.value("data").toObject();
        const auto code = data.value("code").toString();
        const auto http = data.value("httpStatus").toInt(response.value().status);
        auto message = error.value("message").toString().toStdString();
        if (code == "NOT_FOUND") return Error{Errc::NotFound, std::move(message), {}};
        if (code == "FORBIDDEN") return Error{Errc::NotGranted, std::move(message), {}};
        if (code == "UNAUTHORIZED") return Error{Errc::Unauthorized, std::move(message), {}};
        if (code == "BAD_REQUEST") return Error{Errc::Invalid, std::move(message), {}};
        if (code == "WRONG_SERVER") return Error{Errc::WrongServer, std::move(message), {}};
        return Error{Errc::Internal, std::move(message), code.toStdString(), http == 408 || http == 429 || http >= 500};
    }
    if (response.value().status != 200) return statusError(response.value().status);
    const auto result = object.value("result").toObject();
    if (!result.contains("data")) return Error{Errc::Corrupt, "missing tRPC result.data", {}};
    return result.value("data");
}

Bytes jsonBytes(const QJsonValue& value) {
    QByteArray encoded;
    if (value.isObject()) {
        encoded = QJsonDocument(value.toObject()).toJson(QJsonDocument::Compact);
    } else if (value.isArray()) {
        encoded = QJsonDocument(value.toArray()).toJson(QJsonDocument::Compact);
    } else if (value.isNull() || value.isUndefined()) {
        encoded = QByteArrayLiteral("null");
    } else {
        // Wrap scalar in an array and strip brackets for exact JSON serialization.
        const auto wrapped = QJsonDocument(QJsonArray{value}).toJson(QJsonDocument::Compact);
        encoded = wrapped.mid(1, wrapped.size() - 2);
    }
    auto owned = std::make_shared<const QByteArray>(std::move(encoded));
    const auto view = std::as_bytes(std::span(owned->constData(), static_cast<std::size_t>(owned->size())));
    return Bytes::adopt(owned, view);
}

// Thread-safe. One stop of either source stops the combined token.
struct StopLink {
    StopLink(std::stop_token a, std::stop_token b)
        : first(std::move(a), std::function<void()>([this] { source.request_stop(); })),
          second(std::move(b), std::function<void()>([this] { source.request_stop(); })) {}
    std::stop_source source;
    std::stop_callback<std::function<void()>> first;
    std::stop_callback<std::function<void()>> second;
};

std::string queryUrl(const QUrl& base, const QString& procedure, const QByteArray& inputJson) {
    auto url = base.resolved(QUrl("/trpc/" + procedure));
    url.setQuery("input=" + QString::fromLatin1(QUrl::toPercentEncoding(QString::fromUtf8(inputJson))), QUrl::StrictMode);
    return url.toEncoded().toStdString();
}

bool loopback(const QUrl& url) {
    QHostAddress address;
    return (address.setAddress(url.host()) && address.isLoopback()) || url.host() == "localhost";
}

bool sameOrigin(const QUrl& a, const QUrl& b) {
    return a.scheme() == b.scheme() && a.host().toLower() == b.host().toLower() &&
           a.port(a.scheme() == "https" ? 443 : 80) == b.port(b.scheme() == "https" ? 443 : 80);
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
    State(ServerOptions options, RowGrants initial)
        : base(QString::fromStdString(options.baseUrl)), grants(std::move(initial)),
          authorizer(std::move(options.authorizer)), token(std::move(options.token)),
          work(std::make_shared<Lane>(options.workThreads ? options.workThreads : Lane::workThreads())),
          net(options.transport ? std::move(options.transport) : makeTransport(options.connections)) {}

    const QUrl base;
    mutable std::mutex mutex;
    RowGrants grants;
    const Authorizer authorizer;
    const std::string token;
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
        const auto url = base.resolved(QUrl(QString::fromStdString(request.url)));
        if ((url.scheme() != "http" && url.scheme() != "https") || !url.userInfo().isEmpty()) {
            reply(Error{Errc::Invalid, "unusable server URL", {}});
            return;
        }
        request.url = url.toEncoded().toStdString();
        request.headers["accept-encoding"] = "identity";
        if (!sameOrigin(url, base)) {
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

    void query(const QString& procedure, const QByteArray& inputJson, Priority priority, std::stop_token opStop,
               std::function<void(Result<QJsonValue>)> done) {
        const auto url = queryUrl(base, procedure, inputJson);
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
        const auto proc = QString::fromUtf8(router.data(), static_cast<qsizetype>(router.size())) + ".get";
        const auto input = QJsonDocument(QJsonObject{{"id", QString::fromUtf8(id.data(), static_cast<qsizetype>(id.size()))}})
                               .toJson(QJsonDocument::Compact);
        m_state->query(proc, input, priority, completion.stopToken(), [completion](Result<QJsonValue> data) {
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
            std::vector<std::optional<QJsonValue>> items;
            std::size_t remaining = 0;
            bool failed = false;
        };
        auto batch = std::make_shared<Batch>();
        batch->items.resize(ids.size());
        batch->remaining = ids.size();
        const auto proc = QString::fromUtf8(router.data(), static_cast<qsizetype>(router.size())) + ".get";
        for (std::size_t i = 0; i < ids.size(); ++i) {
            const auto input = QJsonDocument(QJsonObject{{"id", QString::fromStdString(ids[i])}})
                                   .toJson(QJsonDocument::Compact);
            m_state->query(proc, input, priority, completion.stopToken(),
                           [batch, i, completion](Result<QJsonValue> data) {
                               std::optional<Result<Bytes>> finalResult;
                               {
                                   std::lock_guard lock(batch->mutex);
                                   if (batch->failed) return;
                                   if (!data) {
                                       if (data.error().code != Errc::NotFound) {
                                           batch->failed = true;
                                           finalResult.emplace(data.error());
                                       }
                                   } else if (!data.value().isNull() && !data.value().isUndefined()) {
                                       batch->items[i] = data.value();
                                   }
                                   if (!finalResult && --batch->remaining == 0) {
                                       QJsonArray array;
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
        const auto proc = QString::fromUtf8(router.data(), static_cast<qsizetype>(router.size())) + ".list";
        const QByteArray input = query.empty() ? QByteArrayLiteral("{}") : QByteArray::fromStdString(query);
        m_state->query(proc, input, priority, completion.stopToken(), [completion](Result<QJsonValue> data) {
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
        const auto proc = QString::fromUtf8(router.data(), static_cast<qsizetype>(router.size())) + ".list";
        const QByteArray input = QByteArray::fromStdString(serializeListOptions(options));
        m_state->query(proc, input, priority, completion.stopToken(), [completion](Result<QJsonValue> data) {
            if (!data) {
                completion.complete(data.error());
                return;
            }
            std::string nextCursor;
            if (data.value().isObject()) {
                const auto obj = data.value().toObject();
                if (obj.contains("next_cursor") && obj.value("next_cursor").isString()) {
                    nextCursor = obj.value("next_cursor").toString().toStdString();
                } else if (obj.contains("nextCursor") && obj.value("nextCursor").isString()) {
                    nextCursor = obj.value("nextCursor").toString().toStdString();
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
        const auto proc = QString::fromUtf8(router.data(), static_cast<qsizetype>(router.size())) + ".get";
        const auto input = QJsonDocument(QJsonObject{{"id", QString::fromUtf8(id.data(), static_cast<qsizetype>(id.size()))}})
                               .toJson(QJsonDocument::Compact);
        m_state->query(proc, input, priority, completion.stopToken(), [completion, id = std::string(id)](Result<QJsonValue> data) {
            if (!data) {
                completion.complete(data.error());
                return;
            }
            if (data.value().isNull() || data.value().isUndefined()) {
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

    std::shared_ptr<State> m_state;
    const std::string m_instance;
};

} // namespace

void requestStop(Rows& rows) {
    if (auto* server = dynamic_cast<ServerRows*>(&rows)) server->requestStop();
}

Result<std::unique_ptr<Rows>> open(ServerOptions options, RowGrants grants) {
    const QUrl base(QString::fromStdString(options.baseUrl));
    if (!base.isValid() || base.host().isEmpty() || (base.scheme() != "http" && base.scheme() != "https") ||
        !base.userInfo().isEmpty() || (options.authorizer && options.accountKey.empty()) ||
        (!loopback(base) && options.token.empty() && options.accountKey.empty())) {
        return Error{Errc::Invalid, "server Rows needs a valid base URL and credentials for remote hosts", {}};
    }
    try {
        auto state = std::make_shared<State>(std::move(options), std::move(grants));
        return std::unique_ptr<Rows>(std::make_unique<ServerRows>(std::move(state), newInstanceId()));
    } catch (const std::exception& error) {
        return Error{Errc::Internal, error.what(), {}};
    }
}

} // namespace nodetool::rows::server
