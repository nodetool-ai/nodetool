#include <nodetool/legacy/compat/ServerClient.h>

#include <nodetool/account/qt/ServerToken.h>
#include <nodetool/legacy/compat/ServerIdentity.h>

#include <QCryptographicHash>
#include <QElapsedTimer>
#include <QEventLoop>
#include <QFile>
#include <QFileInfo>
#include <QHttpMultiPart>
#include <QJsonDocument>
#include <QNetworkProxy>
#include <QNetworkReply>
#include <QTimer>
#include <QThread>

#include <algorithm>
#include <utility>

namespace nt::server {

QString QueryResult::describe() const {
    if (ok()) return QStringLiteral("ok");
    QString s = error.message.isEmpty() ? QStringLiteral("request failed") : error.message;
    if (!error.code.isEmpty()) s += QStringLiteral(" (%1)").arg(error.code);
    return s;
}

QueryResult parseTrpcResponse(const HttpResponse& response) {
    QueryResult result;
    if (!response.networkError.isEmpty() && (response.status == 0 || !response.networkErrorCode.isEmpty())) {
        result.error.message = response.networkError;
        result.error.code = response.networkErrorCode.isEmpty() ? QStringLiteral("NETWORK") : response.networkErrorCode;
        return result;
    }
    QJsonParseError err{};
    const QJsonDocument doc = QJsonDocument::fromJson(response.body, &err);
    if (err.error != QJsonParseError::NoError || !doc.isObject()) {
        result.error.message = QStringLiteral("HTTP %1: the response is not tRPC JSON").arg(response.status);
        result.error.code = QStringLiteral("BAD_RESPONSE");
        result.error.httpStatus = response.status;
        return result;
    }
    const QJsonObject root = doc.object();
    if (root.contains(u"error")) {
        const QJsonObject e = root.value(u"error").toObject();
        const QJsonObject data = e.value(u"data").toObject();
        result.error.message = e.value(u"message").toString();
        result.error.code = data.value(u"code").toString(QStringLiteral("UNKNOWN"));
        result.error.apiCode = data.value(u"apiCode").toString();
        result.error.httpStatus = data.value(u"httpStatus").toInt(response.status);
        return result;
    }
    if (!root.value(u"result").isObject() || !root.value(u"result").toObject().contains(u"data")) {
        result.error.message = QStringLiteral("HTTP %1: no result.data in the response").arg(response.status);
        result.error.code = QStringLiteral("BAD_RESPONSE");
        result.error.httpStatus = response.status;
        return result;
    }
    result.data = root.value(u"result").toObject().value(u"data");
    return result;
}

ServerClient::ServerClient(const QUrl& base, const QString& token, int timeoutMs)
    : m_base(base), m_token(token), m_timeoutMs(timeoutMs), m_nam(std::make_unique<QNetworkAccessManager>()) {
    // Loopback servers only: a system proxy must not see the requests.
    m_nam->setProxy(QNetworkProxy::NoProxy);
}

ServerClient::~ServerClient() = default;

QString ServerClient::serverKey() const {
    const int port = m_base.port(m_base.scheme() == u"https" ? 443 : 80);
    QString host = m_base.host();
    host.replace(QLatin1Char(':'), QLatin1Char('_'));  // IPv6
    const QString origin = QStringLiteral("%1://%2:%3").arg(m_base.scheme(), m_base.host().toLower()).arg(port);
    const QString hash = QString::fromLatin1(
        QCryptographicHash::hash(origin.toUtf8(), QCryptographicHash::Sha256).toHex().left(16));
    // A readable prefix, cut to fit the 64-character path part, and a hash of
    // the whole origin, so two servers never share a folder.
    return QStringLiteral("%1_%2_%3").arg(m_base.scheme(), host).arg(port).left(46) + u'-' + hash;
}

QString ServerClient::userKey() const {
    if (m_authorizer) {
        const auto authorization = m_authorizer({});
        {
            const std::lock_guard lock(m_authMutex);
            m_signedOut = authorization.signedOut;
        }
        if (!authorization.accountKey.isEmpty()) {
            return "account-" + QString::fromLatin1(QCryptographicHash::hash(
                authorization.accountKey.toUtf8(), QCryptographicHash::Sha256).toHex().left(24));
        }
    }
    if (m_token.isEmpty()) return QStringLiteral("1");
    const QByteArray h = QCryptographicHash::hash(m_token.toUtf8(), QCryptographicHash::Sha256).toHex().left(12);
    return QStringLiteral("token-") + QString::fromLatin1(h);
}

QUrl ServerClient::resolve(const QString& urlOrPath) const {
    const QUrl u(urlOrPath);
    return u.isRelative() ? m_base.resolved(u) : u;
}

bool ServerClient::isServerOrigin(const QUrl& url) const {
    return url.scheme() == m_base.scheme() && nodetool::account::qt::sameServerOrigin(url, m_base);
}

void ServerClient::decorate(QNetworkRequest& request) const {
    request.setTransferTimeout(m_timeoutMs);
    // The token and the client name go to the configured server only, never
    // to an external storage URL (signed S3 or Supabase).
    if (!isServerOrigin(request.url())) return;
    request.setRawHeader("X-Nodetool-Client", kClientHeader);
    RequestAuthorization authorization = m_authorizer ? m_authorizer({}) : RequestAuthorization{m_token, {}};
    nodetool::account::qt::attachServerToken(request, m_base, authorization.token);
    if (m_authorizer) {
        const std::lock_guard lock(m_authMutex);
        m_signedOut = std::move(authorization.signedOut);
    }
}

bool ServerClient::cancelled() const {
    if (QThread::currentThread()->isInterruptionRequested()) return true;
    const std::lock_guard lock(m_authMutex);
    return m_signedOut && m_signedOut();
}

std::vector<HttpResponse> ServerClient::sendAll(const std::vector<HttpRequest>& requests) {
    std::vector<HttpResponse> out(requests.size());
    if (requests.empty()) { return out; }
    QElapsedTimer elapsed;
    elapsed.start();
    if (cancelled()) {
        for (auto& response : out) {
            response.networkErrorCode = QStringLiteral("CANCELLED");
            response.networkError = QStringLiteral("Request cancelled.");
        }
        return out;
    }
    std::vector<QNetworkReply*> replies;
    replies.reserve(requests.size());
    QEventLoop loop;
    int pending = static_cast<int>(requests.size());
    for (const HttpRequest& r : requests) {
        QNetworkRequest req(r.url);
        // tRPC and HEAD answers are read as they come: a redirect is a
        // response, never followed with the token.
        req.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
        decorate(req);
        QNetworkReply* reply = r.head ? m_nam->head(req) : m_nam->get(req);
        if (reply->isFinished()) {
            --pending;
        } else {
            QObject::connect(reply, &QNetworkReply::finished, &loop, [&pending, &loop]() {
                if (--pending == 0) loop.quit();
            });
        }
        replies.push_back(reply);
    }
    const auto abortPending = [&](const QString& code) {
        for (size_t i = 0; i < replies.size(); ++i) {
            if (!replies[i]->isFinished()) {
                out[i].networkErrorCode = code;
                out[i].networkError = code == "CANCELLED" ? QStringLiteral("Request cancelled.")
                    : QStringLiteral("Request exceeded its elapsed deadline.");
                replies[i]->abort();
            }
        }
        loop.quit();
    };
    QTimer deadline;
    const int deadlineMs = m_deadlineMs < 0 ? m_timeoutMs : m_deadlineMs;
    if (deadlineMs > 0) {
        deadline.setSingleShot(true);
        deadline.setTimerType(Qt::PreciseTimer);
        QObject::connect(&deadline, &QTimer::timeout, &loop, [&] { abortPending(QStringLiteral("TIMEOUT")); });
        deadline.start(static_cast<int>(std::max<qint64>(0, deadlineMs - elapsed.elapsed())));
    }
    QTimer interruption;
    QObject::connect(&interruption, &QTimer::timeout, &loop, [&] {
        if (cancelled()) { abortPending(QStringLiteral("CANCELLED")); }
    });
    interruption.start(25);
    if (pending > 0) loop.exec();
    for (size_t i = 0; i < replies.size(); ++i) {
        QNetworkReply* reply = replies[i];
        HttpResponse& resp = out[i];
        resp.status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        resp.body = reply->isOpen() ? reply->readAll() : QByteArray();
        for (const auto& pair : reply->rawHeaderPairs()) {
            resp.headers.insert(pair.first.toLower(), pair.second);
        }
        if (resp.networkErrorCode.isEmpty() && reply->error() == QNetworkReply::TimeoutError) {
            resp.networkErrorCode = QStringLiteral("TIMEOUT");
            resp.networkError = QStringLiteral("Request timed out.");
        }
        // An HTTP error status is a response, not a transport failure.
        if (reply->error() != QNetworkReply::NoError && resp.status == 0 && resp.networkErrorCode.isEmpty()) {
            resp.networkError = reply->errorString();
        }
        reply->deleteLater();
    }
    return out;
}

std::vector<QueryResult> ServerClient::queryAll(const std::vector<std::pair<QString, QJsonObject>>& calls) {
    std::vector<HttpRequest> requests;
    requests.reserve(calls.size());
    for (const auto& [procedure, input] : calls) {
        QUrl url = m_base.resolved(QUrl(QStringLiteral("/trpc/") + procedure));
        // Percent-encode the whole JSON, so `&`, `+` and `#` in values survive.
        const QByteArray json = QJsonDocument(input).toJson(QJsonDocument::Compact);
        url.setQuery(QStringLiteral("input=") + QString::fromLatin1(QUrl::toPercentEncoding(QString::fromUtf8(json))),
                     QUrl::StrictMode);
        requests.push_back({url, false});
    }
    std::vector<QueryResult> results;
    results.reserve(calls.size());
    for (const HttpResponse& r : sendAll(requests)) results.push_back(parseTrpcResponse(r));
    return results;
}

QueryResult ServerClient::query(const QString& procedure, const QJsonObject& input) {
    return queryAll({{procedure, input}}).front();
}

namespace {

QueryResult failed(const QString& code, const QString& message, int status = 0) {
    QueryResult r;
    r.error.code = code;
    r.error.message = message;
    r.error.httpStatus = status;
    return r;
}

}  // namespace

QueryResult ServerClient::mutate(const QString& procedure, const QJsonObject& input) {
    QNetworkRequest request(m_base.resolved(QUrl(QStringLiteral("/trpc/") + procedure)));
    request.setHeader(QNetworkRequest::ContentTypeHeader, QStringLiteral("application/json"));
    const QByteArray body = QJsonDocument(input).toJson(QJsonDocument::Compact);
    return write(procedure, request, &body);
}

QueryResult ServerClient::createAsset(const QJsonObject& fields) {
    QNetworkRequest request(m_base.resolved(QUrl(QStringLiteral("/api/assets"))));
    request.setHeader(QNetworkRequest::ContentTypeHeader, QStringLiteral("application/json"));
    const QByteArray body = QJsonDocument(fields).toJson(QJsonDocument::Compact);
    return write(QStringLiteral("create asset"), request, &body, nullptr, {}, true);
}

QueryResult ServerClient::preflightWorkflow(const QString& workflowId, const QJsonObject& inputs) {
    if (workflowId.isEmpty()) return failed("INVALID_INPUT", "Workflow ID is required.");
    QNetworkRequest request(m_base.resolved(QUrl(QStringLiteral("/api/sdk/v1/preflight"))));
    request.setHeader(QNetworkRequest::ContentTypeHeader, QStringLiteral("application/json"));
    const QJsonObject input{{"workflow_id", workflowId}, {"workspace_id", QJsonValue::Null},
        {"workflow_etag", QJsonValue::Null}, {"interface_version", 1}, {"level", "static"}, {"inputs", inputs}};
    const QByteArray body = QJsonDocument(input).toJson(QJsonDocument::Compact);
    return write(QStringLiteral("preflight"), request, &body, nullptr, {}, true);
}

QueryResult ServerClient::upload(const QJsonObject& json, const QString& filePath, const QString& contentType,
                                 const QString& endpoint) {
    auto multipart = std::make_unique<QHttpMultiPart>(QHttpMultiPart::FormDataType);
    auto* file = new QFile(filePath, multipart.get()); // NOLINT(cppcoreguidelines-owning-memory): parented to multipart.
    if (!file->open(QIODevice::ReadOnly)) {
        return failed("FILE", file->errorString());
    }
    QHttpPart fields;
    fields.setHeader(QNetworkRequest::ContentDispositionHeader, "form-data; name=\"json\"");
    const auto fieldsJson = QJsonDocument(json).toJson(QJsonDocument::Compact);
    fields.setBody(fieldsJson);
    multipart->append(fields);
    QHttpPart media;
    QString filename = QFileInfo(filePath).fileName();
    filename.replace('\\', "\\\\");
    filename.replace('"', "\\\"");
    filename.remove('\r');
    filename.remove('\n');
    media.setHeader(QNetworkRequest::ContentDispositionHeader,
                    QStringLiteral("form-data; name=\"file\"; filename=\"%1\"").arg(filename));
    media.setHeader(QNetworkRequest::ContentTypeHeader, contentType);
    media.setBodyDevice(file);
    multipart->append(media);
    return write("upload", QNetworkRequest(m_base.resolved(QUrl(endpoint))), &fieldsJson, std::move(multipart), contentType);
}

HttpResponse ServerClient::download(const QString& urlOrPath, QIODevice& out,
                                    const std::function<void(qint64, qint64)>& onProgress) {
    HttpResponse resp;
    if (cancelled()) {
        resp.networkErrorCode = QStringLiteral("CANCELLED");
        resp.networkError = QStringLiteral("Request cancelled.");
        return resp;
    }
    QNetworkRequest request(resolve(urlOrPath));
    request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    decorate(request);
    QNetworkReply* reply = m_nam->get(request);
    QEventLoop loop;
    bool aborted = false;
    const auto abort = [&](const QString& code, const QString& message) {
        if (aborted) return;
        aborted = true;
        resp.networkErrorCode = code;
        resp.networkError = message;
        reply->abort();
    };
    const auto status = [&] { return reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt(); };
    QObject::connect(reply, &QNetworkReply::readyRead, &loop, [&] {
        const QByteArray chunk = reply->readAll();
        if (status() >= 200 && status() < 300) {
            if (out.write(chunk) != chunk.size()) abort(QStringLiteral("DISK"), out.errorString());
        } else if (resp.body.size() < qsizetype{64} * 1024) {
            resp.body.append(chunk.left(qsizetype{64} * 1024 - resp.body.size()));
        }
    });
    if (onProgress) {
        QObject::connect(reply, &QNetworkReply::downloadProgress, &loop, [&](qint64 received, qint64 total) {
            onProgress(received, total);
        });
    }
    QObject::connect(reply, &QNetworkReply::finished, &loop, &QEventLoop::quit);
    QTimer interruption;
    QObject::connect(&interruption, &QTimer::timeout, &loop, [&] {
        if (cancelled()) {
            abort(QStringLiteral("CANCELLED"), QStringLiteral("Request cancelled."));
        }
    });
    interruption.start(25);
    if (!reply->isFinished()) loop.exec();
    resp.status = status();
    // Bytes that arrived with the finish are not announced by readyRead.
    if (const QByteArray rest = reply->isOpen() ? reply->readAll() : QByteArray(); !rest.isEmpty() && !aborted) {
        if (resp.status >= 200 && resp.status < 300) {
            if (out.write(rest) != rest.size()) {
                resp.networkErrorCode = QStringLiteral("DISK");
                resp.networkError = out.errorString();
            }
        } else if (resp.body.size() < qsizetype{64} * 1024) {
            resp.body.append(rest.left(qsizetype{64} * 1024 - resp.body.size()));
        }
    }
    for (const auto& pair : reply->rawHeaderPairs()) resp.headers.insert(pair.first.toLower(), pair.second);
    if (resp.networkErrorCode.isEmpty() && reply->error() == QNetworkReply::TimeoutError) {
        resp.networkErrorCode = QStringLiteral("TIMEOUT");
        resp.networkError = QStringLiteral("Request timed out.");
    }
    if (reply->error() != QNetworkReply::NoError && resp.status == 0 && resp.networkError.isEmpty()) {
        resp.networkError = reply->errorString();
    }
    reply->deleteLater();
    return resp;
}

QueryResult ServerClient::write(const QString& procedure, QNetworkRequest request, const QByteArray* json,
                                std::unique_ptr<QHttpMultiPart> multipart, const QString& contentType, bool plainJson) {
    if (cancelled()) { return failed("CANCELLED", "Request cancelled."); }
    const bool isUpload = multipart != nullptr;
    bool interrupted = false;
    QElapsedTimer clock;
    clock.start();
    // Sends one request, aborted at the deadline. Returns false on the abort.
    const auto send = [&](QNetworkRequest req, const QByteArray* body, QHttpMultiPart* parts, HttpResponse& resp) {
        req.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
        decorate(req);
        QEventLoop loop;
        QNetworkReply* reply = parts ? m_nam->post(req, parts) : body ? m_nam->post(req, *body) : m_nam->get(req);
        if (parts) {
            multipart.release()->setParent(reply);
        }
        QObject::connect(reply, &QNetworkReply::finished, &loop, &QEventLoop::quit);
        bool aborted = false;
        QTimer interruption;
        QObject::connect(&interruption, &QTimer::timeout, reply, [&] {
            if (!aborted && cancelled()) {
                interrupted = true;
                aborted = true;
                reply->abort();
            }
        });
        interruption.start(25);
        QTimer deadline;
        if (m_deadlineMs > 0) {
            deadline.setSingleShot(true);
            QObject::connect(&deadline, &QTimer::timeout, reply, [reply, &aborted]() {
                if (!aborted) { aborted = true; reply->abort(); }
            });
            deadline.start(static_cast<int>(std::max<qint64>(0, m_deadlineMs - clock.elapsed())));
        }
        if (!reply->isFinished()) loop.exec();
        resp.status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        resp.body = reply->isOpen() ? reply->readAll() : QByteArray();
        for (const auto& pair : reply->rawHeaderPairs()) resp.headers.insert(pair.first.toLower(), pair.second);
        if (reply->error() == QNetworkReply::TimeoutError) {
            resp.networkErrorCode = QStringLiteral("TIMEOUT");
            resp.networkError = QStringLiteral("Request timed out.");
        }
        if (reply->error() != QNetworkReply::NoError && resp.status == 0) resp.networkError = reply->errorString();
        reply->deleteLater();
        return !aborted;
    };
    const auto timedOut = [&]() {
        return failed(QStringLiteral("TIMEOUT"),
                      QStringLiteral("%1: no answer within %2 ms").arg(procedure).arg(m_deadlineMs));
    };
    HttpResponse resp;
    if (!m_expectedInstance.isEmpty()) {
        decorate(request);
        QByteArray body = json ? *json : QByteArray();
        QByteArray tail;
        QFile* file = nullptr;
        if (multipart) {
            file = multipart->findChild<QFile*>();
            if (!file) {
                return failed("FILE", "upload file is missing");
            }
            QString filename = QFileInfo(file->fileName()).fileName();
            filename.replace('\\', "\\\\");
            filename.replace('"', "\\\"");
            filename.remove('\r');
            filename.remove('\n');
            if (contentType.contains('\r') || contentType.contains('\n')) {
                return failed("FILE", "invalid upload content type");
            }
            const auto boundary = multipart->boundary();
            body = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"json\"\r\n\r\n" + body +
                "\r\n--" + boundary + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"" + filename.toUtf8() +
                "\"\r\nContent-Type: " + contentType.toUtf8() + "\r\n\r\n";
            tail = "\r\n--" + boundary + "--\r\n";
            request.setRawHeader("Content-Type", "multipart/form-data; boundary=\"" + boundary + "\"");
        }
        const auto written = identity::write(request, m_expectedInstance, body, file, tail, m_timeoutMs, m_deadlineMs);
        if (!written.code.isEmpty()) {
            return failed(written.code, written.error, written.response.status);
        }
        resp = written.response;
    } else {
        if (m_deadlineMs > 0 && clock.elapsed() >= m_deadlineMs) {
            return timedOut();
        }
        if (!send(request, json, multipart.get(), resp)) {
            if (interrupted) { return failed("CANCELLED", "Request cancelled."); }
            return timedOut();
        }
    }
    if (!resp.networkErrorCode.isEmpty()) {
        return failed(resp.networkErrorCode, resp.networkError, resp.status);
    }
    if (resp.status >= 300 && resp.status < 400) {
        return failed(QStringLiteral("REDIRECT"), QStringLiteral("refusing a redirect from %1").arg(procedure), resp.status);
    }
    if ((isUpload || plainJson) && resp.status != 0) {
        QJsonParseError error;
        const auto doc = QJsonDocument::fromJson(resp.body, &error);
        if (resp.status < 200 || resp.status >= 300) {
            return failed("HTTP", isUpload ? QStringLiteral("upload: HTTP %1: %2").arg(resp.status).arg(QString::fromUtf8(resp.body))
                                             : QStringLiteral("%1: HTTP %2").arg(procedure).arg(resp.status), resp.status);
        }
        if (error.error != QJsonParseError::NoError || !doc.isObject()) {
            return failed("BAD_RESPONSE", isUpload ? QStringLiteral("upload: response is not an asset JSON object")
                                                     : QStringLiteral("%1: response is not a JSON object").arg(procedure), resp.status);
        }
        QueryResult result;
        result.data = doc.object();
        return result;
    }
    return parseTrpcResponse(resp);
}

QueryResult ServerClient::listTimelines(const QString& projectId) {
    QJsonObject input;
    if (!projectId.isEmpty()) input.insert(QStringLiteral("projectId"), projectId);
    return query(QStringLiteral("timeline.list"), input);
}

}  // namespace nt::server
