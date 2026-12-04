#include <nodetool/documents/server.h>

#include "identity_write.h"

#include <nodetool/net/egress.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cctype>
#include <mutex>
#include <random>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::documents::server {
namespace {

using Json = nlohmann::json;

// A handler that a rejected post and a throwing job can both reach runs once.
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

bool jsonBool(const Json& obj, std::string_view key, bool fallback = false) {
    if (!obj.is_object()) return fallback;
    const auto it = obj.find(key);
    if (it == obj.end() || !it->is_boolean()) return fallback;
    return it->get<bool>();
}

// A document procedure's error. Conflict names the current revision in subject.
// Cancelled, Timeout, Offline and a retryable Internal leave the outcome unknown.
Error documentError(const Json& error, int status) {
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

Result<Json> documentReply(Result<Response> response) {
    if (!response) return response.error();
    const Json parsed = Json::parse(response.value().body, nullptr, false);
    const Json object = (!parsed.is_discarded() && parsed.is_object()) ? parsed : Json::object();
    if (object.contains("error")) {
        const Json errObj = object["error"].is_object() ? object["error"] : Json::object();
        return documentError(errObj, response.value().status);
    }
    if (response.value().status != 200) return documentError(Json::object(), response.value().status);
    const auto resIt = object.find("result");
    if (resIt == object.end() || !resIt->is_object() || !resIt->contains("data")) {
        return Error{Errc::Corrupt, "missing tRPC result.data", {}};
    }
    return (*resIt)["data"];
}

std::string routerOf(DocumentKind kind) { return std::string(trpcRouterName(kind)); }

std::string field(const Json& object, std::string_view camel, std::string_view snake) {
    if (!object.is_object()) return {};
    if (object.contains(camel)) return jsonString(object, camel);
    return jsonString(object, snake);
}

Revision revisionOf(const Json& row) {
    int version = 0;
    if (row.is_object()) {
        version = row.contains("schemaVersion") ? jsonInt(row, "schemaVersion", 0)
                                                : jsonInt(row, "schema_version", 0);
    }
    return {field(row, "updatedAt", "updated_at"), version};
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

std::string queryUrl(std::string_view baseUrl, std::string_view procedure, const Json& input) {
    const std::string pathAndQuery = "/trpc/" + std::string(procedure) + "?input=" + percentEncode(input.dump());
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

// Immutable queued request. Work owns the authorizer and Net owns its resulting request.
struct PendingRequest {
    Request request;
    Reply reply;
    std::stop_token opStop = {};
    bool identity = false;
};

// Thread-safe. mutex guards grants, authorizer queue, signedOut, and tracked cancellations.
struct State : std::enable_shared_from_this<State> {
    State(ServerOptions options, DocumentGrants initial, std::string normalizedOrigin)
        : baseUrl(std::move(options.baseUrl)), baseOrigin(std::move(normalizedOrigin)), grants(std::move(initial)),
          authorizer(std::move(options.authorizer)), token(std::move(options.token)),
          work(std::make_shared<Lane>(options.workThreads ? options.workThreads : Lane::workThreads())),
          net(options.transport ? std::move(options.transport) : makeTransport(options.connections)),
          expectedInstance(std::move(options.expectedInstance)) {}

    const std::string baseUrl;
    const std::string baseOrigin;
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
        const std::string resolved = nodetool::net::resolveRedirectUrl(baseUrl, request.url);
        const std::string resolvedOrigin = nodetool::net::originOf(resolved);
        if (resolved.empty() || !isHttpOrigin(resolvedOrigin)) {
            reply(Error{Errc::Invalid, "unusable server URL", {}});
            return;
        }
        request.url = resolved;
        request.headers["accept-encoding"] = "identity";
        if (resolvedOrigin != baseOrigin) {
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

    // The instance proof and the authenticated request share one pinned keep-alive socket on a Work thread.
    void identityWrite(PendingRequest pending) {
        auto self = shared_from_this();
        auto deliver = std::make_shared<Reply>(std::move(pending.reply));
        const Priority priority = pending.request.priority;
        (void)post(
            priority,
            [self, pending = std::move(pending), deliver]() mutable {
                StopLink link(self->stop.get_token(), pending.opStop);
                auto written = internal::identityRequest(pending.request, self->expectedInstance, 30000,
                                                         link.source.get_token());
                if (self->expired()) {
                    fire(deliver, Result<Response>(Error{Errc::SignedOut, "account signed out", {}}));
                    return;
                }
                fire(deliver, std::move(written));
            },
            [deliver](Error error) { fire(deliver, Result<Response>(std::move(error))); });
    }

    void mutate(std::string_view procedure, const Json& input, std::stop_token opStop,
                std::function<void(Result<Json>)> done) {
        Request post{nodetool::net::resolveRedirectUrl(baseUrl, "/trpc/" + std::string(procedure)),
                     {},
                     Priority::Interactive,
                     false,
                     true,
                     input.dump()};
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
        const auto url = queryUrl(m_state->baseUrl, routerOf(kind) + ".get", Json{{"id", id}});
        m_state->request(
            Request{url, {}, p, false, false, {}},
            [completion, kind, id](Result<Response> response) {
                auto data = documentReply(std::move(response));
                if (!data) {
                    completion.complete(data.error());
                    return;
                }
                const Json row = data.value().is_object() ? data.value() : Json::object();
                completion.complete(DocumentEnvelope{kind, id, revisionOf(row), jsonBytes(row)});
            },
            completion.stopToken(), !m_state->expectedInstance.empty());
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
                const auto text = std::string_view(reinterpret_cast<const char*>(view.data()), view.size());
                const Json body = Json::parse(text, nullptr, false);
                if (body.is_discarded() || !body.is_object()) {
                    completion.complete(Error{Errc::Invalid, "document input is not a JSON object", {}});
                    return;
                }
                state->mutate(routerOf(kind) + ".create", body, completion.stopToken(),
                              [completion, kind](Result<Json> data) {
                                  if (!data) {
                                      completion.complete(data.error());
                                      return;
                                  }
                                  const Json row = data.value().is_object() ? data.value() : Json::object();
                                  completion.complete(DocumentEnvelope{
                                      kind, jsonString(row, "id"), revisionOf(row), jsonBytes(row)});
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
        m_state->mutate(routerOf(kind) + ".delete", Json{{"id", id}}, completion.stopToken(),
                        [completion](Result<Json> data) {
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

    Op<std::string> callTrpc(std::string procedure, std::string inputJson, bool mutation) {
        Completion<std::string> completion;
        auto op = completion.operation();
        m_state->track(completion);
        const Json input = Json::parse(inputJson, nullptr, false);
        if (input.is_discarded() || !input.is_object()) {
            completion.complete(Error{Errc::Invalid, "tRPC input is not a JSON object", {}});
            return op;
        }
        auto deliver = [completion](Result<Json> data) {
            if (!data) {
                completion.complete(data.error());
                return;
            }
            completion.complete(data.value().dump());
        };
        if (mutation) {
            m_state->mutate(procedure, input, completion.stopToken(), std::move(deliver));
        } else {
            const auto url = queryUrl(m_state->baseUrl, procedure, input);
            m_state->request(
                Request{url, {}, Priority::Interactive, false, false, {}},
                [deliver = std::move(deliver)](Result<Response> response) {
                    deliver(documentReply(std::move(response)));
                },
                completion.stopToken(), !m_state->expectedInstance.empty());
        }
        return op;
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
        const bool ok = write
                            ? (std::find(state.grants.writeDocuments.begin(), state.grants.writeDocuments.end(), kind) !=
                               state.grants.writeDocuments.end())
                            : (std::find(state.grants.readDocuments.begin(), state.grants.readDocuments.end(), kind) !=
                                   state.grants.readDocuments.end() ||
                               std::find(state.grants.writeDocuments.begin(), state.grants.writeDocuments.end(), kind) !=
                                   state.grants.writeDocuments.end());
        if (!ok) {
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
                const auto text = std::string_view(reinterpret_cast<const char*>(view.data()), view.size());
                const Json body = Json::parse(text, nullptr, false);
                if (body.is_discarded() || !body.is_object()) {
                    completion.complete(Error{Errc::Invalid, "save input is not a JSON object", {}});
                    return;
                }
                Json input = body;
                const bool workflow = request.kind == DocumentKind::Workflow;
                input["id"] = request.id;
                input[workflow ? "expected_updated_at" : "baseUpdatedAt"] = request.base.updatedAt;
                input[workflow ? "mutation_id" : "mutationId"] = request.mutationId;
                input[workflow ? "editing_instance" : "editingInstance"] = request.editingInstance;
                state->mutate(routerOf(request.kind) + ".update", input, completion.stopToken(),
                              [completion](Result<Json> data) {
                                  if (!data) {
                                      completion.complete(data.error());
                                      return;
                                  }
                                  const Json row = data.value().is_object() ? data.value() : Json::object();
                                  SaveResult result{revisionOf(row), field(row, "projectId", "project_id"),
                                                    jsonBool(row, "replayed", false)};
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

Op<std::string> callTrpc(Documents& documents, std::string procedure, std::string inputJson, bool mutation) {
    if (auto* server = dynamic_cast<ServerDocuments*>(&documents)) {
        return server->callTrpc(std::move(procedure), std::move(inputJson), mutation);
    }
    Completion<std::string> completion;
    auto op = completion.operation();
    completion.complete(Error{Errc::Unsupported, "Documents backend is not a server client", {}});
    return op;
}

Result<std::unique_ptr<Documents>> open(ServerOptions options, DocumentGrants grants) {
    const std::string origin = nodetool::net::originOf(options.baseUrl);
    if (!isHttpOrigin(origin) || (options.authorizer && options.accountKey.empty()) ||
        (!loopbackOrigin(origin) && options.token.empty() && options.accountKey.empty())) {
        return Error{Errc::Invalid, "server Documents needs a valid base URL and credentials for remote hosts", {}};
    }
    try {
        auto state = std::make_shared<State>(std::move(options), std::move(grants), origin);
        return std::unique_ptr<Documents>(std::make_unique<ServerDocuments>(std::move(state), newInstanceId()));
    } catch (const std::exception& error) {
        return Error{Errc::Internal, error.what(), {}};
    }
}

} // namespace nodetool::documents::server
