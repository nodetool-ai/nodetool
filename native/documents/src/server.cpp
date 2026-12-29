#include <nodetool/core/stop_link.h>
#include <nodetool/documents/server.h>

#include <nodetool/net/egress.h>
#include <nodetool/session/identity.h>

#include "common/save_json.h"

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

namespace savejson = nodetool::document_cores::savejson;
using Json = savejson::Ordered;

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

std::int64_t jsonInt64(const Json& obj, std::string_view key, std::int64_t fallback = 0) {
    if (!obj.is_object()) return fallback;
    const auto it = obj.find(key);
    if (it == obj.end() || !it->is_number_integer()) return fallback;
    return it->get<std::int64_t>();
}

std::string base64Encode(std::span<const std::byte> data) {
    static constexpr char kAlphabet[] =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve(((data.size() + 2) / 3) * 4);
    std::size_t i = 0;
    while (i + 2 < data.size()) {
        const auto a = static_cast<std::uint32_t>(data[i]);
        const auto b = static_cast<std::uint32_t>(data[i + 1]);
        const auto c = static_cast<std::uint32_t>(data[i + 2]);
        const std::uint32_t triple = (a << 16U) | (b << 8U) | c;
        out.push_back(kAlphabet[(triple >> 18U) & 0x3FU]);
        out.push_back(kAlphabet[(triple >> 12U) & 0x3FU]);
        out.push_back(kAlphabet[(triple >> 6U) & 0x3FU]);
        out.push_back(kAlphabet[triple & 0x3FU]);
        i += 3;
    }
    if (i < data.size()) {
        const auto a = static_cast<std::uint32_t>(data[i]);
        const bool hasSecond = (i + 1 < data.size());
        const auto b = hasSecond ? static_cast<std::uint32_t>(data[i + 1]) : 0U;
        const std::uint32_t triple = (a << 16U) | (b << 8U);
        out.push_back(kAlphabet[(triple >> 18U) & 0x3FU]);
        out.push_back(kAlphabet[(triple >> 12U) & 0x3FU]);
        out.push_back(hasSecond ? kAlphabet[(triple >> 6U) & 0x3FU] : '=');
        out.push_back('=');
    }
    return out;
}

LiveHistorySummary parseHistorySummary(const Json& obj) {
    LiveHistorySummary out;
    if (!obj.is_object()) return out;
    out.canUndo = jsonBool(obj, "canUndo", false);
    out.canRedo = jsonBool(obj, "canRedo", false);
    out.undoLabel = jsonString(obj, "undoLabel");
    out.redoLabel = jsonString(obj, "redoLabel");
    out.undoDepth = jsonInt64(obj, "undoDepth", 0);
    out.redoDepth = jsonInt64(obj, "redoDepth", 0);
    if (const auto it = obj.find("topUndoSeq"); it != obj.end() && it->is_number_integer()) {
        out.topUndoSeq = it->get<std::int64_t>();
    }
    if (const auto it = obj.find("topRedoSeq"); it != obj.end() && it->is_number_integer()) {
        out.topRedoSeq = it->get<std::int64_t>();
    }
    out.topUndoMutationId = jsonString(obj, "topUndoMutationId");
    out.topRedoMutationId = jsonString(obj, "topRedoMutationId");
    return out;
}

LiveMutationOutcome parseMutationOutcome(const Json& obj) {
    LiveMutationOutcome out;
    out.kind = jsonString(obj, "kind");
    out.id = jsonString(obj, "id");
    out.baseRevision = jsonInt64(obj, "baseRevision", 0);
    out.revision = jsonInt64(obj, "revision", 0);
    if (const auto it = obj.find("rebasedFrom"); it != obj.end() && it->is_number_integer()) {
        out.rebasedFrom = it->get<std::int64_t>();
    }
    out.updatedAt = jsonString(obj, "updatedAt");
    if (const auto it = obj.find("delta"); it != obj.end() && !it->is_null()) {
        out.deltaJson = it->is_string() ? it->get<std::string>() : savejson::stringifyExact(*it);
    }
    out.deltaOmitted = jsonBool(obj, "deltaOmitted", false);
    if (const auto it = obj.find("history"); it != obj.end()) {
        out.history = parseHistorySummary(*it);
    }
    if (const auto it = obj.find("idMap"); it != obj.end() && it->is_object()) {
        out.idMapJson = savejson::stringifyExact(*it);
    }
    out.replayed = jsonBool(obj, "replayed", false);
    return out;
}

Error liveRestError(const Json& obj, int status) {
    const std::string code = jsonString(obj, "code");
    std::string detail = jsonString(obj, "detail");
    if (detail.empty()) detail = jsonString(obj, "message");
    Json meta = Json::object();
    if (const auto it = obj.find("conflictCode"); it != obj.end() && it->is_string()) {
        meta["conflictCode"] = *it;
    }
    if (const auto it = obj.find("currentRevision"); it != obj.end() && it->is_number_integer()) {
        meta["currentRevision"] = *it;
    }
    if (const auto it = obj.find("currentUpdatedAt"); it != obj.end() && it->is_string()) {
        meta["currentUpdatedAt"] = *it;
    }
    if (const auto it = obj.find("failedIndex"); it != obj.end() && it->is_number_integer()) {
        meta["failedIndex"] = *it;
    }
    const std::string subject = meta.empty() ? code : meta.dump();
    if (status == 409 || code == "CONFLICT") {
        return {Errc::Conflict, std::move(detail), subject};
    }
    if (status == 404 || code == "NOT_FOUND") {
        return {Errc::NotFound, std::move(detail), subject};
    }
    if (status == 401 || code == "UNAUTHORIZED") {
        return {Errc::Unauthorized, std::move(detail), subject};
    }
    if (status == 403 || code == "FORBIDDEN") {
        return {Errc::NotGranted, std::move(detail), subject};
    }
    if (status == 400 || status == 413 || code == "BAD_REQUEST" || code == "PAYLOAD_TOO_LARGE") {
        return {Errc::Invalid, std::move(detail), subject};
    }
    if (status == 501 || code == "NOT_IMPLEMENTED") {
        return {Errc::Unsupported, std::move(detail), subject};
    }
    if (status == 0) {
        return {Errc::Offline, std::move(detail), {}, true};
    }
    if (status == 408 || status == 429 || status >= 500) {
        return {Errc::Internal, std::move(detail), subject, true};
    }
    return {Errc::Invalid, std::move(detail), subject};
}

Result<Json> liveRestReply(Result<Response> response) {
    if (!response) return response.error();
    const int status = response.value().status;
    Json parsed;
    std::string error;
    const bool valid = savejson::parseStrict(response.value().body, parsed, error, savejson::kMaxJsonDepth + 2)
                       && parsed.is_object();
    if (status < 200 || status >= 300) {
        return liveRestError(valid ? parsed : Json::object(), status);
    }
    if (!valid) {
        return Error{Errc::Corrupt, "live documents REST reply is not a JSON object", {}};
    }
    return parsed;
}

std::string liveBasePath(std::string_view baseUrl, std::string_view rawKind, std::string_view id,
                         std::string_view action) {
    const std::string_view norm = normalizeLiveDocumentKind(rawKind);
    const std::string_view kind = norm.empty() ? rawKind : norm;
    std::string url(baseUrl);
    while (!url.empty() && url.back() == '/') url.pop_back();
    url += "/api/documents/live/";
    url += session::percentEncode(kind);
    url += '/';
    url += session::percentEncode(id);
    url += '/';
    url += action;
    return url;
}

std::string appendScopeQuery(std::string url, bool hasQuery, std::string_view effectiveProjectId) {
    if (effectiveProjectId.empty()) return url;
    url += hasQuery ? "&scope=" : "?scope=";
    url += session::percentEncode(Json{{"projects", Json::array({effectiveProjectId})}}.dump());
    return url;
}

void applyScopeBody(Json& body, std::string_view effectiveProjectId) {
    if (!effectiveProjectId.empty()) {
        body["scope"] = Json{{"projects", Json::array({effectiveProjectId})}};
    }
}

Json parseOptionalObjectJson(std::string_view raw, const char* label, Result<void>& status) {
    if (raw.empty()) return Json();
    Json parsed = Json::parse(raw, nullptr, false);
    if (parsed.is_discarded() || !parsed.is_object()) {
        status = Error{Errc::Invalid, std::string(label) + " must be a JSON object", {}};
        return Json();
    }
    return parsed;
}

Json parseOptionalArrayJson(std::string_view raw, const char* label, Result<void>& status) {
    if (raw.empty()) return Json();
    Json parsed = Json::parse(raw, nullptr, false);
    if (parsed.is_discarded() || !parsed.is_array()) {
        status = Error{Errc::Invalid, std::string(label) + " must be a JSON array", {}};
        return Json();
    }
    return parsed;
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
    Json object;
    std::string error;
    if (!savejson::parseStrict(response.value().body, object, error, savejson::kMaxJsonDepth + 2)) {
        if (response.value().status != 200) { return documentError(Json::object(), response.value().status); }
        return Error{Errc::Corrupt, "Invalid tRPC document response", {}};
    }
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

// workflows.autosave's AUTOSAVE_RATE_LIMIT_MS in packages/websocket.
constexpr std::int64_t kAutosaveRateLimitMs = 30000;

Revision revisionOf(const Json& row) {
    int version = 0;
    if (row.is_object()) {
        version = row.contains("schemaVersion") ? jsonInt(row, "schemaVersion", 0)
                                                : jsonInt(row, "schema_version", 0);
    }
    return {field(row, "updatedAt", "updated_at"), version};
}

Bytes jsonBytes(const Json& value) {
    auto encoded = std::make_shared<const std::string>(savejson::stringifyExact(value));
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
                     savejson::stringifyExact(input),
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
                Json body;
                std::string error;
                if (!savejson::parseStrict(text, body, error) || !body.is_object()) {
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
        auto inner = state->session->callTrpc(procedure, savejson::stringifyExact(body), write, Priority::Interactive,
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
                if (docEvent.event != ChangeEvent::Deleted) {
                    docEvent.revision.updatedAt = ev.updatedAt;
                    docEvent.revision.schemaVersion = ev.schemaVersion;
                    docEvent.revision.rev = ev.revision;
                }
                docEvent.writerInstance = ev.writerInstance;
                docEvent.ops = ev.ops;
                docEvent.baseRevision = ev.baseRevision;
                docEvent.mutationId = ev.mutationId;
                docEvent.deltaJson = ev.deltaJson;
                docEvent.historyJson = ev.historyJson;
                docEvent.deltaOmitted = ev.deltaOmitted;
                docEvent.uiHintJson = ev.uiHintJson;
                docEvent.isUiHint = !ev.uiHintJson.empty();
                fn(docEvent);
            });
    }

    bool supportsLiveOps() const noexcept override { return true; }

    Op<LiveSnapshotResult> getSnapshot(std::string kind, std::string id, std::string projectId) override {
        Completion<LiveSnapshotResult> completion;
        auto op = completion.operation();
        m_state->track(completion);
        std::string effectiveProjectId;
        if (auto error = deniedLive(*m_state, kind, false, projectId, effectiveProjectId)) {
            completion.complete(*error);
            return op;
        }
        const std::string url = appendScopeQuery(liveBasePath(m_state->baseUrl, kind, id, "snapshot"),
                                                 false, effectiveProjectId);
        m_state->request(
            Request{url, {}, Priority::Interactive, false, false, {}, {}},
            [completion](Result<Response> response) {
                auto data = liveRestReply(std::move(response));
                if (!data) {
                    completion.complete(data.error());
                    return;
                }
                const Json& obj = data.value();
                LiveSnapshotResult out;
                out.kind = jsonString(obj, "kind");
                out.id = jsonString(obj, "id");
                out.projectId = jsonString(obj, "projectId");
                if (const auto it = obj.find("document"); it != obj.end()) {
                    out.documentJson = it->is_string() ? it->get<std::string>() : savejson::stringifyExact(*it);
                }
                out.revision = jsonInt64(obj, "revision", 0);
                out.updatedAt = jsonString(obj, "updatedAt");
                out.schemaVersion = jsonInt(obj, "schemaVersion", 0);
                if (const auto it = obj.find("history"); it != obj.end()) {
                    out.history = parseHistorySummary(*it);
                }
                if (const auto it = obj.find("cursor"); it != obj.end() && it->is_object()) {
                    out.cursorEpoch = jsonString(*it, "epoch");
                    if (const auto seqIt = it->find("seq"); seqIt != it->end() && seqIt->is_number_unsigned()) {
                        out.cursorSeq = seqIt->get<std::uint64_t>();
                    }
                }
                completion.complete(std::move(out));
            },
            completion.stopToken(), !m_state->expectedInstance.empty());
        return op;
    }

    Op<LiveDeltasSinceResult> getDeltasSince(std::string kind, std::string id, std::int64_t fromRevision,
                                             std::string projectId) override {
        Completion<LiveDeltasSinceResult> completion;
        auto op = completion.operation();
        m_state->track(completion);
        std::string effectiveProjectId;
        if (auto error = deniedLive(*m_state, kind, false, projectId, effectiveProjectId)) {
            completion.complete(*error);
            return op;
        }
        const std::string base = liveBasePath(m_state->baseUrl, kind, id, "deltas") +
                                 "?fromRevision=" + std::to_string(std::max<std::int64_t>(0, fromRevision));
        const std::string url = appendScopeQuery(base, true, effectiveProjectId);
        m_state->request(
            Request{url, {}, Priority::Interactive, false, false, {}, {}},
            [completion](Result<Response> response) {
                auto data = liveRestReply(std::move(response));
                if (!data) {
                    completion.complete(data.error());
                    return;
                }
                const Json& obj = data.value();
                LiveDeltasSinceResult out;
                out.kind = jsonString(obj, "kind");
                out.id = jsonString(obj, "id");
                out.currentRevision = jsonInt64(obj, "currentRevision", 0);
                out.updatedAt = jsonString(obj, "updatedAt");
                out.fullReloadRequired = jsonBool(obj, "fullReloadRequired", false);
                if (const auto it = obj.find("deltas"); it != obj.end() && it->is_array()) {
                    for (const auto& item : *it) {
                        if (!item.is_object()) continue;
                        LiveDeltaEntry entry;
                        entry.baseRevision = jsonInt64(item, "baseRevision", 0);
                        entry.revision = jsonInt64(item, "revision", 0);
                        entry.transitionType = jsonString(item, "transitionType");
                        entry.mutationId = jsonString(item, "mutationId");
                        entry.actorInstance = jsonString(item, "actorInstance");
                        if (const auto dIt = item.find("delta"); dIt != item.end() && !dIt->is_null()) {
                            entry.deltaJson = dIt->is_string() ? dIt->get<std::string>() : savejson::stringifyExact(*dIt);
                        }
                        entry.deltaOmitted = jsonBool(item, "deltaOmitted", false);
                        out.deltas.push_back(std::move(entry));
                    }
                }
                if (const auto it = obj.find("history"); it != obj.end()) {
                    out.history = parseHistorySummary(*it);
                }
                completion.complete(std::move(out));
            },
            completion.stopToken(), !m_state->expectedInstance.empty());
        return op;
    }

    Op<LiveMutationOutcome> applyOp(LiveApplyOpRequest request) override {
        Completion<LiveMutationOutcome> completion;
        auto op = completion.operation();
        m_state->track(completion);
        std::string effectiveProjectId;
        if (auto error = deniedLive(*m_state, request.kind, true, request.projectId, effectiveProjectId)) {
            completion.complete(*error);
            return op;
        }
        if (!detail::mutationIdValid(request.mutationId)) {
            completion.complete(Error{Errc::Invalid, "applyOp requires a 32-hex mutationId", "mutationId"});
            return op;
        }
        Result<void> ok;
        Json opJson = parseOptionalObjectJson(request.opJson, "op", ok);
        if (!ok || opJson.is_null()) {
            completion.complete(ok ? Error{Errc::Invalid, "op is required", "op"} : ok.error());
            return op;
        }
        Json contracts = parseOptionalObjectJson(request.nodeTypeContractsJson, "nodeTypeContracts", ok);
        if (!ok) {
            completion.complete(ok.error());
            return op;
        }
        Json body{
            {"op", std::move(opJson)},
            {"expectedRevision", request.expectedRevision},
            {"mutationId", request.mutationId},
            {"editingInstance", request.editingInstance.empty() ? m_instance : request.editingInstance},
        };
        if (!request.idSeed.empty()) body["idSeed"] = request.idSeed;
        if (!request.label.empty()) body["label"] = request.label;
        if (!request.groupId.empty()) body["groupId"] = request.groupId;
        if (request.allowIndependent) body["allowIndependent"] = true;
        if (!request.requiresMutationId.empty()) body["requiresMutationId"] = request.requiresMutationId;
        if (!contracts.is_null()) body["nodeTypeContracts"] = std::move(contracts);
        applyScopeBody(body, effectiveProjectId);
        postMutation(liveBasePath(m_state->baseUrl, request.kind, request.id, "op"), std::move(body),
                     std::move(completion));
        return op;
    }

    Op<LiveMutationOutcome> applyBatch(LiveApplyBatchRequest request) override {
        Completion<LiveMutationOutcome> completion;
        auto op = completion.operation();
        m_state->track(completion);
        std::string effectiveProjectId;
        if (auto error = deniedLive(*m_state, request.kind, true, request.projectId, effectiveProjectId)) {
            completion.complete(*error);
            return op;
        }
        if (!detail::mutationIdValid(request.mutationId)) {
            completion.complete(Error{Errc::Invalid, "applyBatch requires a 32-hex mutationId", "mutationId"});
            return op;
        }
        Result<void> ok;
        Json opsJson = parseOptionalArrayJson(request.opsJson, "ops", ok);
        if (!ok || opsJson.is_null() || opsJson.empty()) {
            completion.complete(ok ? Error{Errc::Invalid, "ops must be a non-empty array", "ops"} : ok.error());
            return op;
        }
        Json contracts = parseOptionalObjectJson(request.nodeTypeContractsJson, "nodeTypeContracts", ok);
        if (!ok) {
            completion.complete(ok.error());
            return op;
        }
        Json body{
            {"ops", std::move(opsJson)},
            {"expectedRevision", request.expectedRevision},
            {"mutationId", request.mutationId},
            {"editingInstance", request.editingInstance.empty() ? m_instance : request.editingInstance},
        };
        if (!request.idSeed.empty()) body["idSeed"] = request.idSeed;
        if (!request.label.empty()) body["label"] = request.label;
        if (!request.groupId.empty()) body["groupId"] = request.groupId;
        if (!contracts.is_null()) body["nodeTypeContracts"] = std::move(contracts);
        applyScopeBody(body, effectiveProjectId);
        postMutation(liveBasePath(m_state->baseUrl, request.kind, request.id, "batch"), std::move(body),
                     std::move(completion));
        return op;
    }

    Op<LiveMutationOutcome> commitPatch(LiveCommitPatchRequest request) override {
        Completion<LiveMutationOutcome> completion;
        auto op = completion.operation();
        m_state->track(completion);
        std::string effectiveProjectId;
        if (auto error = deniedLive(*m_state, request.kind, true, request.projectId, effectiveProjectId)) {
            completion.complete(*error);
            return op;
        }
        if (!detail::mutationIdValid(request.mutationId)) {
            completion.complete(Error{Errc::Invalid, "commitPatch requires a 32-hex mutationId", "mutationId"});
            return op;
        }
        Json body{
            {"expectedRevision", request.expectedRevision},
            {"mutationId", request.mutationId},
            {"payloadFormat", request.payloadFormat},
            {"forwardPayload", request.forwardPayload},
            {"inversePayload", request.inversePayload},
            {"editingInstance", request.editingInstance.empty() ? m_instance : request.editingInstance},
        };
        if (!request.nextDocumentJson.empty()) body["nextDocumentJson"] = request.nextDocumentJson;
        if (!request.fileBytes.empty()) body["fileBytesBase64"] = base64Encode(request.fileBytes.view());
        if (!request.deltaJson.empty()) {
            Json delta = Json::parse(request.deltaJson, nullptr, false);
            if (!delta.is_discarded()) body["delta"] = std::move(delta);
        }
        if (!request.label.empty()) body["label"] = request.label;
        if (!request.groupId.empty()) body["groupId"] = request.groupId;
        applyScopeBody(body, effectiveProjectId);
        postMutation(liveBasePath(m_state->baseUrl, request.kind, request.id, "patch"), std::move(body),
                     std::move(completion));
        return op;
    }

    Op<LiveMutationOutcome> undo(LiveUndoRequest request) override {
        return sendUndoRedo("undo", std::move(request));
    }

    Op<LiveMutationOutcome> redo(LiveUndoRequest request) override {
        return sendUndoRedo("redo", std::move(request));
    }

    Op<LiveCheckpointOutcome> checkpoint(LiveCheckpointRequest request) override {
        Completion<LiveCheckpointOutcome> completion;
        auto op = completion.operation();
        m_state->track(completion);
        std::string effectiveProjectId;
        if (auto error = deniedLive(*m_state, request.kind, true, request.projectId, effectiveProjectId)) {
            completion.complete(*error);
            return op;
        }
        Json body = Json::object();
        if (request.expectedRevision) body["expectedRevision"] = *request.expectedRevision;
        if (!request.name.empty()) body["name"] = request.name;
        if (!request.saveType.empty()) body["saveType"] = request.saveType;
        if (!request.materializedFileBytes.empty()) {
            body["materializedFileBytesBase64"] = base64Encode(request.materializedFileBytes.view());
        }
        if (!request.materializedFileHash.empty()) body["materializedFileHash"] = request.materializedFileHash;
        applyScopeBody(body, effectiveProjectId);
        Request post{liveBasePath(m_state->baseUrl, request.kind, request.id, "checkpoint"),
                     {{"content-type", "application/json"}},
                     Priority::Interactive,
                     false,
                     true,
                     savejson::stringifyExact(body),
                     {}};
        m_state->request(
            std::move(post),
            [completion](Result<Response> response) {
                auto data = liveRestReply(std::move(response));
                if (!data) {
                    completion.complete(data.error());
                    return;
                }
                const Json& obj = data.value();
                LiveCheckpointOutcome out;
                out.kind = jsonString(obj, "kind");
                out.id = jsonString(obj, "id");
                out.revision = jsonInt64(obj, "revision", 0);
                out.updatedAt = jsonString(obj, "updatedAt");
                out.fileHash = jsonString(obj, "fileHash");
                out.versionId = jsonString(obj, "versionId");
                completion.complete(std::move(out));
            },
            completion.stopToken(), !m_state->expectedInstance.empty());
        return op;
    }

    Op<void> emitUiHint(LiveUiHintRequest request) override {
        Completion<void> completion;
        auto op = completion.operation();
        m_state->track(completion);
        std::string effectiveProjectId;
        if (auto error = deniedLive(*m_state, request.kind, false, request.projectId, effectiveProjectId)) {
            completion.complete(*error);
            return op;
        }
        Result<void> ok;
        Json payload = parseOptionalObjectJson(request.payloadJson, "payload", ok);
        if (!ok || payload.is_null()) {
            completion.complete(ok ? Error{Errc::Invalid, "payload is required", "payload"} : ok.error());
            return op;
        }
        Json body{
            {"hintType", request.hintType},
            {"payload", std::move(payload)},
            {"editingInstance", request.editingInstance.empty() ? m_instance : request.editingInstance},
        };
        applyScopeBody(body, effectiveProjectId);
        Request post{liveBasePath(m_state->baseUrl, request.kind, request.id, "ui-hint"),
                     {{"content-type", "application/json"}},
                     Priority::Interactive,
                     false,
                     true,
                     savejson::stringifyExact(body),
                     {}};
        m_state->request(
            std::move(post),
            [completion](Result<Response> response) {
                auto data = liveRestReply(std::move(response));
                completion.complete(data ? Result<void>() : Result<void>(data.error()));
            },
            completion.stopToken(), !m_state->expectedInstance.empty());
        return op;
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
        Json input;
        std::string error;
        if (!savejson::parseStrict(inputJson, input, error) || !input.is_object()) {
            completion.complete(Error{Errc::Invalid, "tRPC input is not a JSON object", {}});
            return op;
        }
        auto deliver = [completion](Result<Json> data) {
            if (!data) {
                completion.complete(data.error());
                return;
            }
            completion.complete(savejson::stringifyExact(data.value()));
        };
        if (mutation) {
            m_state->mutate(procedure, input, completion.stopToken(), std::move(deliver));
        } else {
            const auto url = session::trpcQueryUrl(m_state->baseUrl, procedure, savejson::stringifyExact(input));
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
    void postMutation(std::string url, Json body, Completion<LiveMutationOutcome> completion) {
        const auto stopTok = completion.stopToken();
        Request post{std::move(url),
                     {{"content-type", "application/json"}},
                     Priority::Interactive,
                     false,
                     true,
                     savejson::stringifyExact(body),
                     {}};
        m_state->request(
            std::move(post),
            [completion = std::move(completion)](Result<Response> response) {
                auto data = liveRestReply(std::move(response));
                if (!data) {
                    completion.complete(data.error());
                    return;
                }
                completion.complete(parseMutationOutcome(data.value()));
            },
            stopTok, !m_state->expectedInstance.empty());
    }

    Op<LiveMutationOutcome> sendUndoRedo(const char* action, LiveUndoRequest request) {
        Completion<LiveMutationOutcome> completion;
        auto op = completion.operation();
        m_state->track(completion);
        std::string effectiveProjectId;
        if (auto error = deniedLive(*m_state, request.kind, true, request.projectId, effectiveProjectId)) {
            completion.complete(*error);
            return op;
        }
        if (!detail::mutationIdValid(request.mutationId)) {
            completion.complete(Error{Errc::Invalid, "undo/redo requires a 32-hex mutationId", "mutationId"});
            return op;
        }
        Json body{
            {"expectedRevision", request.expectedRevision},
            {"mutationId", request.mutationId},
            {"editingInstance", request.editingInstance.empty() ? m_instance : request.editingInstance},
        };
        if (request.targetSeq) body["targetSeq"] = *request.targetSeq;
        if (!request.targetMutationId.empty()) body["targetMutationId"] = request.targetMutationId;
        if (request.allowCrossUserUndo) body["allowCrossUserUndo"] = true;
        applyScopeBody(body, effectiveProjectId);
        postMutation(liveBasePath(m_state->baseUrl, request.kind, request.id, action), std::move(body),
                     std::move(completion));
        return op;
    }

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

    static bool containsLiveKindGrant(const std::vector<std::string>& grants, std::string_view normKind) {
        return std::any_of(grants.begin(), grants.end(), [normKind](const std::string& entry) {
            return normalizeLiveDocumentKind(entry) == normKind;
        });
    }

    static std::optional<Error> deniedLive(State& state, std::string_view rawKind, bool write,
                                           std::string_view requestedProjectId,
                                           std::string& effectiveProjectIdOut) {
        const std::string_view norm = normalizeLiveDocumentKind(rawKind);
        if (norm.empty()) {
            return Error{Errc::Invalid, "unknown live document kind", std::string(rawKind)};
        }
        std::lock_guard lock(state.mutex);
        bool ok = false;
        if (const auto docKind = documentKindFromName(norm)) {
            ok = write ? (std::find(state.grants.writeDocuments.begin(), state.grants.writeDocuments.end(), *docKind) !=
                          state.grants.writeDocuments.end())
                       : (std::find(state.grants.readDocuments.begin(), state.grants.readDocuments.end(), *docKind) !=
                              state.grants.readDocuments.end() ||
                          std::find(state.grants.writeDocuments.begin(), state.grants.writeDocuments.end(), *docKind) !=
                              state.grants.writeDocuments.end());
        } else {
            ok = write ? containsLiveKindGrant(state.grants.writeLiveDocuments, norm)
                       : (containsLiveKindGrant(state.grants.readLiveDocuments, norm) ||
                          containsLiveKindGrant(state.grants.writeLiveDocuments, norm));
        }
        if (!ok) {
            return Error{Errc::NotGranted, "document grant denied", write ? "writeDocuments" : "readDocuments"};
        }
        if (!state.grants.projectId.empty()) {
            if (!requestedProjectId.empty() && requestedProjectId != state.grants.projectId) {
                return Error{Errc::NotGranted, "project grant denied", "projectId"};
            }
            effectiveProjectIdOut = state.grants.projectId;
        } else {
            effectiveProjectIdOut = std::string(requestedProjectId);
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
                Json body;
                std::string error;
                if (!savejson::parseStrict(text, body, error) || !body.is_object()) {
                    completion.complete(Error{Errc::Invalid, "save input is not a JSON object", {}});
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
                Json input;
                if (versioned) {
                    for (const char* key : {"graph", "name", "access"}) {
                        if (body.contains(key)) input[key] = body[key];
                    }
                    input["save_type"] = options.saveType;
                    if (options.force) input["force"] = true;
                    if (!options.description.empty()) input["description"] = options.description;
                } else {
                    input = std::move(body);
                }
                input["id"] = request.id;
                input[workflow ? "expected_updated_at" : "baseUpdatedAt"] = request.base.updatedAt;
                input[workflow ? "mutation_id" : "mutationId"] = request.mutationId;
                input[workflow ? "editing_instance" : "editingInstance"] = request.editingInstance;
                state->mutate(routerOf(request.kind) + (versioned ? ".autosave" : ".update"), input, completion.stopToken(),
                              [completion](Result<Json> data) {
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
