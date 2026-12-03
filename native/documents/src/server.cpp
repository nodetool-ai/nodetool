#include <nodetool/documents/server.h>

#include "identity_write.h"

#include <QHostAddress>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QStringList>
#include <QUrl>

#include <algorithm>
#include <mutex>
#include <random>
#include <utility>
#include <vector>

namespace nodetool::documents::server {
namespace {

// A handler that a rejected post and a throwing job can both reach runs once.
template<class Arg> void fire(const std::shared_ptr<std::function<void(Arg)>>& handler, Arg value) {
    if (auto call = std::exchange(*handler, {})) call(std::move(value));
}

// A document procedure's error. Conflict names the current revision in subject.
// Cancelled, Timeout, Offline and a retryable Internal leave the outcome unknown.
Error documentError(const QJsonObject& error, int status) {
    const auto data = error.value("data").toObject();
    const auto code = data.value("code").toString();
    const auto apiCode = data.value("apiCode").toString();
    const auto http = data.value("httpStatus").toInt(status);
    auto message = error.value("message").toString().toStdString();
    if (code == "CONFLICT" || apiCode == "ALREADY_EXISTS") {
        return {Errc::Conflict, std::move(message), data.value("currentUpdatedAt").toString().toStdString()};
    }
    if (code == "NOT_FOUND") return {Errc::NotFound, std::move(message), {}};
    if (apiCode == "UNKNOWN_FIELDS") {
        QStringList paths;
        std::vector<std::string> fields;
        for (const auto& path : data.value("unknownFields").toArray()) {
            paths << path.toString();
            fields.push_back(path.toString().toStdString());
        }
        return {Errc::Invalid, std::move(message), paths.join(u',').toStdString(), false, std::move(fields)};
    }
    if (code == "BAD_REQUEST") return {Errc::Invalid, std::move(message), {}};
    if (code == "UNAUTHORIZED") return {Errc::Unauthorized, std::move(message), {}};
    if (code == "FORBIDDEN") return {Errc::NotGranted, std::move(message), {}};
    if (code == "WRONG_SERVER") return {Errc::WrongServer, std::move(message), {}};
    if (http == 0) return {Errc::Offline, std::move(message), {}, true};
    if (http == 408 || http == 429 || http >= 500) {
        return {Errc::Internal, std::move(message), code.toStdString(), true};
    }
    return {Errc::Invalid, std::move(message), code.toStdString()};
}

Result<QJsonValue> documentReply(Result<Response> response) {
    if (!response) return response.error();
    const auto object = QJsonDocument::fromJson(QByteArray::fromStdString(response.value().body)).object();
    if (object.contains("error")) return documentError(object.value("error").toObject(), response.value().status);
    if (response.value().status != 200) return documentError({}, response.value().status);
    const auto result = object.value("result").toObject();
    if (!result.contains("data")) return Error{Errc::Corrupt, "missing tRPC result.data", {}};
    return result.value("data");
}

QString routerOf(DocumentKind kind) {
    const auto name = trpcRouterName(kind);
    return QString::fromUtf8(name.data(), static_cast<qsizetype>(name.size()));
}

QString field(const QJsonObject& object, const char* camel, const char* snake) {
    return object.contains(camel) ? object.value(camel).toString() : object.value(snake).toString();
}

Revision revisionOf(const QJsonObject& row) {
    const auto version = row.contains("schemaVersion") ? row.value("schemaVersion") : row.value("schema_version");
    return {field(row, "updatedAt", "updated_at").toStdString(), version.toInt(0)};
}

Bytes jsonBytes(const QJsonValue& value) {
    auto json = std::make_shared<const QByteArray>(
        value.isObject() ? QJsonDocument(value.toObject()).toJson(QJsonDocument::Compact)
                         : QJsonDocument(value.toArray()).toJson(QJsonDocument::Compact));
    const auto view = std::as_bytes(std::span(json->constData(), static_cast<std::size_t>(json->size())));
    return Bytes::adopt(json, view);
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

std::string queryUrl(const QUrl& base, const QString& procedure, const QJsonObject& input) {
    auto url = base.resolved(QUrl("/trpc/" + procedure));
    url.setQuery("input=" + QString::fromLatin1(QUrl::toPercentEncoding(
                                QString::fromUtf8(QJsonDocument(input).toJson(QJsonDocument::Compact)))),
                 QUrl::StrictMode);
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

// Immutable queued request. Work owns the authorizer and Net owns its resulting request.
struct PendingRequest {
    Request request;
    Reply reply;
    std::stop_token opStop = {};
    bool identity = false;
};

// Thread-safe. mutex guards grants, authorizer queue, signedOut, and tracked cancellations.
struct State : std::enable_shared_from_this<State> {
    State(ServerOptions options, DocumentGrants initial)
        : base(QString::fromStdString(options.baseUrl)), grants(std::move(initial)),
          authorizer(std::move(options.authorizer)), token(std::move(options.token)),
          work(std::make_shared<Lane>(options.workThreads ? options.workThreads : Lane::workThreads())),
          net(options.transport ? std::move(options.transport) : makeTransport(options.connections)),
          expectedInstance(std::move(options.expectedInstance)) {}

    const QUrl base;
    mutable std::mutex mutex;
    DocumentGrants grants;
    const Authorizer authorizer;
    const std::string token;
    // Admitted continuations and facade have independent lifetimes.
    std::shared_ptr<Lane> work;
    std::unique_ptr<Transport> net;
    const std::string expectedInstance;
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

    void request(Request request, Reply reply, std::stop_token opStop = {}, bool identity = false) {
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
            dispatch({std::move(request), std::move(reply), opStop, identity}, {});
            return;
        }
        request.headers["x-nodetool-client"] = "native-documents/0.1.0";
        if (!authorizer) {
            dispatch({std::move(request), std::move(reply), opStop, identity}, Authorization{token, {}});
            return;
        }
        bool start = false;
        {
            std::lock_guard lock(mutex);
            authorizing.push_back({std::move(request), std::move(reply), opStop, identity});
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
        if (auth.signedOut) {
            net->watchSession(auth.signedOut, {});
        }
        if (pending.identity) {
            identityWrite(std::move(pending));
            return;
        }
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

    // The instance proof and the write share one connection on a Work thread.
    void identityWrite(PendingRequest pending) {
        auto self = shared_from_this();
        auto deliver = std::make_shared<Reply>(std::move(pending.reply));
        (void)post(
            Priority::Interactive,
            [self, pending = std::move(pending), deliver]() mutable {
                StopLink link(self->stop.get_token(), pending.opStop);
                auto written = internal::identityWrite(pending.request, self->expectedInstance, 30000, link.source.get_token());
                if (self->expired()) {
                    fire(deliver, Result<Response>(Error{Errc::SignedOut, "account signed out", {}}));
                    return;
                }
                fire(deliver, std::move(written));
            },
            [deliver](Error error) { fire(deliver, Result<Response>(std::move(error))); });
    }

    void mutate(const QString& procedure, const QJsonObject& input, std::stop_token opStop,
                std::function<void(Result<QJsonValue>)> done) {
        Request post{base.resolved(QUrl("/trpc/" + procedure)).toEncoded().toStdString(), {}, Priority::Interactive, false,
                     true, QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString()};
        request(
            std::move(post),
            [done = std::move(done)](Result<Response> response) { done(documentReply(std::move(response))); },  // NOLINT(clang-analyzer-cplusplus.NewDeleteLeaks): libc++ function capture owns and destroys its allocation.
            std::move(opStop), !expectedInstance.empty());
    }
};

// Thread-safe. Every job retains State and copies of its inputs, never this facade.
class ServerDocuments final : public Documents {
public:
    ServerDocuments(std::shared_ptr<State> state, std::string instance)
        : m_state(std::move(state)), m_instance(std::move(instance)) {}
    ServerDocuments(const ServerDocuments&) = delete;
    ServerDocuments& operator=(const ServerDocuments&) = delete;
    ~ServerDocuments() override { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::milliseconds(500)); }

    Op<DocumentEnvelope> load(DocumentKind kind, std::string id, Priority p) override {
        Completion<DocumentEnvelope> completion;
        auto op = completion.operation();
        m_state->track(completion);
        if (auto error = denied(*m_state, kind, false)) {
            completion.complete(*error);
            return op;
        }
        const auto url = queryUrl(m_state->base, routerOf(kind) + ".get", {{"id", QString::fromStdString(id)}});
        m_state->request(
            Request{url, {}, p, false, false, {}},
            [completion, kind, id](Result<Response> response) {
                auto data = documentReply(std::move(response));
                if (!data) {
                    completion.complete(data.error());
                    return;
                }
                const auto row = data.value().toObject();
                completion.complete(DocumentEnvelope{kind, id, revisionOf(row), jsonBytes(row)});
            },
            completion.stopToken());
        return op;
    }

    Op<DocumentEnvelope> create(DocumentKind kind, Bytes input) override {
        Completion<DocumentEnvelope> completion;
        auto op = completion.operation();
        m_state->track(completion);
        if (auto error = denied(*m_state, kind, true)) {
            completion.complete(*error);
            return op;
        }
        auto state = m_state;
        (void)state->post(
            Priority::Interactive,
            [state, completion, kind, input = std::move(input)] {
                const auto view = input.view();
                const auto body = QJsonDocument::fromJson(
                    QByteArray(reinterpret_cast<const char*>(view.data()), static_cast<qsizetype>(view.size())));  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): byte view of UTF-8 JSON
                if (!body.isObject()) {
                    completion.complete(Error{Errc::Invalid, "document input is not a JSON object", {}});
                    return;
                }
                state->mutate(routerOf(kind) + ".create", body.object(), completion.stopToken(),
                              [completion, kind](Result<QJsonValue> data) {
                                  if (!data) {
                                      completion.complete(data.error());
                                      return;
                                  }
                                  const auto row = data.value().toObject();
                                  completion.complete(DocumentEnvelope{
                                      kind, row.value("id").toString().toStdString(), revisionOf(row), jsonBytes(row)});
                              });
            },
            [completion](Error error) { completion.complete(std::move(error)); });
        return op;
    }

    Op<SaveResult> save(SaveRequest request) override { return send(m_state, m_instance, std::move(request)); }

    Op<void> remove(DocumentKind kind, std::string id) override {
        Completion<void> completion;
        auto op = completion.operation();
        m_state->track(completion);
        if (auto error = denied(*m_state, kind, true)) {
            completion.complete(*error);
            return op;
        }
        m_state->mutate(routerOf(kind) + ".delete", {{"id", QString::fromStdString(id)}}, completion.stopToken(),
                        [completion](Result<QJsonValue> data) {
                            completion.complete(data ? Result<void>() : Result<void>(data.error()));
                        });
        return op;
    }

    Subscription watch(DocumentKind, std::string, std::shared_ptr<Receiver>,
                       std::function<void(const DocumentEvent&)>) override {
        return {};
    }

    std::string_view backend() const noexcept override { return "server"; }
    std::string_view instanceId() const noexcept override { return m_instance; }

    DocumentGrants grants() const override {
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

protected:
    std::shared_ptr<Lane> codecLane() const override { return m_state->work; }

    std::function<Op<SaveResult>(SaveRequest)> saver() const override {
        return [state = m_state, instance = m_instance](SaveRequest request) {
            return send(state, instance, std::move(request));
        };
    }

private:
    static std::optional<Error> denied(State& state, DocumentKind kind, bool write) {
        std::lock_guard lock(state.mutex);
        const auto& kinds = write ? state.grants.writeDocuments : state.grants.readDocuments;
        if (std::find(kinds.begin(), kinds.end(), kind) == kinds.end()) {
            return Error{Errc::NotGranted, "document grant denied", write ? "writeDocuments" : "readDocuments"};
        }
        return {};
    }

    static Op<SaveResult> send(const std::shared_ptr<State>& state, const std::string& instance, SaveRequest request) {
        Completion<SaveResult> completion;
        auto op = completion.operation();
        state->track(completion);
        if (!detail::mutationIdValid(request.mutationId) || request.base.updatedAt.empty()) {
            completion.complete(Error{Errc::Invalid, "a save needs a 32-hex mutationId and a base revision", {}});
            return op;
        }
        if (auto error = denied(*state, request.kind, true)) {
            completion.complete(*error);
            return op;
        }
        if (request.editingInstance.empty()) request.editingInstance = instance;
        (void)state->post(
            Priority::Interactive,
            [state, completion, request = std::move(request)] {
                const auto view = request.body.view();
                const auto body = QJsonDocument::fromJson(
                    QByteArray(reinterpret_cast<const char*>(view.data()), static_cast<qsizetype>(view.size())));  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): byte view of UTF-8 JSON
                if (!body.isObject()) {
                    completion.complete(Error{Errc::Invalid, "save input is not a JSON object", {}});
                    return;
                }
                auto input = body.object();
                const bool workflow = request.kind == DocumentKind::Workflow;
                input.insert("id", QString::fromStdString(request.id));
                input.insert(workflow ? "expected_updated_at" : "baseUpdatedAt",
                             QString::fromStdString(request.base.updatedAt));
                input.insert(workflow ? "mutation_id" : "mutationId", QString::fromStdString(request.mutationId));
                input.insert(workflow ? "editing_instance" : "editingInstance",
                             QString::fromStdString(request.editingInstance));
                state->mutate(routerOf(request.kind) + ".update", input, completion.stopToken(),
                              [completion](Result<QJsonValue> data) {
                                  if (!data) {
                                      completion.complete(data.error());
                                      return;
                                  }
                                  const auto row = data.value().toObject();
                                  SaveResult result{revisionOf(row), field(row, "projectId", "project_id").toStdString(),
                                                    row.value("replayed").toBool()};
                                  if (result.revision.updatedAt.empty()) {
                                      completion.complete(Error{Errc::Corrupt, "save reply has no updatedAt", {}});
                                      return;
                                  }
                                  completion.complete(std::move(result));
                              });
            },
            [completion](Error error) { completion.complete(std::move(error)); });
        return op;
    }

    // Facade and admitted operations retain State independently.
    std::shared_ptr<State> m_state;
    const std::string m_instance;
};

} // namespace

void requestStop(Documents& documents) {
    if (auto* server = dynamic_cast<ServerDocuments*>(&documents)) server->requestStop();
}

Result<std::unique_ptr<Documents>> open(ServerOptions options, DocumentGrants grants) {
    const QUrl base(QString::fromStdString(options.baseUrl));
    if (!base.isValid() || base.host().isEmpty() || (base.scheme() != "http" && base.scheme() != "https") ||
        !base.userInfo().isEmpty() || (options.authorizer && options.accountKey.empty()) ||
        (!loopback(base) && options.token.empty() && options.accountKey.empty())) {
        return Error{Errc::Invalid, "server Documents needs a valid base URL and credentials for remote hosts", {}};
    }
    try {
        auto state = std::make_shared<State>(std::move(options), std::move(grants));
        return std::unique_ptr<Documents>(std::make_unique<ServerDocuments>(std::move(state), newInstanceId()));
    } catch (const std::exception& error) {
        return Error{Errc::Internal, error.what(), {}};
    }
}

} // namespace nodetool::documents::server
