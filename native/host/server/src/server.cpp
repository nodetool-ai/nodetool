#include <nodetool/host/server.h>
#include <nodetool/host/compat/ServerIdentity.h>
#include <QCryptographicHash>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QHostAddress>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMessageAuthenticationCode>
#include <QRandomGenerator>
#include <QUrl>
#include <QUrlQuery>
#include <QUuid>
#ifndef _WIN32
#include <unistd.h>
#endif
#include <algorithm>
#include <cmath>
#include <condition_variable>
#include <set>
#ifndef _WIN32
#include <sys/stat.h>
#endif

namespace nodetool::host::server {
namespace {
namespace fs = std::filesystem;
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
bool inside(const fs::path& path, const fs::path& root) {
    auto a = path.begin(), b = root.begin();
    while (a != path.end() && b != root.end() && *a == *b) { ++a; ++b; }
    return b == root.end();
}
std::optional<std::uint64_t> sizeOf(const QJsonValue& value) {
    const auto size = value.toDouble(-1);
    if (!std::isfinite(size) || size < 0 || size > 9007199254740991.0 || std::floor(size) != size) return {};
    return static_cast<std::uint64_t>(size);
}
Error statusError(int status) {
    return {status == 404 ? Errc::NotFound : status == 401 || status == 403 ? Errc::Unauthorized : Errc::Offline,
            "HTTP " + std::to_string(status), {}, status >= 500};
}
Result<QJsonValue> trpc(Result<Response> response) {
    if (!response) return response.error();
    const auto object = QJsonDocument::fromJson(QByteArray::fromStdString(response.value().body)).object();
    if (object.contains("error")) {
        const auto error = object.value("error").toObject();
        const auto code = error.value("data").toObject().value("code").toString();
        return Error{code == "NOT_FOUND" ? Errc::NotFound : code == "FORBIDDEN" ? Errc::NotGranted :
            code == "UNAUTHORIZED" ? Errc::Unauthorized : code == "WRONG_SERVER" ? Errc::WrongServer : Errc::Internal, error.value("message").toString().toStdString(), {}};
    }
    if (response.value().status != 200) return statusError(response.value().status);
    const auto result = object.value("result").toObject();
    if (!result.contains("data")) return Error{Errc::Corrupt, "missing tRPC result.data", {}};
    return result.value("data");
}
// A document procedure's error. Conflict names the current revision in subject.
// Cancelled, Timeout, Offline and a retryable Internal leave the outcome unknown.
Error documentError(const QJsonObject& error, int status) {
    const auto data = error.value("data").toObject();
    const auto code = data.value("code").toString();
    const auto apiCode = data.value("apiCode").toString();
    const auto http = data.value("httpStatus").toInt(status);
    auto message = error.value("message").toString().toStdString();
    if (code == "CONFLICT" || apiCode == "ALREADY_EXISTS")
        return {Errc::Conflict, std::move(message), data.value("currentUpdatedAt").toString().toStdString()};
    if (code == "NOT_FOUND") return {Errc::NotFound, std::move(message), {}};
    if (apiCode == "UNKNOWN_FIELDS") {
        // The paths the document has and the schema does not declare, comma-separated.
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
    if (http == 408 || http == 429 || http >= 500) return {Errc::Internal, std::move(message), code.toStdString(), true};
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
QString router(DocumentKind kind) {
    switch (kind) {
    case DocumentKind::Workflow: return "workflows";
    case DocumentKind::Script: return "scripts";
    case DocumentKind::Storyboard: return "storyboards";
    case DocumentKind::ImageDocument: return "sketch";
    case DocumentKind::Timeline: return "timeline";
    }
    return {};
}
QString field(const QJsonObject& object, const char* camel, const char* snake) {
    return object.contains(camel) ? object.value(camel).toString() : object.value(snake).toString();
}
Revision revisionOf(const QJsonObject& row) {
    const auto version = row.contains("schemaVersion") ? row.value("schemaVersion") : row.value("schema_version");
    return {field(row, "updatedAt", "updated_at").toStdString(), version.toInt(0)};
}
Bytes jsonBytes(const QJsonValue& value) {
    auto json = std::make_shared<const QByteArray>(value.isObject() ? QJsonDocument(value.toObject()).toJson(QJsonDocument::Compact)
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
    std::stop_callback<std::function<void()>> first, second;
};
std::string queryUrl(const QUrl& base, const QString& procedure, const QJsonObject& input) {
    auto url = base.resolved(QUrl("/trpc/" + procedure));
    url.setQuery("input=" + QString::fromLatin1(QUrl::toPercentEncoding(QString::fromUtf8(QJsonDocument(input).toJson(QJsonDocument::Compact)))), QUrl::StrictMode);
    return url.toEncoded().toStdString();
}
bool loopback(const QUrl& url) {
    QHostAddress address;
    return (address.setAddress(url.host()) && address.isLoopback()) || url.host() == "localhost";
}
std::string serverKey(const QUrl& base) {
    const auto port = base.port(base.scheme() == "https" ? 443 : 80);
    const auto origin = base.scheme() + "://" + base.host().toLower() + ":" + QString::number(port);
    auto host = base.host(); host.replace(':', '_');
    auto prefix = (base.scheme() + "_" + host + "_" + QString::number(port)).left(46);
    return (prefix + "-" + QString::fromStdString(cache::digest(origin.toStdString()).substr(0, 16))).toStdString();
}
bool sameOrigin(const QUrl& a, const QUrl& b) {
    return a.scheme() == b.scheme() && a.host().toLower() == b.host().toLower() &&
        a.port(a.scheme() == "https" ? 443 : 80) == b.port(b.scheme() == "https" ? 443 : 80);
}
// Part-file writes and bitmap sync of ranged entries run on Work. A job that Work refuses
// (Busy or stopped) runs on the calling thread, so an entry never stalls.
std::function<void(Priority, std::function<void()>)> filePost(const std::shared_ptr<Lane>& lane) {
    return [weak = std::weak_ptr<Lane>(lane)](Priority priority, std::function<void()> job) {
        auto shared = std::make_shared<std::function<void()>>(std::move(job));
        auto work = weak.lock();
        if (!work || !work->post(priority, [shared](std::stop_token) { (*shared)(); })) (*shared)();
    };
}
std::string originOf(const std::string& url) {
    const QUrl parsed(QString::fromStdString(url));
    return (parsed.scheme() + "://" + parsed.host().toLower() + ":" + QString::number(parsed.port(parsed.scheme() == "https" ? 443 : 80))).toStdString();
}
// Immutable after resolution. localPath is exclusively from storage.localPaths.
struct Representation {
    cache::Key key;
    std::string url;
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
struct PendingRequest { Request request; Sink sink; Reply reply; std::stop_token opStop = {}; bool identity = false; };
// Thread-safe. mutex guards grants, resolution, proof, authorizer queue and admission.
struct State : std::enable_shared_from_this<State> {
    State(ServerOptions options, Grants initial)
        : base(QString::fromStdString(options.baseUrl)), grants(std::move(initial)),
          authorizer(std::move(options.authorizer)), token(std::move(options.token)), folders(std::move(options.sharedFolders)),
          work(std::make_shared<Lane>(options.workThreads ? options.workThreads : Lane::workThreads())),
          cache(cache::Options{std::move(options.cacheRoot), serverKey(base),
              !options.accountKey.empty() ? "account-" + cache::digest(options.accountKey).substr(0, 24) :
              !token.empty() ? "token-" + cache::digest(token).substr(0, 12) : "1", options.cacheBudget, {}, filePost(work)}),
          net(options.transport ? std::move(options.transport) : makeTransport(options.connections)),
          expectedInstance(std::move(options.expectedInstance)) {}
    const QUrl base;
    std::mutex mutex;
    Grants grants;
    const Authorizer authorizer;
    const std::string token;
    const std::vector<fs::path> folders;
    // Admitted continuations and Host have independent lifetimes. Declared before the cache that posts to it.
    std::shared_ptr<Lane> work;
    cache::Cache cache;
    std::unique_ptr<Transport> net;
    const std::string expectedInstance;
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
        auto queued = work->post(priority, [function = std::move(function), handler](std::stop_token) { // NOLINT(clang-analyzer-cplusplus.NewDeleteLeaks): libc++ function capture owns and destroys its allocation.
            try { function(); }
            catch (const std::exception& exception) { fire(handler, Error{Errc::Internal, exception.what(), {}}); }
        });
        if (!queued) fire(handler, queued.error());
        return bool(queued);
    }
    // Resolutions with local paths came from the old proof, so they go too.
    void reprove() {
        std::lock_guard lock(mutex);
        ++proofEpoch;
        proofDone = false; proofStarted = false;
        provedFolder.clear();
        resolved.clear();
    }
    std::optional<Error> denied(const MediaRef& ref) {
        Grants snapshot;
        { std::lock_guard lock(mutex); snapshot = grants; }
        if ((ref.kind == MediaRef::Kind::Asset && !snapshot.readAssetMedia) ||
            (ref.kind == MediaRef::Kind::Package && !snapshot.readPackageMedia))
            return Error{Errc::NotGranted, "media grant denied", ref.kind == MediaRef::Kind::Asset ? "readAssetMedia" : "readPackageMedia"};
        if (ref.kind == MediaRef::Kind::File) {
            // Empty grants never consult the filesystem.
            if (snapshot.mediaRoots.empty()) return Error{Errc::NotGranted, "media root denied", "mediaRoots"};
            // A missing file under a granted root resolves through its existing parents,
            // so the lookup reports NotFound instead of a denial.
            std::error_code error;
            const auto path = fs::weakly_canonical(ref.id, error);
            if (!error) for (const auto& root : snapshot.mediaRoots) {
                const auto canonical = fs::canonical(root, error);
                if (!error && inside(path, canonical)) return {};
            }
            return Error{Errc::NotGranted, "media root denied", "mediaRoots"};
        }
        return {};
    }
    bool expired() {
        std::function<bool()> check;
        { std::lock_guard lock(mutex); check = signedOut; }
        if (!check || !check()) return false;
        cache.signOut();
        return true;
    }
    void request(Request request, Sink sink, Reply reply, std::stop_token opStop = {}, bool identity = false) {
        if (stop.stop_requested()) { reply(detail::cancelled()); return; }
        if (expired()) { reply(Error{Errc::SignedOut, "account signed out", {}}); return; }
        const auto url = base.resolved(QUrl(QString::fromStdString(request.url)));
        if ((url.scheme() != "http" && url.scheme() != "https") || !url.userInfo().isEmpty()) {
            reply(Error{Errc::Invalid, "unusable media URL", {}}); return;
        }
        request.url = url.toEncoded().toStdString();
        request.headers["accept-encoding"] = "identity";
        if (!sameOrigin(url, base)) { dispatch({std::move(request), std::move(sink), std::move(reply), opStop, identity}, {}); return; }
        request.headers["x-nodetool-client"] = "native-host/0.1.0";
        if (!authorizer) { dispatch({std::move(request), std::move(sink), std::move(reply), opStop, identity}, Authorization{token, {}}); return; }
        bool start;
        {
            std::lock_guard lock(mutex);
            authorizing.push_back({std::move(request), std::move(sink), std::move(reply), opStop, identity});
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
            cache.signOut(); pending.reply(Error{Errc::SignedOut, "account signed out", {}}); return;
        }
        if (!auth.token.empty()) pending.request.headers["authorization"] = "Bearer " + auth.token;
        auto self = shared_from_this();
        if (auth.signedOut) net->watchSession(auth.signedOut, [weak = weak_from_this()] {
            if (auto state = weak.lock()) (void)state->post(Priority::Interactive, [state] { state->cache.signOut(); });
        });
        if (pending.identity) { identityWrite(std::move(pending)); return; }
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
    // The instance proof and the write share one connection, so this blocks one
    // Work thread for the write. A stop ends it within T10.
    void identityWrite(PendingRequest pending) {
        auto self = shared_from_this();
        auto deliver = std::make_shared<Reply>(std::move(pending.reply));
        (void)post(Priority::Interactive, [self, pending = std::move(pending), deliver]() mutable {
            QNetworkRequest request(QUrl(QString::fromStdString(pending.request.url)));
            for (const auto& [key, value] : pending.request.headers)
                request.setRawHeader(QByteArray::fromStdString(key), QByteArray::fromStdString(value));
            request.setRawHeader("Content-Type", "application/json");
            StopLink link(self->stop.get_token(), pending.opStop);
            const auto written = nt::server::identity::write(request, QByteArray::fromStdString(self->expectedInstance),
                QByteArray::fromStdString(pending.request.body), nullptr, {}, 30000, 0, link.source.get_token());
            if (self->expired()) { fire(deliver, Result<Response>(Error{Errc::SignedOut, "account signed out", {}})); return; }
            if (!written.code.isEmpty()) {
                const auto message = written.error.toStdString();
                fire(deliver, Result<Response>(written.code == "WRONG_SERVER" ? Error{Errc::WrongServer, message, {}} :
                    written.code == "CANCELLED" ? detail::cancelled() :
                    written.code == "TIMEOUT" ? Error{Errc::Timeout, message, {}, true} : Error{Errc::Offline, message, {}, true}));
                return;
            }
            Response response{written.response.status, {}, written.response.body.toStdString()};
            for (auto it = written.response.headers.begin(); it != written.response.headers.end(); ++it)
                response.headers[it.key().toStdString()] = it.value().toStdString();
            fire(deliver, Result<Response>(std::move(response)));
        }, [deliver](Error error) { fire(deliver, Result<Response>(std::move(error))); });
    }
    void mutate(const QString& procedure, const QJsonObject& input, std::stop_token opStop, std::function<void(Result<QJsonValue>)> done) {
        Request post{base.resolved(QUrl("/trpc/" + procedure)).toEncoded().toStdString(), {}, Priority::Interactive};
        post.post = true;
        post.body = QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString();
        request(std::move(post), {}, [done = std::move(done)](Result<Response> response) { done(documentReply(std::move(response))); }, // NOLINT(clang-analyzer-cplusplus.NewDeleteLeaks): libc++ function capture owns and destroys its allocation.
                std::move(opStop), !expectedInstance.empty());
    }
    void query(const QString& procedure, QJsonObject input, Priority priority, std::function<void(Result<QJsonValue>)> done) {
        request(Request{queryUrl(base, procedure, input), {}, priority}, {}, [weak = weak_from_this(), done = std::move(done)](Result<Response> response) { // NOLINT(clang-analyzer-cplusplus.NewDeleteLeaks): libc++ function capture owns and destroys its allocation.
            auto value = trpc(std::move(response));
            if (!value && value.error().code == Errc::WrongServer) if (auto self = weak.lock()) self->reprove();
            done(std::move(value));
        });
    }
    void prove(std::function<void()> continuation) {
        bool start = false;
        bool ready;
        std::uint64_t epoch;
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
        if (!loopback(base) || folders.empty()) { finishProof(epoch, {}); return; }
        // Fresh nonce for every proof, including a new Host for the same folder.
        QByteArray nonce;
        for (int i = 0; i != 4; ++i) nonce += QByteArray::number(QRandomGenerator::system()->generate64(), 16).rightJustified(16, '0');
        struct Candidate { fs::path folder; QByteArray secret; };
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
            QFile input(QString::fromStdString(file.string()));
            if (!input.open(QIODevice::ReadOnly) || input.size() > 4096) continue;
            const auto object = QJsonDocument::fromJson(input.readAll()).object();
            const auto secret = object.value("secret").toString().toLatin1();
            if (secret.size() != 64 || !std::ranges::all_of(secret, [](char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); }) ||
                !object.value("schema_version").isString()) continue;
            candidates.push_back({canonical, secret});
        }
        if (candidates.empty()) { finishProof(epoch, {}); return; }
        request(Request{base.resolved(QUrl("/ready")).toEncoded().toStdString(), {{"x-nodetool-folder-nonce", nonce.toStdString()}}, Priority::Interactive}, {},
            [self, epoch, nonce, candidates = std::move(candidates)](Result<Response> response) {
                fs::path proved;
                if (response && response.value().status == 200) {
                    const auto path = QUrl::fromPercentEncoding(QByteArray::fromStdString(header(response.value(), "x-nodetool-folder-path")));
                    for (const auto& candidate : candidates) {
                        if (path.toStdString() != candidate.folder.string()) continue;
                        const auto folderKey = QMessageAuthenticationCode::hash("folder-v1", candidate.secret, QCryptographicHash::Sha256);
                        const auto proof = "v1 " + QMessageAuthenticationCode::hash(nonce + "\n" + path.toUtf8(), folderKey, QCryptographicHash::Sha256).toHex();
                        const auto actual = QByteArray::fromStdString(header(response.value(), "x-nodetool-folder-proof"));
                        unsigned difference = static_cast<unsigned>(static_cast<unsigned>(proof.size()) ^ static_cast<unsigned>(actual.size()));
                        for (qsizetype i = 0; i < proof.size() && i < actual.size(); ++i) difference |= static_cast<unsigned>(static_cast<unsigned char>(proof[i])) ^ static_cast<unsigned>(static_cast<unsigned char>(actual[i]));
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
                auto& waiting = resolving[key]; start = waiting.empty(); waiting.push_back(done);
            }
        }
        if (hit) { done(std::move(*hit)); return; }
        if (!start) return;
        if (ref.kind == MediaRef::Kind::File) { lookup(ref, priority); return; }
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
            waiting = std::move(resolving[refKey(ref)]); resolving.erase(refKey(ref));
        }
        for (auto& done : waiting) done(value);
    }
    void lookup(MediaRef ref, Priority priority) {
        auto self = shared_from_this();
        if (ref.kind == MediaRef::Kind::File) {
            std::error_code error;
            const auto canonical = fs::canonical(ref.id, error);
            if (error) { save(ref, Error{Errc::NotFound, "file not found", ref.id}); return; }
            Resolved value;
            value.original.key = {canonical.string(), MediaVariant::Original, "local", {}, {}};
            value.original.localPath = canonical;
            save(ref, value); return;
        }
        if (ref.kind == MediaRef::Kind::Package) {
            auto key = QString::fromStdString(ref.id);
            if (key.startsWith("package://")) key = key.mid(10);
            if (key.isEmpty() || key.startsWith('/') || key.split('/').contains("..")) {
                save(ref, Error{Errc::Invalid, "invalid package key", ref.id}); return;
            }
            const auto url = base.resolved(QUrl("/api/assets/packages/" + QString::fromLatin1(QUrl::toPercentEncoding(key, "/"))));
            request(Request{url.toEncoded().toStdString(), {}, priority, true}, {}, [self, ref, priority, url](Result<Response> response) {
                if (!response) { self->save(ref, response.error()); return; }
                if (response.value().status != 200) { self->save(ref, statusError(response.value().status)); return; }
                auto revision = header(response.value(), "etag");
                if (revision.empty()) revision = header(response.value(), "last-modified") + ":" + header(response.value(), "content-length");
                if (revision == ":") { self->save(ref, Error{Errc::Corrupt, "package has no revision", ref.id}); return; }
                Resolved resolved;
                bool valid = false;
                const auto size = QByteArray::fromStdString(header(response.value(), "content-length")).toULongLong(&valid);
                resolved.original = {{ref.id, MediaVariant::Package, cache::digest(revision), header(response.value(), "content-type"), valid ? std::optional<std::uint64_t>(size) : std::nullopt}, url.toEncoded().toStdString(), {}, {}};
                self->localPaths(ref, std::move(resolved), priority);
            });
            return;
        }
        query("assets.get", {{"id", QString::fromStdString(ref.id)}}, priority, [self, ref, priority](Result<QJsonValue> response) {
            if (!response) { auto error = response.error(); error.subject = ref.id; self->save(ref, error); return; }
            const auto asset = response.value().toObject();
            if (asset.value("content_type").toString() == "folder") { self->save(ref, Error{Errc::NotFound, "asset is a folder", ref.id}); return; }
            if (asset.value("offline").toBool()) { self->save(ref, Error{Errc::Offline, "asset file is offline", ref.id}); return; }
            const auto url = asset.value("get_url").toString();
            if (url.isEmpty()) { self->save(ref, Error{Errc::NotFound, "asset has no URL", ref.id}); return; }
            const auto contentType = asset.value("content_type").toString().toStdString();
            // assets.get gives the type and size of the original only.
            auto make = [&](QString url, MediaVariant variant, std::string revision, std::optional<std::uint64_t> size) {
                return Representation{{ref.id, variant, cache::digest(revision),
                    variant == MediaVariant::Original ? contentType : std::string{}, size},
                    self->base.resolved(QUrl(url)).toEncoded().toStdString(), {}, {}};
            };
            const auto revision = asset.value("updated_at").toString().toStdString() + ":" +
                std::to_string(asset.value("size").toDouble(-1)) + ":" + contentType;
            Resolved resolved;
            resolved.original = make(url, MediaVariant::Original, revision, sizeOf(asset.value("size")));
            const auto proxy = asset.value("proxy_url").toString();
            const auto version = QUrlQuery(QUrl(proxy)).queryItemValue("v");
            if (asset.value("proxy_status").toString() == "ready" && !proxy.isEmpty() && !version.isEmpty())
                resolved.proxy = make(proxy, MediaVariant::Proxy, version.toStdString(), std::nullopt);
            const auto thumbnail = asset.value("thumb_url").toString();
            if (!thumbnail.isEmpty()) resolved.thumbnail = make(thumbnail, MediaVariant::Thumbnail, revision, std::nullopt);
            self->localPaths(ref, std::move(resolved), priority);
        });
    }
    void localPaths(MediaRef ref, Resolved value, Priority priority) {
        bool proven;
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
            QJsonArray uris;
            std::vector<std::shared_ptr<BatchPaths>> batch;
            while (offset < records.size()) {
                const auto& record = records[offset];
                const auto count = 1 + unsigned(bool(record->value.proxy)) + unsigned(bool(record->value.thumbnail));
                if (uris.size() + count > 200) break;
                uris.push_back(QString::fromStdString(record->value.original.url));
                if (record->value.proxy) uris.push_back(QString::fromStdString(record->value.proxy->url));
                if (record->value.thumbnail) uris.push_back(QString::fromStdString(record->value.thumbnail->url));
                batch.push_back(record);
                ++offset;
            }
            query("storage.localPaths", {{"uris", uris}, {"asset_ids", QJsonArray{}}}, Priority::Default,
                [self, batch = std::move(batch)](Result<QJsonValue> response) mutable {
                    const auto paths = response ? response.value().toObject().value("uris").toArray() : QJsonArray{};
                    for (auto& record : batch) {
                        auto apply = [&](Representation& representation) {
                            for (const auto& row : paths) {
                                const auto object = row.toObject();
                                if (object.value("uri").toString().toStdString() != representation.url) continue;
                                const auto path = object.value("path").toString();
                                const auto size = sizeOf(object.value("size"));
                                const auto modified = object.value("modified_at");
                                if (path.isEmpty() || !size || !modified.isDouble()) continue;
                                std::error_code error;
                                const auto canonical = fs::canonical(path.toStdString(), error);
                                const auto named = fs::path(path.toStdString()).lexically_normal();
                                if (error || !named.is_absolute() || fs::is_symlink(fs::symlink_status(named, error)) || error) continue;
                                fs::path proved;
                                { std::lock_guard lock(self->mutex); proved = self->provedFolder; }
                                if (proved.empty() || (inside(named, proved) && !inside(canonical, proved))) continue;
                                if (representation.key.size && *representation.key.size != *size) continue;
                                representation.key.size = size;
                                representation.localPath = canonical;
                                representation.modifiedAt = modified.toDouble();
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
        for (auto weak : listeners) if (auto watch = weak.lock()) if (auto receiver = watch->receiver.lock()) {
            receiver->post([weak, progress = MediaProgress{key, present, size}, stop = stop.get_token()] {
                if (auto live = weak.lock(); live && !live->receiver.expired() && !stop.stop_requested()) live->callback(progress);
            });
        }
    }
    void download(Representation representation, std::shared_ptr<cache::Writer> writer, Priority priority, unsigned attempt = 0, unsigned redirects = 0) {
        auto self = shared_from_this();
        // Acknowledgements and response completion independently retain transfer progress.
        // Work lane only, serialized by Net acknowledgements between continuations.
        struct TransferProgress { std::uint64_t received = 0; std::string key; std::optional<std::uint64_t> size; };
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
                    progress->received += bytes.size();
                    self->progress(progress->key, progress->received, progress->size.value_or(progress->received));
                }
                fire(acknowledge, std::move(result));
            }, [acknowledge](Error error) { fire(acknowledge, Result<void>(std::move(error))); });
        };
        auto url = representation.url;
        request(Request{std::move(url), {}, priority}, std::move(sink),
            [self, representation = std::move(representation), writer, priority, attempt, redirects, progress](Result<Response> response) mutable {
                if (!response) {
                    if (response.error().retryable && attempt < 3 && progress->received == 0) {
                        self->download(std::move(representation), writer, priority, attempt + 1, redirects); return;
                    }
                    writer->fail(response.error()); return;
                }
                const auto status = response.value().status;
                if (status >= 300 && status < 400 && redirects < 5 && progress->received == 0) {
                    const auto location = header(response.value(), "location");
                    if (!location.empty()) {
                        representation.url = QUrl(QString::fromStdString(representation.url)).resolved(QUrl(QString::fromStdString(location))).toEncoded().toStdString();
                        self->download(std::move(representation), writer, priority, attempt, redirects + 1); return;
                    }
                }
                if ((status >= 500 || status == 429) && attempt < 3 && progress->received == 0) {
                    self->download(std::move(representation), writer, priority, attempt + 1, redirects); return;
                }
                if (status != 200) { writer->fail(statusError(status)); return; }
                const auto encoding = header(response.value(), "content-encoding");
                if (!encoding.empty() && encoding != "identity") { writer->fail(Error{Errc::Corrupt, "encoded storage response", representation.key.asset}); return; }
                bool valid = false;
                const auto lengthText = header(response.value(), "content-length");
                const auto length = QByteArray::fromStdString(lengthText).toULongLong(&valid);
                if ((!lengthText.empty() && (!valid || length != progress->received)) ||
                    (representation.key.size && *representation.key.size != progress->received)) {
                    writer->fail(Error{Errc::Corrupt, "download byte count mismatch", representation.key.asset}); return;
                }
                // A close-delimited body looks complete even when the connection was cut.
                if (lengthText.empty() && !representation.key.size && !response.value().framed) {
                    writer->fail(Error{Errc::Corrupt, "download length unknown", representation.key.asset}); return;
                }
                if (auto result = writer->publish(); !result) { writer->fail(result.error()); return; }

            });
    }
    // Requests go through request(), so the authorizer and URL checks apply to every range.
    cache::RangeSource rangeSource(const MediaRef& ref, const Representation& representation) {
        const std::weak_ptr<State> weak = weak_from_this();
        const auto variant = representation.key.variant;
        const auto origin = originOf(representation.url);
        auto send = [weak](Request request, Sink sink, Reply reply, std::stop_token stop) {
            auto self = weak.lock();
            if (!self) { reply(detail::cancelled()); return; }
            self->request(std::move(request), std::move(sink), std::move(reply), stop);
        };
        // Blocks a Work thread until the asset resolves again, or until stop.
        auto refresh = [weak, ref, variant](std::stop_token stop) -> Result<std::string> {
            auto self = weak.lock();
            if (!self) return detail::cancelled();
            { std::lock_guard lock(self->mutex); self->resolved.erase(refKey(ref)); }
            // Shared by the waiting thread and the resolution callback. mutex guards value.
            struct Box { std::mutex mutex; std::condition_variable_any changed; std::optional<Result<Resolved>> value; };
            auto box = std::make_shared<Box>();
            self->ensure(ref, Priority::Interactive, [box](Result<Resolved> value) {
                { std::lock_guard lock(box->mutex); box->value = std::move(value); }
                box->changed.notify_all();
            });
            std::unique_lock lock(box->mutex);
            if (!box->changed.wait(lock, stop, [&] { return box->value.has_value(); })) return detail::cancelled();
            const auto& value = *box->value;
            if (!value) return value.error();
            const auto& resolved = value.value();
            const auto* chosen = variant == MediaVariant::Proxy ? (resolved.proxy ? &*resolved.proxy : nullptr) :
                variant == MediaVariant::Thumbnail ? (resolved.thumbnail ? &*resolved.thumbnail : nullptr) : &resolved.original;
            if (!chosen) return Error{Errc::NotFound, "media variant is gone", ref.id};
            return chosen->url;
        };
        return {makeRangeFetcher(std::move(send), representation.url, {}, std::move(refresh)), false, [weak, origin] {
            if (auto self = weak.lock()) { std::lock_guard lock(self->mutex); self->sequentialOrigins.insert(origin); }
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
                    done.complete(std::move(lease)); return;
                }
                if (ref.kind == MediaRef::Kind::File) { done.complete(opened ? Error{Errc::Conflict, "file changed at open", ref.id} : opened.error()); return; }
            }
            // Playback reads ranges as it needs them. Export and thumbnails read whole files.
            bool ranged = request.use == MediaUse::Picture || request.use == MediaUse::Audio;
            if (ranged) { std::lock_guard lock(self->mutex); ranged = !self->sequentialOrigins.contains(originOf(representation.url)); }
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
// Thread-safe. Every callback captures retained State, never the facade.
class Store final : public MediaStore {
public:
    explicit Store(std::shared_ptr<State> state) : m_state(std::move(state)) {}
    Op<void> resolve(std::span<const MediaRef> refs, Priority priority) override {
        Completion<void> completion; auto op = completion.operation(); m_state->track(completion);
        std::vector<MediaRef> copied(refs.begin(), refs.end());
        auto state = m_state;
        (void)state->post(priority, [state, copied = std::move(copied), priority, completion] {
            // A denied reference fails only its own acquire, never the batch.
            std::vector<MediaRef> refs;
            for (const auto& ref : copied) if (!state->denied(ref)) refs.push_back(ref);
            if (refs.empty()) { completion.complete({}); return; }
            { std::lock_guard lock(state->mutex); for (const auto& ref : refs) state->resolved.erase(refKey(ref)); }
            // Thread-safe batch count, guarded by its mutex across Work callbacks.
            struct Batch { std::mutex mutex; std::size_t remaining = 0; };
            auto batch = std::make_shared<Batch>(); batch->remaining = refs.size();
            for (const auto& ref : refs) state->ensure(ref, priority, [batch, completion](Result<Resolved>) {
                std::lock_guard lock(batch->mutex);
                if (--batch->remaining == 0) completion.complete({});
            });
        }, [completion](Error error) { completion.complete(std::move(error)); });
        return op;
    }
    Op<MediaLease> acquire(MediaRef ref, MediaRequest request) override {
        Completion<MediaLease> completion; auto op = completion.operation(); m_state->track(completion);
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
        auto watch = std::make_shared<Watch>(Watch{receiver, std::move(fn)});
        std::lock_guard lock(m_state->mutex); m_state->watches.push_back(watch);
        return Subscription(std::move(watch));
    }
private:
    // Facade, admitted operations and Net retain independent state ownership.
    std::shared_ptr<State> m_state;
};

// Thread-safe. Every job retains State and copies of its inputs, never this facade.
// watch delivers nothing until the /ws change stream lands (M4).
class ServerDocuments final : public Documents {
public:
    ServerDocuments(std::shared_ptr<State> state, std::string instance) : m_state(std::move(state)), m_instance(std::move(instance)) {}
    Op<DocumentEnvelope> load(DocumentKind kind, std::string id, Priority p) override {
        Completion<DocumentEnvelope> completion; auto op = completion.operation(); m_state->track(completion);
        if (auto error = denied(*m_state, kind, false)) { completion.complete(*error); return op; }
        const auto url = queryUrl(m_state->base, router(kind) + ".get", {{"id", QString::fromStdString(id)}});
        m_state->request(Request{url, {}, p}, {}, [completion, kind, id](Result<Response> response) {
            auto data = documentReply(std::move(response));
            if (!data) { completion.complete(data.error()); return; }
            const auto row = data.value().toObject();
            completion.complete(DocumentEnvelope{kind, id, revisionOf(row), jsonBytes(row)});
        }, completion.stopToken());
        return op;
    }
    Op<DocumentEnvelope> create(DocumentKind kind, Bytes input) override {
        Completion<DocumentEnvelope> completion; auto op = completion.operation(); m_state->track(completion);
        if (auto error = denied(*m_state, kind, true)) { completion.complete(*error); return op; }
        auto state = m_state;
        (void)state->post(Priority::Interactive, [state, completion, kind, input = std::move(input)] {
            const auto view = input.view();
            const auto body = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char*>(view.data()), static_cast<qsizetype>(view.size()))); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): byte view of UTF-8 JSON
            if (!body.isObject()) { completion.complete(Error{Errc::Invalid, "document input is not a JSON object", {}}); return; }
            state->mutate(router(kind) + ".create", body.object(), completion.stopToken(), [completion, kind](Result<QJsonValue> data) {
                if (!data) { completion.complete(data.error()); return; }
                const auto row = data.value().toObject();
                completion.complete(DocumentEnvelope{kind, row.value("id").toString().toStdString(), revisionOf(row), jsonBytes(row)});
            });
        }, [completion](Error error) { completion.complete(std::move(error)); });
        return op;
    }
    Op<SaveResult> save(SaveRequest request) override { return send(m_state, m_instance, std::move(request)); }
    Op<void> remove(DocumentKind kind, std::string id) override {
        Completion<void> completion; auto op = completion.operation(); m_state->track(completion);
        if (auto error = denied(*m_state, kind, true)) { completion.complete(*error); return op; }
        m_state->mutate(router(kind) + ".delete", {{"id", QString::fromStdString(id)}}, completion.stopToken(),
            [completion](Result<QJsonValue> data) { completion.complete(data ? Result<void>() : Result<void>(data.error())); });
        return op;
    }
    Subscription watch(DocumentKind, std::string, std::shared_ptr<Receiver>, std::function<void(const Change&)>) override { return {}; }
protected:
    std::shared_ptr<Lane> codecLane() const override { return m_state->work; }
    std::function<Op<SaveResult>(SaveRequest)> saver() const override {
        return [state = m_state, instance = m_instance](SaveRequest request) { return send(state, instance, std::move(request)); };
    }
private:
    static std::optional<Error> denied(State& state, DocumentKind kind, bool write) {
        std::lock_guard lock(state.mutex);
        const auto& kinds = write ? state.grants.writeDocuments : state.grants.readDocuments;
        if (std::find(kinds.begin(), kinds.end(), kind) == kinds.end())
            return Error{Errc::NotGranted, "document grant denied", write ? "writeDocuments" : "readDocuments"};
        return {};
    }
    static Op<SaveResult> send(const std::shared_ptr<State>& state, const std::string& instance, SaveRequest request) {
        Completion<SaveResult> completion; auto op = completion.operation(); state->track(completion);
        if (!detail::mutationIdValid(request.mutationId) || request.base.updatedAt.empty()) {
            completion.complete(Error{Errc::Invalid, "a save needs a 32-hex mutationId and a base revision", {}});
            return op;
        }
        if (auto error = denied(*state, request.kind, true)) { completion.complete(*error); return op; }
        if (request.editingInstance.empty()) request.editingInstance = instance;
        // The body parse and merge run on Work, off the caller's thread.
        (void)state->post(Priority::Interactive, [state, completion, request = std::move(request)] {
            const auto view = request.body.view();
            const auto body = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char*>(view.data()), static_cast<qsizetype>(view.size()))); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): byte view of UTF-8 JSON
            if (!body.isObject()) { completion.complete(Error{Errc::Invalid, "save input is not a JSON object", {}}); return; }
            auto input = body.object();
            const bool workflow = request.kind == DocumentKind::Workflow;
            input.insert("id", QString::fromStdString(request.id));
            input.insert(workflow ? "expected_updated_at" : "baseUpdatedAt", QString::fromStdString(request.base.updatedAt));
            input.insert(workflow ? "mutation_id" : "mutationId", QString::fromStdString(request.mutationId));
            input.insert(workflow ? "editing_instance" : "editingInstance", QString::fromStdString(request.editingInstance));
            state->mutate(router(request.kind) + ".update", input, completion.stopToken(), [completion](Result<QJsonValue> data) {
                if (!data) { completion.complete(data.error()); return; }
                const auto row = data.value().toObject();
                SaveResult result{revisionOf(row), field(row, "projectId", "project_id").toStdString(), row.value("replayed").toBool()};
                if (result.revision.updatedAt.empty()) { completion.complete(Error{Errc::Corrupt, "save reply has no updatedAt", {}}); return; }
                completion.complete(std::move(result));
            });
        }, [completion](Error error) { completion.complete(std::move(error)); });
        return op;
    }
    // Facade and admitted operations retain State independently.
    std::shared_ptr<State> m_state;
    const std::string m_instance;
};
// Thread-safe. Session mutex protects scope. The facade owns shutdown and its store.
class ServerHost final : public Host {
public:
    explicit ServerHost(std::shared_ptr<State> state) : m_state(std::move(state)), m_store(m_state), m_documents(m_state, m_instance) {}
    ServerHost(const ServerHost&) = delete;
    ServerHost& operator=(const ServerHost&) = delete;
    ~ServerHost() override { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::milliseconds(20)); }
    MediaStore& media() override { return m_store; }
    Documents& documents() override { return m_documents; }
    Grants grants() const override { std::lock_guard lock(m_state->mutex); return m_state->grants; }
    void setProject(std::string id) override { std::lock_guard lock(m_state->mutex); m_state->grants.projectId = std::move(id); m_state->resolved.clear(); }
    void grantMediaRoot(fs::path root) override { std::lock_guard lock(m_state->mutex); m_state->grants.mediaRoots.push_back(std::move(root)); }
    std::string_view backend() const noexcept override { return "server"; }
    std::string_view instanceId() const noexcept override { return m_instance; }
    fs::path compatibilityPath(const MediaLease& lease) {
        const std::lock_guard lock(m_state->mutex);
        if (m_state->stop.stop_requested()) { return {}; }
        const auto found = m_state->compatibilityPaths.find(std::string(lease.cacheKey()));
        return found == m_state->compatibilityPaths.end() ? fs::path{} : found->second;
    }
    void requestStop() {
        m_state->stop.request_stop();
        std::vector<std::weak_ptr<detail::TaskState>> cancel;
        {
            std::lock_guard lock(m_state->mutex);
            cancel.swap(m_state->cancellations);
            m_state->compatibilityPaths.clear();
            m_state->resolving.clear(); m_state->proofWaiters.clear(); m_state->authorizing.clear();
        }
        for (auto& weak : cancel) if (auto completion = weak.lock()) completion->cancel(false);
        m_state->cache.stop();
    }
    void signOut() {
        // The cache removes files, so the caller's thread never does.
        (void)m_state->post(Priority::Interactive, [state = m_state] { state->cache.signOut(); });
    }
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override {
        requestStop();
        const auto net = m_state->net->shutdown(deadline);
        const auto work = m_state->work->shutdown(deadline);
        return net == ShutdownStatus::Complete && work == ShutdownStatus::Complete ? ShutdownStatus::Complete : ShutdownStatus::TimedOut;
    }
private:
    // Timed-out work retains State independently of the Host facade.
    std::shared_ptr<State> m_state;
    const std::string m_instance = cache::digest(QUuid::createUuid().toString().toStdString()).substr(0, 32);
    Store m_store;
    ServerDocuments m_documents;
};
}
fs::path compatibilityPath(Host& host, const MediaLease& lease) {
    if (auto* server = dynamic_cast<ServerHost*>(&host)) { return server->compatibilityPath(lease); }
    return {};
}
void requestStop(Host& host) {
    if (auto* server = dynamic_cast<ServerHost*>(&host)) { server->requestStop(); }
}
void signOut(Host& host) {
    if (auto* server = dynamic_cast<ServerHost*>(&host)) { server->signOut(); }
}
Result<std::unique_ptr<Host>> open(ServerOptions options, Grants grants) {
    const QUrl base(QString::fromStdString(options.baseUrl));
    if (!base.isValid() || base.host().isEmpty() || (base.scheme() != "http" && base.scheme() != "https") ||
        !base.userInfo().isEmpty() || options.cacheRoot.empty() || (options.authorizer && options.accountKey.empty()) ||
        (!loopback(base) && options.token.empty() && options.accountKey.empty()))
        return Error{Errc::Invalid, "server needs a base URL, cache root and stable account key", {}};
    if (options.sharedFolders.empty()) {
#ifdef _WIN32
        const auto root = qEnvironmentVariable("APPDATA", QDir::homePath() + "/AppData/Roaming");
#else
        const auto root = qEnvironmentVariable("XDG_DATA_HOME", QDir::homePath() + "/.local/share");
#endif
        options.sharedFolders.push_back((root + "/nodetool").toStdString());
    }
    try {
        auto state = std::make_shared<State>(std::move(options), std::move(grants));
        return std::unique_ptr<Host>(std::make_unique<ServerHost>(std::move(state)));
    } catch (const std::exception& error) { return Error{Errc::Internal, error.what(), {}}; }
}
} // namespace nodetool::host::server
