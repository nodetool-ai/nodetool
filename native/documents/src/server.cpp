#include <nodetool/core/stop_link.h>
#include <nodetool/documents/server.h>

#include <nodetool/net/egress.h>
#include <nodetool/session/identity.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <limits>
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

std::string_view resourceTypeOf(DocumentKind kind) noexcept {
    switch (kind) {
    case DocumentKind::Workflow: return "workflow";
    case DocumentKind::Script: return "script";
    case DocumentKind::Storyboard: return "storyboard";
    case DocumentKind::ImageDocument: return "imagedocument";
    case DocumentKind::Timeline: return "timelinesequence";
    case DocumentKind::NativeGame: return "game";
    case DocumentKind::JsScript: return "jsscript";
    case DocumentKind::Application: return "application";
    }
    return {};
}

ChangeEvent mapEventKind(session::EventKind kind) noexcept {
    switch (kind) {
    case session::EventKind::Created: return ChangeEvent::Created;
    case session::EventKind::Updated: return ChangeEvent::Updated;
    case session::EventKind::Deleted: return ChangeEvent::Deleted;
    case session::EventKind::Resync: return ChangeEvent::Resync;
    }
    return ChangeEvent::Updated;
}

std::string field(const Json& object, std::string_view camel, std::string_view snake) {
    if (!object.is_object()) return {};
    if (object.contains(camel)) return jsonString(object, camel);
    return jsonString(object, snake);
}

// A native game answers its document, whose integer revision is the Documents revision (R3).
Revision gameRevisionOf(const Json& document) {
    if (!document.is_object() || !document.contains("revision") || !document["revision"].is_number_integer()) return {};
    return {std::to_string(document["revision"].get<long long>()), 0};
}

// workflows.autosave's AUTOSAVE_RATE_LIMIT_MS in packages/websocket.
constexpr std::int64_t kAutosaveRateLimitMs = 30000;

Revision revisionOf(DocumentKind kind, const Json& row) {
    if (kind == DocumentKind::NativeGame) return gameRevisionOf(row);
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

using nodetool::StopLink;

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

// Thread-safe. mutex guards grants and tracked cancellations.
// Authorization and revocation are coordinated centrally by ServerSession.
struct State : std::enable_shared_from_this<State> {
    State(std::shared_ptr<session::ServerSession> srvSession,
          bool ownsSrvSession,
          std::string expectedInst,
          unsigned workThreads,
          DocumentGrants initial)
        : session(std::move(srvSession)),
          ownsSession(ownsSrvSession),
          baseUrl(session->baseUrl()),
          baseOrigin(session->baseOrigin()),
          grants(std::move(initial)),
          work(std::make_shared<Lane>(workThreads ? workThreads : Lane::workThreads())),
          expectedInstance(std::move(expectedInst)) {}

    // Shared with ServerSession callers when injected, or uniquely owned by this backend.
    std::shared_ptr<session::ServerSession> session;
    const bool ownsSession;
    const std::string baseUrl;
    const std::string baseOrigin;
    mutable std::mutex mutex;
    DocumentGrants grants;
    // Admitted continuations and facade have independent lifetimes.
    std::shared_ptr<Lane> work;
    const std::string expectedInstance;
    std::stop_source stop;
    std::vector<std::weak_ptr<nodetool::detail::TaskState>> cancellations;
    std::size_t nextPrune = 256;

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
            } catch (...) {
                fire(handler, Error{Errc::Internal, "document worker threw an unknown exception", {}});
            }
        });
        if (!queued) fire(handler, queued.error());
        return bool(queued);
    }

    bool expired() { return session->isRevoked() || session->checkSignedOut(); }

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
        if (resolved.empty() || !session::isHttpOrigin(resolvedOrigin)) {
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
        auto self = shared_from_this();
        auto pending = std::make_shared<PendingRequest>(
            PendingRequest{std::move(request), std::move(reply), opStop, identity});
        auto link = std::make_shared<StopLink>(stop.get_token(), session->revocationStopToken(), opStop);
        auto authStop = link->source.get_token();
        session->authorize(
            [self, pending = std::move(pending), link = std::move(link)](Result<Authorization> auth) mutable {
                link.reset();
                if (!auth) {
                    pending->reply(auth.error());
                    return;
                }
                self->dispatch(std::move(*pending), auth.value());
            },
            std::move(authStop));
    }

    void dispatch(PendingRequest pending, const Authorization& auth) {
        if (expired()) {
            pending.reply(Error{Errc::SignedOut, "account signed out", {}});
            return;
        }
        if (!auth.token.empty()) pending.request.headers["authorization"] = "Bearer " + auth.token;
        if (pending.identity) {
            identityRequest(std::move(pending));
            return;
        }
        auto self = shared_from_this();
        const auto priority = std::min(pending.request.priority, Priority::Default);
        auto link = std::make_shared<StopLink>(stop.get_token(), session->revocationStopToken(), pending.opStop);
        auto transferStop = link->source.get_token();
        session->transport().send(
            std::move(pending.request),
            [self, reply = std::move(pending.reply), priority, link = std::move(link)](
                Result<Response> response) mutable {
                link.reset();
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

    // The instance proof and the authenticated request share one pinned HTTP/1.1 socket via nodetool_net.
    void identityRequest(PendingRequest pending) {
        auto self = shared_from_this();
        const auto priority = std::min(pending.request.priority, Priority::Default);
        auto link = std::make_shared<StopLink>(stop.get_token(), session->revocationStopToken(), pending.opStop);
        auto transferStop = link->source.get_token();
        auto op = session::pinnedIdentityExchange(
            *session->client(), std::move(pending.request), expectedInstance, 30000, std::move(transferStop));
        (void)std::move(op).forward(
            [self, reply = std::move(pending.reply), priority, link = std::move(link)](
                Result<Response> response) mutable {
                link.reset();
                auto deliver = std::make_shared<Reply>(std::move(reply));
                (void)self->post(
                    priority,
                    [self, deliver, response = std::move(response)]() mutable {
                        if (self->expired()) fire(deliver, Result<Response>(Error{Errc::SignedOut, "account signed out", {}}));
                        else fire(deliver, std::move(response));
                    },
                    [deliver](Error error) { fire(deliver, Result<Response>(std::move(error))); });
            });
    }

    void mutate(std::string_view procedure, const Json& input, std::stop_token opStop,
                std::function<void(Result<Json>)> done) {
        Request post{session::trpcMutationUrl(baseUrl, procedure),
                     {},
                     Priority::Interactive,
                     false,
                     true,
                     input.dump(),
                     {}};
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
        const auto url = session::trpcQueryUrl(m_state->baseUrl, routerOf(kind) + ".get", Json{{"id", id}}.dump());
        m_state->request(
            Request{url, {}, p, false, false, {}, {}},
            [completion, kind, id](Result<Response> response) {
                auto data = documentReply(std::move(response));
                if (!data) {
                    completion.complete(data.error());
                    return;
                }
                Json row = data.value().is_object() ? data.value() : Json::object();
                std::string workspaceId;
                if (kind == DocumentKind::NativeGame) {
                    // nativeGames.get answers the workspace beside the document. The body stays the document.
                    if (auto found = row.find("workspaceId"); found != row.end()) {
                        if (found->is_string()) workspaceId = found->get<std::string>();
                        row.erase(found);
                    }
                }
                completion.complete(DocumentEnvelope{kind, id, revisionOf(kind, row), jsonBytes(row), std::move(workspaceId)});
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
                                      kind, jsonString(row, "id"), revisionOf(kind, row), jsonBytes(row)});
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
        if (kind == DocumentKind::NativeGame) {
            completion.complete(Error{Errc::Unsupported, "nativeGames has no delete procedure", id});
            return op;
        }
        m_state->mutate(routerOf(kind) + ".delete", Json{{"id", id}}, completion.stopToken(),
                        [completion](Result<Json> data) {
                            completion.complete(data ? Result<void>() : Result<void>(data.error()));
                        });
        return op;
    }

    // workflows.versions.* on the session, as EditorRpc calls them. The server
    // has no get, so Get lists the versions and picks one.
    Op<Bytes> workflowVersions(VersionCall call, Bytes input) override {
        Completion<Bytes> completion;
        auto op = completion.operation();
        m_state->track(completion);
        const bool write = call != VersionCall::List && call != VersionCall::Get;
        if (auto error = denied(*m_state, DocumentKind::Workflow, write)) {
            completion.complete(*error);
            return op;
        }
        const auto view = input.view();
        Json body = Json::parse(std::string_view(reinterpret_cast<const char*>(view.data()), view.size()), nullptr,  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
                                false);
        if (body.is_discarded() || !body.is_object()) {
            completion.complete(Error{Errc::Invalid, "version input is not a JSON object", {}});
            return op;
        }
        // The member that names the wanted version, for Get.
        std::pair<std::string, Json> wanted;
        if (call == VersionCall::Get) {
            wanted = body.contains("version_id") ? std::pair<std::string, Json>{"id", body["version_id"]}
                                                 : std::pair<std::string, Json>{"version", body.value("version", Json())};
            body = Json{{"id", body.value("id", Json())}, {"limit", kVersionPage}};
        }
        const std::string procedure =
            "workflows.versions." + std::string(versionCallName(write ? call : VersionCall::List));
        getVersion(m_state, procedure, std::move(body), write, call, std::move(wanted), completion, false);
        return op;
    }

    // The first page of versions most Gets need. The list has no cursor, so a
    // miss on a full page lists the whole history once.
    static constexpr int kVersionPage = 100;
    static void getVersion(const std::shared_ptr<State>& state, const std::string& procedure, Json body, bool write,
                           VersionCall call, std::pair<std::string, Json> wanted, Completion<Bytes> completion,
                           bool whole) {
        auto inner = state->session->callTrpc(procedure, body.dump(), write, Priority::Interactive,
                                              completion.stopToken());
        (void)std::move(inner).forward([state, procedure, body, write, completion, call, wanted = std::move(wanted),
                                        whole](Result<std::string> reply) mutable {
            if (!reply) {
                completion.complete(reply.error());
                return;
            }
            const Json data = Json::parse(reply.value(), nullptr, false);
            if (data.is_discarded()) {
                completion.complete(Error{Errc::Corrupt, "tRPC result.data is not JSON", {}});
                return;
            }
            if (call != VersionCall::Get) {
                completion.complete(jsonBytes(data));
                return;
            }
            const Json versions = data.is_object() ? data.value("versions", Json::array()) : Json::array();
            for (const auto& version : versions) {
                if (version.is_object() && version.contains(wanted.first) && version[wanted.first] == wanted.second) {
                    completion.complete(jsonBytes(version));
                    return;
                }
            }
            if (!whole && versions.is_array() && versions.size() >= static_cast<std::size_t>(kVersionPage)) {
                body["limit"] = std::numeric_limits<std::int32_t>::max();
                getVersion(state, procedure, std::move(body), write, call, std::move(wanted), completion, true);
                return;
            }
            completion.complete(Error{Errc::NotFound, "Version not found", {}});
        });
    }

    Subscription watch(DocumentKind kind, std::string id, std::shared_ptr<Receiver> on,
                       std::function<void(const DocumentEvent&)> fn) override {
        if (!on || !fn) return {};
        const auto resType = resourceTypeOf(kind);
        if (resType.empty()) return {};
        auto state = m_state;
        return m_state->session->watch(
            {std::string(resType)},
            std::move(on),
            [state = std::move(state), kind, watchedId = std::move(id), fn = std::move(fn)](
                const session::ResourceChangeEvent& ev) {
                if (state->stop.stop_requested() || state->session->isRevoked()) return;
                std::string currentProjectId;
                {
                    std::lock_guard lock(state->mutex);
                    const bool ok =
                        std::find(state->grants.readDocuments.begin(), state->grants.readDocuments.end(), kind) !=
                            state->grants.readDocuments.end() ||
                        std::find(state->grants.writeDocuments.begin(), state->grants.writeDocuments.end(), kind) !=
                            state->grants.writeDocuments.end();
                    if (!ok) return;
                    currentProjectId = state->grants.projectId;
                }
                if (ev.event == session::EventKind::Resync) {
                    DocumentEvent resync;
                    resync.kind = kind;
                    resync.event = ChangeEvent::Resync;
                    fn(resync);
                    return;
                }
                if (!currentProjectId.empty() && (ev.projectId.empty() || ev.projectId != currentProjectId)) {
                    return;
                }
                if (!watchedId.empty() && ev.id != watchedId) return;
                DocumentEvent docEvent;
                docEvent.kind = kind;
                docEvent.id = ev.id;
                docEvent.event = mapEventKind(ev.event);
                // A game event carries the row's timestamp, not the integer revision. The
                // consumer loads the game to read its revision.
                if (docEvent.event != ChangeEvent::Deleted && kind != DocumentKind::NativeGame) {
                    docEvent.revision.updatedAt = ev.updatedAt;
                    docEvent.revision.schemaVersion = ev.schemaVersion;
                }
                docEvent.writerInstance = ev.writerInstance;
                docEvent.ops = ev.ops;
                fn(docEvent);
            });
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
        }
        for (auto& weak : cancel) {
            if (auto completion = weak.lock()) completion->cancel(false);
        }
    }

    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override {
        requestStop();
        const auto sessionStatus =
            m_state->ownsSession ? m_state->session->shutdown(deadline) : ShutdownStatus::Complete;
        const auto work = m_state->work->shutdown(deadline);
        return sessionStatus == ShutdownStatus::Complete && work == ShutdownStatus::Complete ? ShutdownStatus::Complete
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
            const auto url = session::trpcQueryUrl(m_state->baseUrl, procedure, input.dump());
            m_state->request(
                Request{url, {}, Priority::Interactive, false, false, {}, {}},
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

    // nativeGames.save keeps its inputs (R2): the integer base revision and the document.
    // It takes no mutation id. The server derives one from the payload and replays a
    // retry, so a lost reply answers the candidate it committed and its revision, not
    // a conflict and not a newer document (G3). The reply carries neither the project
    // nor whether it replayed, so SaveResult leaves both empty.
    static void sendGame(const std::shared_ptr<State>& state, const Completion<SaveResult>& completion,
                         const SaveRequest& request, const Json& body) {
        long long expected = -1;
        const auto& base = request.base.updatedAt;
        if (!base.empty() && base.size() <= 18 && std::all_of(base.begin(), base.end(), [](char c) { return c >= '0' && c <= '9'; })) {
            expected = std::stoll(base);
        }
        if (expected < 0 || !body.contains("document") || !body["document"].is_object()) {
            completion.complete(Error{Errc::Invalid, "a native game save needs an integer base revision and a document", {}});
            return;
        }
        const Json input{{"id", request.id}, {"expectedRevision", expected}, {"document", body["document"]}};
        state->mutate("nativeGames.save", input, completion.stopToken(), [completion](Result<Json> data) {
            if (!data) {
                completion.complete(data.error());
                return;
            }
            SaveResult result{gameRevisionOf(data.value()), {}, false};
            if (result.revision.updatedAt.empty()) {
                completion.complete(Error{Errc::Corrupt, "save reply has no revision", {}});
                return;
            }
            completion.complete(std::move(result));
        });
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
                if (request.kind == DocumentKind::NativeGame) {
                    sendGame(state, completion, request, body);
                    return;
                }
                const bool workflow = request.kind == DocumentKind::Workflow;
                const auto& options = request.options;
                const bool versioned = workflow && !options.saveType.empty();
                if (versioned && options.saveType != "autosave" && options.saveType != "checkpoint") {
                    completion.complete(Error{Errc::Invalid, "saveType is autosave, checkpoint or empty", {}});
                    return;
                }
                // workflows.autosave takes a strict input: the graph, name and access only.
                Json input = versioned ? Json::object() : body;
                if (versioned) {
                    for (const char* key : {"graph", "name", "access"}) {
                        if (body.contains(key)) input[key] = body[key];
                    }
                    input["save_type"] = options.saveType;
                    if (options.force) input["force"] = true;
                    if (!options.description.empty()) input["description"] = options.description;
                }
                input["id"] = request.id;
                input[workflow ? "expected_updated_at" : "baseUpdatedAt"] = request.base.updatedAt;
                input[workflow ? "mutation_id" : "mutationId"] = request.mutationId;
                input[workflow ? "editing_instance" : "editingInstance"] = request.editingInstance;
                state->mutate(routerOf(request.kind) + (versioned ? ".autosave" : ".update"), input, completion.stopToken(),
                              [completion, kind = request.kind](Result<Json> data) {
                                  if (!data) {
                                      completion.complete(data.error());
                                      return;
                                  }
                                  const Json row = data.value().is_object() ? data.value() : Json::object();
                                  // The server skips an autosave within its rate limit (30 s) and writes nothing.
                                  if (jsonBool(row, "skipped", false)) {
                                      Error busy{Errc::Busy, "autosave rate limited", {}, true};
                                      busy.retryAfterMs = kAutosaveRateLimitMs;
                                      completion.complete(std::move(busy));
                                      return;
                                  }
                                  SaveResult result{revisionOf(kind, row), field(row, "projectId", "project_id"),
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

std::unique_ptr<Transport> makeTransport(unsigned connections) {
    return nodetool::session::makeTransport(connections);
}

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
    std::shared_ptr<session::ServerSession> srvSession;
    bool ownsSession = false;
    std::string expectedInstance = options.expectedInstance;

    if (options.session) {
        if (!expectedInstance.empty() && expectedInstance != options.session->expectedInstance()) {
            return Error{Errc::Invalid, "expectedInstance conflicts with shared ServerSession", {}};
        }
        srvSession = std::move(options.session);
        ownsSession = false;
        if (expectedInstance.empty()) {
            expectedInstance = srvSession->expectedInstance();
        }
    } else {
        session::SessionOptions sessionOpts;
        sessionOpts.baseUrl = std::move(options.baseUrl);
        sessionOpts.authorizer = std::move(options.authorizer);
        sessionOpts.token = std::move(options.token);
        sessionOpts.accountKey = std::move(options.accountKey);
        sessionOpts.expectedInstance = expectedInstance;
        sessionOpts.connections = options.connections;
        sessionOpts.transport = std::move(options.transport);
        auto created = session::ServerSession::create(std::move(sessionOpts));
        if (!created) {
            return created.error();
        }
        srvSession = std::move(created).value();
        ownsSession = true;
    }

    try {
        auto state = std::make_shared<State>(
            std::move(srvSession), ownsSession, std::move(expectedInstance), options.workThreads, std::move(grants));
        return std::unique_ptr<Documents>(std::make_unique<ServerDocuments>(std::move(state), newInstanceId()));
    } catch (const std::exception& error) {
        return Error{Errc::Internal, error.what(), {}};
    }
}

} // namespace nodetool::documents::server
