#include "EditorRpc.h"

#include <algorithm>
#include <nodetool/net/egress.h>
#include <nodetool/session/transport.h>

#include <QFile>
#include <QFileInfo>
#include <QJsonArray>    // json-boundary: tRPC wire values
#include <QJsonDocument> // json-boundary: tRPC wire values
#include <QUrl>
#include <QUuid>

#include <cstdint>
#include <cstring>
#include <memory>
#include <span>
#include <utility>

namespace nodetool::node_editor {
namespace {

using nodetool::Completion;
using nodetool::Errc;
using nodetool::Error;
using nodetool::Result;
using nodetool::session::Authorization;
using nodetool::session::Request;
using nodetool::session::Response;

template <class T> nodetool::Op<T> failed(Error error) {
    Completion<T> completion;
    completion.complete(std::move(error));
    return completion.operation();
}

Result<QJsonValue> parseData(const std::string &data) {
    // Wraps the value, because tRPC data can be a scalar.
    QJsonParseError parseError{};
    const auto document = QJsonDocument::fromJson("[" + QByteArray::fromStdString(data) + "]", &parseError);
    if (parseError.error != QJsonParseError::NoError || !document.isArray()) {
        return Error{Errc::Corrupt, "tRPC result.data is not JSON", {}};
    }
    return document.array().at(0);
}

std::string trimmedBase(const std::string &base) {
    std::string out = base;
    while (!out.empty() && out.back() == '/') {
        out.pop_back();
    }
    return out;
}

} // namespace

namespace {
// Local mode has no server, so every server call is unsupported (A7e).
Error localMode() { return Error{Errc::Unsupported, "Connect to a server to use this", "local"}; }
} // namespace

EditorRpc::EditorRpc(std::shared_ptr<nodetool::session::ServerSession> session)
    : m_session(std::move(session)), m_lane(std::make_shared<nodetool::Lane>(2)) {}

EditorRpc::~EditorRpc() { (void)shutdown(); }

nodetool::ShutdownStatus EditorRpc::shutdown(std::chrono::steady_clock::time_point deadline) {
    return m_lane->shutdown(deadline);
}

nodetool::Op<QJsonValue> EditorRpc::query(const QString &procedure, const QJsonValue &input) {
    return trpc(procedure, input, false);
}

nodetool::Op<QJsonValue> EditorRpc::mutate(const QString &procedure, const QJsonValue &input) {
    return trpc(procedure, input, true);
}

nodetool::Op<QJsonValue> EditorRpc::trpc(const QString &procedure, const QJsonValue &input, bool mutation) {
    if (!m_session) { return failed<QJsonValue>(localMode()); }
    if (!input.isNull() && !input.isUndefined() && !input.isObject()) {
        return failed<QJsonValue>(Error{Errc::Invalid, "tRPC input must be an object", procedure.toStdString()});
    }
    const std::string inputJson =
        input.isObject() ? QJsonDocument(input.toObject()).toJson(QJsonDocument::Compact).toStdString()
                         : std::string("{}");
    Completion<QJsonValue> completion;
    auto op = completion.operation();
    auto inner = m_session->callTrpc(procedure.toStdString(), inputJson, mutation, nodetool::Priority::Interactive,
                                     completion.stopToken());
    (void)std::move(inner).forward([completion](Result<std::string> reply) {
        if (!reply) {
            completion.complete(reply.error());
            return;
        }
        completion.complete(parseData(reply.value()));
    });
    return op;
}

nodetool::Op<QByteArray> EditorRpc::rest(const QByteArray &method, const QString &path, const QByteArray &body) {
    return send(method, path, body, body.isEmpty() ? QByteArray{} : QByteArrayLiteral("application/json"), {}, {});
}

nodetool::Op<QByteArray> EditorRpc::fetchExternal(const QString &url, qsizetype maxBytes) {
    const QUrl parsed(url);
    if (!parsed.isValid() || parsed.scheme() != "https" || parsed.host().isEmpty() || !parsed.userInfo().isEmpty()) {
        return failed<QByteArray>(Error{Errc::Invalid, "external URL must be https:// without user info", {}});
    }
    return fetchExternalWith(parsed, maxBytes, nodetool::net::EgressPolicy::publicHttps());
}

nodetool::Op<QByteArray> EditorRpc::fetchExternalWith(const QUrl &parsed, qsizetype maxBytes,
                                                      std::shared_ptr<const nodetool::net::EgressPolicy> egress) {
    // Without a policy the request would fall back to the session's, which may allow loopback.
    if (!egress) { return failed<QByteArray>(Error{Errc::Invalid, "external fetch needs an egress policy", {}}); }
    // Zero would lift the response limit, and a negative size wraps to a huge one.
    if (maxBytes <= 0) { return failed<QByteArray>(Error{Errc::Invalid, "external fetch needs a positive size limit", {}}); }
    std::shared_ptr<nodetool::net::Client> client;
    if (m_session) {
        client = m_session->client();
        if (!client) { return failed<QByteArray>(Error{Errc::Cancelled, "session closed", {}}); }
    } else {
        // Local/daemon mode has no ServerSession; use a shared public-HTTPS client
        // so external preview/text URLs work without a NodeTool HTTP server.
        static std::shared_ptr<nodetool::net::Client> publicClient = [] {
            nodetool::net::ClientOptions opts;
            opts.egress = nodetool::net::EgressPolicy::publicHttps();
            return std::make_shared<nodetool::net::Client>(std::move(opts));
        }();
        client = publicClient;
    }
    nodetool::net::Request request;
    request.url = parsed.toString(QUrl::FullyEncoded).toStdString();
    request.priority = nodetool::Priority::Interactive;
    // The per-request policy replaces the session's, so a loopback session cannot widen it.
    // It refuses private, loopback and link-local hosts, and checks each resolved peer address.
    request.egress = std::move(egress);
    request.publicOnly = true;
    request.credentialFreeProbe = true;
    request.maxRedirects = 0;
    request.timeout = std::chrono::seconds(30);
    request.maxResponseBytes = static_cast<std::uint64_t>(maxBytes);
    Completion<QByteArray> completion;
    auto op = completion.operation();
    (void)client->send(std::move(request), completion.stopToken()).forward([completion](Result<nodetool::net::Response> response) {
        if (!response) {
            completion.complete(response.error());
            return;
        }
        const auto body = response.value().body.view();
        QByteArray bytes(reinterpret_cast<const char *>(body.data()), static_cast<qsizetype>(body.size()));
        const int status = response.value().head.status;
        if (status < 200 || status >= 300) {
            completion.complete(EditorRpc::httpError(status, bytes));
            return;
        }
        completion.complete(std::move(bytes));
    });
    return op;
}

nodetool::Op<QByteArray> EditorRpc::upload(const QString &path, const QString &filePath, const QJsonObject &json) {
    return send(QByteArrayLiteral("POST"), path, {}, {}, filePath, json);
}

nodetool::Error EditorRpc::httpError(int status, const QByteArray &body) {
    std::string message = body.left(512).toStdString();
    if (status == 0) { return {Errc::Offline, std::move(message), {}, true}; }
    if (status == 400 || status == 422) { return {Errc::Invalid, std::move(message), {}}; }
    if (status == 401) { return {Errc::Unauthorized, std::move(message), {}}; }
    if (status == 403) { return {Errc::NotGranted, std::move(message), {}}; }
    if (status == 404) { return {Errc::NotFound, std::move(message), {}}; }
    if (status == 409) { return {Errc::Conflict, std::move(message), {}}; }
    if (status == 429) { return {Errc::Busy, std::move(message), {}, true}; }
    if (status == 408 || status >= 500) { return {Errc::Offline, std::move(message), {}, true}; }
    return {Errc::Internal, std::move(message), {}};
}

namespace {

// Authorizes, sends and completes `completion`, without blocking: each step
// continues in the callback of the one before it, on session threads.
// A multipart upload streamed from its file: the parts before the file, the
// file in pieces, then the closing boundary. Net reads it on its worker thread.
struct MultipartBody {
    QByteArray head;
    std::unique_ptr<QFile> file;
    QByteArray tail;
    qint64 headSent = 0;
    qint64 tailSent = 0;
    nodetool::net::BodyReadResult read(std::span<std::byte> out) {
        auto *dest = reinterpret_cast<char *>(out.data()); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): byte span as char buffer
        const auto room = static_cast<qint64>(out.size());
        qint64 written = 0;
        const auto copy = [&](const QByteArray &part, qint64 &sent) {
            const auto n = std::min(room - written, static_cast<qint64>(part.size()) - sent);
            if (n <= 0) { return; }
            std::memcpy(dest + written, part.constData() + sent, static_cast<std::size_t>(n));
            sent += n;
            written += n;
        };
        copy(head, headSent);
        if (headSent == head.size() && file && written < room) {
            const auto n = file->read(dest + written, room - written);
            if (n < 0) { return {.abort = true}; }
            written += n;
            if (file->atEnd()) { file.reset(); }
        }
        if (!file) { copy(tail, tailSent); }
        return {.bytes = static_cast<std::size_t>(written), .eof = !file && tailSent == tail.size()};
    }
};

void dispatch(const std::shared_ptr<nodetool::session::ServerSession> &session, bool post, std::string url,
              std::string body, std::string contentType, const Completion<QByteArray> &completion,
              std::shared_ptr<MultipartBody> multipart = nullptr, std::uint64_t multipartLength = 0) {
    if (session->isRevoked() || session->checkSignedOut()) {
        completion.complete(Error{Errc::SignedOut, "account signed out", {}});
        return;
    }
    std::weak_ptr<nodetool::session::ServerSession> weak = session;
    session->authorize(
        [weak, post, url = std::move(url), body = std::move(body), contentType = std::move(contentType),
         completion, multipart = std::move(multipart), multipartLength](Result<Authorization> auth) mutable {
            auto session = weak.lock();
            if (!session) {
                completion.complete(nodetool::Error{Errc::Cancelled, "session closed", {}});
                return;
            }
            if (!auth) {
                completion.complete(auth.error());
                return;
            }
            Request request;
            request.url = std::move(url);
            request.priority = nodetool::Priority::Interactive;
            request.post = post;
            request.body = std::move(body);
            if (multipart) {
                request.bodyReader = [multipart](std::span<std::byte> out, nodetool::net::StreamControl) {
                    return multipart->read(out);
                };
                request.contentLength = multipartLength;
            }
            // The transport ends a buffered request after 30 s. The cap matches the old Qt client.
            request.maxResponseBytes = EditorRpc::kMaxResponseBytes;
            request.headers["accept-encoding"] = "identity";
            request.headers["x-nodetool-client"] = EditorRpc::kClientHeader;
            if (!contentType.empty()) {
                request.headers["content-type"] = contentType;
            }
            if (!auth.value().token.empty()) {
                request.headers["authorization"] = "Bearer " + auth.value().token;
            }
            request.egress = session->egressPolicy();
            session->transport().send(
                std::move(request),
                [weak, completion](Result<Response> response) {
                    if (!response) {
                        completion.complete(response.error());
                        return;
                    }
                    auto session = weak.lock();
                    if (!session || session->isRevoked() || session->checkSignedOut()) {
                        completion.complete(Error{Errc::SignedOut, "account signed out", {}});
                        return;
                    }
                    const auto &value = response.value();
                    QByteArray replyBody = QByteArray::fromStdString(value.body);
                    if (value.status < 200 || value.status >= 300) {
                        completion.complete(EditorRpc::httpError(value.status, replyBody));
                        return;
                    }
                    completion.complete(std::move(replyBody));
                },
                completion.stopToken());
        },
        completion.stopToken());
}

} // namespace

nodetool::Op<QByteArray> EditorRpc::send(QByteArray method, QString path, QByteArray body, QByteArray contentType,
                                         QString filePath, QJsonObject json) {
    if (!m_session) { return failed<QByteArray>(localMode()); }
    if (method != "GET" && method != "POST") {
        return failed<QByteArray>(Error{Errc::Unsupported, "EditorRpc sends GET or POST", method.toStdString()});
    }
    if (!path.startsWith(u'/')) {
        return failed<QByteArray>(Error{Errc::Invalid, "REST path must start with /", path.toStdString()});
    }
    if (!m_session->expectedInstance().empty()) {
        // EditorHost pins no instance. A pinned REST call needs the session's identity exchange.
        return failed<QByteArray>(Error{Errc::Unsupported, "EditorRpc REST calls do not pin an instance", {}});
    }
    Completion<QByteArray> completion;
    auto op = completion.operation();
    const bool post = method == "POST";
    std::string url = trimmedBase(m_session->baseUrl()) + path.toStdString();
    if (filePath.isEmpty()) {
        dispatch(m_session, post, std::move(url), body.toStdString(), contentType.toStdString(), completion);
        return op;
    }
    // The file read runs on the lane, never on the caller's thread.
    auto queued = m_lane->post(
        nodetool::Priority::Interactive,
        [session = m_session, url = std::move(url), filePath = std::move(filePath), json = std::move(json),
         completion](std::stop_token stop) mutable {
            if (stop.stop_requested() || completion.stopToken().stop_requested()) {
                completion.complete(Error{Errc::Cancelled, "cancelled", {}});
                return;
            }
            auto file = std::make_unique<QFile>(filePath);
            if (!file->open(QIODevice::ReadOnly)) {
                completion.complete(Error{Errc::NotFound, "cannot read upload file", filePath.toStdString()});
                return;
            }
            const QByteArray boundary = "nodetool-" + QUuid::createUuid().toByteArray(QUuid::WithoutBraces);
            const QByteArray name = multipartFilename(QFileInfo(filePath).fileName());
            auto body = std::make_shared<MultipartBody>();
            body->head = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"json\"\r\n"
                         "Content-Type: application/json\r\n\r\n" +
                         QJsonDocument(json).toJson(QJsonDocument::Compact) + "\r\n--" + boundary +
                         "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"" + name +
                         "\"\r\nContent-Type: application/octet-stream\r\n\r\n";
            body->tail = "\r\n--" + boundary + "--\r\n";
            const auto length = static_cast<std::uint64_t>(body->head.size()) + static_cast<std::uint64_t>(file->size()) +
                                static_cast<std::uint64_t>(body->tail.size());
            body->file = std::move(file);
            dispatch(session, true, std::move(url), {}, ("multipart/form-data; boundary=" + boundary).toStdString(),
                     completion, std::move(body), length);
        });
    if (!queued) {
        completion.complete(queued.error());
    }
    return op;
}

QByteArray multipartFilename(const QString& fileName) {
    QString name = fileName;
    // C0 and C1 controls, DEL, quotes and backslashes would break or extend the header line.
    // Bidi overrides and isolates would make the shown name differ from the stored one.
    name.removeIf([](QChar c) {
        const auto code = c.unicode();
        return code < 0x20 || (code >= 0x7F && code <= 0x9F) || c == u'"' || c == u'\\' ||
               (code >= 0x202A && code <= 0x202E) || (code >= 0x2066 && code <= 0x2069);
    });
    name = name.trimmed();
    // A name of only dots and spaces names no file.
    const bool meaningless = std::all_of(name.cbegin(), name.cend(), [](QChar c) { return c == u'.' || c.isSpace(); });
    if (meaningless) { return QByteArrayLiteral("upload"); }
    return name.toUtf8();
}

} // namespace nodetool::node_editor
