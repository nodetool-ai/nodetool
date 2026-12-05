#pragma once

// Session-backed tRPC and HTTP helper for native/timeline controllers.
// Uses nodetool::session::ServerSession (callTrpc, pinnedRequest, and Transport::send)
// without Qt networking or nested Qt event loops.
//
// Thread affinity: construct one SessionRpcClient per worker call or borrow an
// active std::shared_ptr<nodetool::session::ServerSession>. Never call
// blocking methods on the Qt GUI thread.

#include "server/CacheRoot.h"

#include <nodetool/core/result.h>
#include <nodetool/net/client.h>
#include <nodetool/session/session.h>

#include <QByteArray>
#include <QCryptographicHash>
#include <QFile>
#include <QFileInfo>
#include <QHash>
#include <QIODevice>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonValue>
#include <QPointer>
#include <QString>
#include <QThread>
#include <QUrl>
#include <QUuid>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

namespace nt::server {

inline constexpr const char* kSessionClientHeader = "native-timeline/0.1.0";

struct RpcHttpResponse {
    int status = 0;
    QString networkError;
    QByteArray body;
    QHash<QByteArray, QByteArray> headers;
    QString networkErrorCode;

    QByteArray header(const QByteArray& lowerName) const { return headers.value(lowerName); }
};

struct RpcError {
    QString message;
    QString code;
    QString apiCode;
    int httpStatus = 0;
};

struct RpcResult {
    QJsonValue data;
    RpcError error;

    bool ok() const { return error.code.isEmpty() && error.message.isEmpty(); }
    QString describe() const {
        if (ok()) {
            return {};
        }
        const QString tag = !error.apiCode.isEmpty() ? error.apiCode : error.code;
        if (!tag.isEmpty() && !error.message.isEmpty()) {
            return QStringLiteral("%1 (%2)").arg(error.message, tag);
        }
        if (!error.message.isEmpty()) {
            return error.message;
        }
        return !tag.isEmpty() ? tag : QStringLiteral("Request failed");
    }
};

struct RpcHttpRequest {
    QUrl url;
    bool head = false;
};

namespace detail {

inline QString errcToCode(nodetool::Errc code) {
    switch (code) {
        case nodetool::Errc::NotFound:
            return QStringLiteral("NOT_FOUND");
        case nodetool::Errc::Conflict:
            return QStringLiteral("CONFLICT");
        case nodetool::Errc::Invalid:
            return QStringLiteral("BAD_REQUEST");
        case nodetool::Errc::Unauthorized:
        case nodetool::Errc::SignedOut:
            return QStringLiteral("UNAUTHORIZED");
        case nodetool::Errc::NotGranted:
            return QStringLiteral("FORBIDDEN");
        case nodetool::Errc::WrongServer:
            return QStringLiteral("WRONG_SERVER");
        case nodetool::Errc::Cancelled:
            return QStringLiteral("CANCELLED");
        case nodetool::Errc::Timeout:
            return QStringLiteral("TIMEOUT");
        case nodetool::Errc::Busy:
        case nodetool::Errc::ServerOwnsFolder:
            return QStringLiteral("BUSY");
        case nodetool::Errc::Offline:
            return QStringLiteral("NETWORK");
        case nodetool::Errc::Unsupported:
        case nodetool::Errc::SchemaMismatch:
            return QStringLiteral("UNSUPPORTED");
        case nodetool::Errc::Corrupt:
            return QStringLiteral("INVALID_JSON");
        case nodetool::Errc::WrongThread:
        case nodetool::Errc::Internal:
            return QStringLiteral("INTERNAL_SERVER_ERROR");
    }
    return QStringLiteral("ERROR");
}

inline RpcResult rpcFailure(const QString& code, const QString& message, int httpStatus = 0,
                            const QString& apiCode = {}) {
    RpcResult r;
    r.error.code = code;
    r.error.message = message;
    r.error.httpStatus = httpStatus;
    r.error.apiCode = apiCode;
    return r;
}

inline RpcResult rpcFromError(const nodetool::Error& err) {
    return rpcFailure(errcToCode(err.code), QString::fromStdString(err.message));
}

inline RpcResult parsePlainJsonHttp(const nodetool::session::Response& response) {
    const QByteArray raw(response.body.data(), static_cast<qsizetype>(response.body.size()));
    QJsonParseError parseErr;
    const QJsonDocument doc = QJsonDocument::fromJson(raw, &parseErr);
    if (response.status >= 200 && response.status < 300) {
        if (raw.trimmed().isEmpty()) {
            return {};
        }
        if (parseErr.error != QJsonParseError::NoError) {
            return rpcFailure(QStringLiteral("INVALID_JSON"), parseErr.errorString(), response.status);
        }
        RpcResult out;
        out.data = doc.isObject() ? QJsonValue(doc.object())
                                  : (doc.isArray() ? QJsonValue(doc.array()) : QJsonValue());
        return out;
    }
    QString code = QStringLiteral("HTTP_%1").arg(response.status);
    QString apiCode;
    QString message = QString::fromUtf8(raw.left(512)).trimmed();
    if (parseErr.error == QJsonParseError::NoError && doc.isObject()) {
        const QJsonObject obj = doc.object();
        const QJsonObject errObj = obj.value(QStringLiteral("error")).toObject();
        const QJsonObject dataObj = errObj.value(QStringLiteral("data")).toObject();
        if (!dataObj.value(QStringLiteral("code")).toString().isEmpty()) {
            code = dataObj.value(QStringLiteral("code")).toString();
        }
        if (!dataObj.value(QStringLiteral("apiCode")).toString().isEmpty()) {
            apiCode = dataObj.value(QStringLiteral("apiCode")).toString();
        }
        if (!errObj.value(QStringLiteral("message")).toString().isEmpty()) {
            message = errObj.value(QStringLiteral("message")).toString();
        } else if (!obj.value(QStringLiteral("detail")).toString().isEmpty()) {
            message = obj.value(QStringLiteral("detail")).toString();
        } else if (!obj.value(QStringLiteral("message")).toString().isEmpty()) {
            message = obj.value(QStringLiteral("message")).toString();
        }
    }
    if (message.isEmpty()) {
        message = QStringLiteral("HTTP %1").arg(response.status);
    }
    return rpcFailure(code, message, response.status, apiCode);
}

inline RpcResult parseTrpcDataString(const std::string& jsonText) {
    if (jsonText.empty()) {
        return {};
    }
    const QByteArray wrapped = "{\"v\":" + QByteArray(jsonText.data(), static_cast<qsizetype>(jsonText.size())) + "}";
    QJsonParseError parseErr;
    const QJsonDocument doc = QJsonDocument::fromJson(wrapped, &parseErr);
    if (parseErr.error != QJsonParseError::NoError || !doc.isObject()) {
        return rpcFailure(QStringLiteral("INVALID_JSON"), parseErr.errorString());
    }
    RpcResult out;
    out.data = doc.object().value(QStringLiteral("v"));
    return out;
}

inline bool isThreadInterrupted() {
    auto* thread = QThread::currentThread();
    return thread != nullptr && thread->isInterruptionRequested();
}

// Worker-thread RAII bridge forwarding QThread::isInterruptionRequested() and an
// optional external std::stop_token into a single std::stop_source.
class ThreadStopBridge final {
public:
    explicit ThreadStopBridge(std::stop_token external)
        : m_externalCallback(std::move(external), [this] { m_stop.request_stop(); }) {
        const QPointer<QThread> caller(QThread::currentThread());
        if (caller && caller->isInterruptionRequested()) {
            m_stop.request_stop();
            return;
        }
        m_monitor = std::jthread([this, caller](std::stop_token monitorStop) {
            std::mutex mu;
            std::condition_variable_any wake;
            std::unique_lock lock(mu);
            while (!monitorStop.stop_requested() && !m_stop.stop_requested()) {
                if (caller && caller->isInterruptionRequested()) {
                    m_stop.request_stop();
                    break;
                }
                (void)wake.wait_for(lock, monitorStop, std::chrono::milliseconds(10), [] { return false; });
            }
        });
    }

    ~ThreadStopBridge() { m_monitor.request_stop(); }
    ThreadStopBridge(const ThreadStopBridge&) = delete;
    ThreadStopBridge& operator=(const ThreadStopBridge&) = delete;

    std::stop_token token() const noexcept { return m_stop.get_token(); }

private:
    std::stop_source m_stop;
    std::stop_callback<std::function<void()>> m_externalCallback;
    std::jthread m_monitor;
};

}  // namespace detail

// Worker thread only; do not invoke blocking methods on the Qt GUI thread.
// Ownership: either borrows a shared ServerSession or lazily creates and shuts
// down a dedicated ServerSession in ~SessionRpcClient().
class SessionRpcClient {
public:
    explicit SessionRpcClient(const QUrl& base, const QString& token = QString(), int timeoutMs = 30000)
        : m_base(base), m_token(token), m_timeoutMs(timeoutMs > 0 ? timeoutMs : 30000) {}

    explicit SessionRpcClient(std::shared_ptr<nodetool::session::ServerSession> borrowedSession, int timeoutMs = 30000)
        : m_base(borrowedSession ? QUrl(QString::fromStdString(borrowedSession->baseUrl())) : QUrl()),
          m_token(borrowedSession ? QString::fromStdString(borrowedSession->token()) : QString()),
          m_timeoutMs(timeoutMs > 0 ? timeoutMs : 30000),
          m_expectedInstance(borrowedSession ? QString::fromStdString(borrowedSession->expectedInstance()) : QString()),
          m_session(std::move(borrowedSession)),
          m_ownsSession(false) {}

    SessionRpcClient(const QUrl& base, const QString& token, const QString& expectedInstance,
                     std::shared_ptr<nodetool::session::ServerSession> borrowedSession, int timeoutMs = 30000)
        : m_base(base),
          m_token(token),
          m_timeoutMs(timeoutMs > 0 ? timeoutMs : 30000),
          m_expectedInstance(expectedInstance) {
        if (borrowedSession &&
            borrowedSession->baseUrl() == m_base.toEncoded().toStdString() &&
            borrowedSession->token() == m_token.toStdString() &&
            borrowedSession->expectedInstance() == m_expectedInstance.toStdString()) {
            m_session = std::move(borrowedSession);
            m_ownsSession = false;
        }
    }

    ~SessionRpcClient() {
        if (m_ownsSession && m_session) {
            (void)m_session->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
        }
    }

    SessionRpcClient(const SessionRpcClient&) = delete;
    SessionRpcClient& operator=(const SessionRpcClient&) = delete;

    const QUrl& base() const { return m_base; }
    const QString& token() const { return m_token; }

    QString serverKey() const { return serverKeyFor(m_base); }

    QString userKey() const {
        if (m_authorizer) {
            const auto auth = m_authorizer({});
            if (!auth.accountKey.isEmpty()) {
                return userKeyFor(auth.accountKey, m_token);
            }
        }
        return userKeyFor({}, m_token);
    }

    QUrl resolve(const QString& urlOrPath) const {
        const QUrl u(urlOrPath);
        return u.isRelative() ? m_base.resolved(u) : u;
    }

    bool isServerOrigin(const QUrl& url) const {
        if (!url.isValid() || !m_base.isValid()) {
            return false;
        }
        const int p1 = url.port(url.scheme() == u"https" ? 443 : 80);
        const int p2 = m_base.port(m_base.scheme() == u"https" ? 443 : 80);
        return url.scheme().compare(m_base.scheme(), Qt::CaseInsensitive) == 0 &&
               url.host().compare(m_base.host(), Qt::CaseInsensitive) == 0 && p1 == p2;
    }

    void setExpectedInstance(const QString& instance) {
        if (m_expectedInstance != instance) {
            m_expectedInstance = instance;
            resetOwnedSession();
        }
    }

    void setDeadlineMs(int ms) { m_deadlineMs = ms; }

    void setAuthorizer(RpcAuthorizer authorizer) {
        m_authorizer = std::move(authorizer);
        resetOwnedSession();
    }

    bool cancelled() const {
        if (detail::isThreadInterrupted()) {
            return true;
        }
        if (m_session && m_session->isRevoked()) {
            return true;
        }
        return false;
    }

    RpcResult query(const QString& procedure, const QJsonObject& input, std::stop_token stop = {}) {
        return callTrpcSync(procedure, input, false, stop);
    }

    std::vector<RpcResult> queryAll(const std::vector<std::pair<QString, QJsonObject>>& calls,
                                    std::stop_token stop = {}) {
        std::vector<RpcResult> results;
        results.reserve(calls.size());
        detail::ThreadStopBridge bridge(std::move(stop));
        auto sessionRes = ensureSession();
        if (!sessionRes) {
            for (std::size_t i = 0; i < calls.size(); ++i) {
                results.push_back(detail::rpcFromError(sessionRes.error()));
            }
            return results;
        }
        auto session = sessionRes.value();
        std::vector<nodetool::Op<std::string>> ops;
        ops.reserve(calls.size());
        for (const auto& [proc, input] : calls) {
            const QByteArray compact = QJsonDocument(input).toJson(QJsonDocument::Compact);
            ops.push_back(session->callTrpc(proc.toStdString(),
                                            std::string(compact.constData(), static_cast<std::size_t>(compact.size())),
                                            false, nodetool::Priority::Interactive, bridge.token()));
        }
        for (auto& op : ops) {
            auto r = std::move(op).wait(bridge.token());
            if (!r) {
                results.push_back(detail::rpcFromError(r.error()));
            } else {
                results.push_back(detail::parseTrpcDataString(r.value()));
            }
        }
        return results;
    }

    RpcResult mutate(const QString& procedure, const QJsonObject& input, std::stop_token stop = {}) {
        return callTrpcSync(procedure, input, true, stop);
    }

    RpcResult createAsset(const QJsonObject& fields, std::stop_token stop = {}) {
        const QByteArray body = QJsonDocument(fields).toJson(QJsonDocument::Compact);
        return sendJsonPost(QStringLiteral("/api/assets"), body, stop);
    }

    RpcResult preflightWorkflow(const QString& workflowId, const QJsonObject& inputs = {},
                                std::stop_token stop = {}) {
        if (workflowId.isEmpty()) {
            return detail::rpcFailure(QStringLiteral("INVALID_INPUT"), QStringLiteral("Workflow ID is required."));
        }
        const QJsonObject input{{QStringLiteral("workflow_id"), workflowId},
                                {QStringLiteral("workspace_id"), QJsonValue::Null},
                                {QStringLiteral("workflow_etag"), QJsonValue::Null},
                                {QStringLiteral("interface_version"), 1},
                                {QStringLiteral("level"), QStringLiteral("static")},
                                {QStringLiteral("inputs"), inputs}};
        const QByteArray body = QJsonDocument(input).toJson(QJsonDocument::Compact);
        return sendJsonPost(QStringLiteral("/api/sdk/v1/preflight"), body, stop);
    }

    RpcResult upload(const QJsonObject& json, const QString& filePath, const QString& contentType,
                     const QString& endpoint = QStringLiteral("/api/assets"), std::stop_token stop = {}) {
        std::error_code fsErr;
        const auto fsPath = std::filesystem::path(filePath.toStdString());
        if (!std::filesystem::is_regular_file(fsPath, fsErr) || fsErr) {
            return detail::rpcFailure(QStringLiteral("FILE"),
                                      QStringLiteral("Upload source is not a regular file."));
        }
        QFile file(filePath);
        if (!file.open(QIODevice::ReadOnly)) {
            return detail::rpcFailure(QStringLiteral("FILE"), file.errorString());
        }
        const QByteArray fileBytes = file.readAll();
        if (file.error() != QFileDevice::NoError) {
            return detail::rpcFailure(QStringLiteral("FILE"), file.errorString());
        }
        const QByteArray boundary =
            "----NodeToolTimeline" + QUuid::createUuid().toByteArray(QUuid::Id128);
        QString filename = QFileInfo(filePath).fileName();
        filename.replace(QLatin1Char('\\'), QStringLiteral("\\\\"));
        filename.replace(QLatin1Char('"'), QStringLiteral("\\\""));
        filename.replace(QLatin1Char('\r'), QStringLiteral(""));
        filename.replace(QLatin1Char('\n'), QStringLiteral(""));

        const QByteArray fieldsJson = QJsonDocument(json).toJson(QJsonDocument::Compact);
        QByteArray payload;
        payload.reserve(fieldsJson.size() + fileBytes.size() + 512);
        payload.append("--").append(boundary).append("\r\n");
        payload.append("Content-Disposition: form-data; name=\"json\"\r\n\r\n");
        payload.append(fieldsJson).append("\r\n");
        payload.append("--").append(boundary).append("\r\n");
        payload.append("Content-Disposition: form-data; name=\"file\"; filename=\"")
            .append(filename.toUtf8())
            .append("\"\r\n");
        if (!contentType.isEmpty()) {
            payload.append("Content-Type: ").append(contentType.toUtf8()).append("\r\n");
        }
        payload.append("\r\n");
        payload.append(fileBytes).append("\r\n");
        payload.append("--").append(boundary).append("--\r\n");

        return sendRawPost(endpoint, payload,
                           std::string("multipart/form-data; boundary=") + boundary.toStdString(), stop);
    }

    RpcHttpResponse download(const QString& urlOrPath, QIODevice& out,
                             const std::function<void(qint64, qint64)>& onProgress = {},
                             std::stop_token stop = {}) {
        RpcHttpResponse resp;
        if (cancelled() || stop.stop_requested()) {
            resp.networkError = QStringLiteral("Cancelled");
            resp.networkErrorCode = QStringLiteral("CANCELLED");
            return resp;
        }
        detail::ThreadStopBridge bridge(std::move(stop));
        auto sessionRes = ensureSession();
        if (!sessionRes) {
            resp.networkError = QString::fromStdString(sessionRes.error().message);
            resp.networkErrorCode = detail::errcToCode(sessionRes.error().code);
            return resp;
        }
        auto session = sessionRes.value();
        const QUrl target = resolve(urlOrPath);

        QString effectiveToken = m_token;
        if (m_authorizer) {
            const auto auth = m_authorizer(bridge.token());
            if (auth.signedOut && auth.signedOut()) {
                resp.networkError = QStringLiteral("Account signed out");
                resp.networkErrorCode = QStringLiteral("UNAUTHORIZED");
                return resp;
            }
            if (!auth.token.isEmpty()) {
                effectiveToken = auth.token;
            }
        }

        nodetool::net::Request req;
        req.method = "GET";
        req.url = target.toEncoded().toStdString();
        req.priority = nodetool::Priority::Interactive;
        req.egress = session->egressPolicy();
        req.headers.push_back({"X-Nodetool-Client", kSessionClientHeader});
        if (isServerOrigin(target) && !effectiveToken.isEmpty()) {
            req.headers.push_back({"Authorization", "Bearer " + effectiveToken.toStdString()});
        }
        if (m_deadlineMs > 0) {
            req.timeout = std::chrono::milliseconds(m_deadlineMs);
        }

        auto stream = session->client()->openStream(std::move(req), {}, bridge.token());
        auto headRes = stream.waitHeaders(bridge.token());
        if (!headRes) {
            resp.networkError = QString::fromStdString(headRes.error().message);
            resp.networkErrorCode = detail::errcToCode(headRes.error().code);
            return resp;
        }
        const auto& head = headRes.value();
        resp.status = head.status;
        qint64 totalBytes = -1;
        for (const auto& [k, v] : head.lowerHeaders()) {
            const QByteArray key = QByteArray::fromStdString(k);
            const QByteArray val = QByteArray::fromStdString(v);
            resp.headers.insert(key, val);
            if (key == "content-length") {
                bool okLen = false;
                const qint64 len = QString::fromLatin1(val).toLongLong(&okLen);
                if (okLen && len >= 0) {
                    totalBytes = len;
                }
            }
        }

        const bool is2xx = (resp.status >= 200 && resp.status < 300);
        qint64 receivedBytes = 0;
        constexpr qint64 kMaxErr = 65536;
        for (;;) {
            if (cancelled() || bridge.token().stop_requested()) {
                stream.cancel();
                resp.networkError = QStringLiteral("Cancelled");
                resp.networkErrorCode = QStringLiteral("CANCELLED");
                return resp;
            }
            auto chunkRes = stream.read(bridge.token());
            if (!chunkRes) {
                resp.networkError = QString::fromStdString(chunkRes.error().message);
                resp.networkErrorCode = detail::errcToCode(chunkRes.error().code);
                return resp;
            }
            const auto view = chunkRes.value().view();
            if (view.empty()) {
                break;
            }
            const auto* data = reinterpret_cast<const char*>(view.data());
            const auto size = static_cast<qint64>(view.size());
            if (!is2xx) {
                if (resp.body.size() < kMaxErr) {
                    const qint64 take = std::min<qint64>(size, kMaxErr - resp.body.size());
                    resp.body.append(data, static_cast<qsizetype>(take));
                }
                continue;
            }
            if (out.write(data, size) != size) {
                stream.cancel();
                resp.networkError = QStringLiteral("Failed writing download output");
                resp.networkErrorCode = QStringLiteral("IO");
                return resp;
            }
            receivedBytes += size;
            if (onProgress) {
                onProgress(receivedBytes, totalBytes);
            }
        }
        return resp;
    }

    RpcResult getTimeline(const QString& id, std::stop_token stop = {}) {
        return query(QStringLiteral("timeline.get"), {{QStringLiteral("id"), id}}, stop);
    }

    RpcResult listTimelines(const QString& projectId = QString(), std::stop_token stop = {}) {
        QJsonObject input;
        if (!projectId.isEmpty()) {
            input.insert(QStringLiteral("project_id"), projectId);
        }
        return query(QStringLiteral("timeline.list"), input, stop);
    }

    RpcResult getAsset(const QString& id, std::stop_token stop = {}) {
        return query(QStringLiteral("assets.get"), {{QStringLiteral("id"), id}}, stop);
    }

private:
    void resetOwnedSession() {
        if (m_ownsSession && m_session) {
            (void)m_session->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
            m_session.reset();
        }
    }

    nodetool::Result<std::shared_ptr<nodetool::session::ServerSession>> ensureSession() {
        if (m_session) {
            return m_session;
        }
        nodetool::session::SessionOptions opts;
        opts.baseUrl = m_base.toEncoded().toStdString();
        opts.token = m_token.toStdString();
        opts.expectedInstance = m_expectedInstance.toStdString();
        opts.streamInactivityTimeout = std::chrono::milliseconds(m_timeoutMs);
        if (m_authorizer) {
            const auto initialAuth = m_authorizer({});
            opts.accountKey = !initialAuth.accountKey.isEmpty() ? initialAuth.accountKey.toStdString()
                                                                : userKey().toStdString();
            auto authFn = m_authorizer;
            opts.authorizer = [authFn](std::stop_token st) -> nodetool::Result<nodetool::session::Authorization> {
                const auto a = authFn(st);
                nodetool::session::Authorization out;
                out.token = a.token.toStdString();
                out.signedOut = a.signedOut;
                return out;
            };
        }
        auto created = nodetool::session::ServerSession::create(std::move(opts));
        if (!created) {
            return created.error();
        }
        m_session = std::move(created).value();
        m_ownsSession = true;
        return m_session;
    }

    RpcResult callTrpcSync(const QString& procedure, const QJsonObject& input, bool mutation, std::stop_token stop) {
        if (cancelled() || stop.stop_requested()) {
            return detail::rpcFailure(QStringLiteral("CANCELLED"), QStringLiteral("Request cancelled"));
        }
        detail::ThreadStopBridge bridge(std::move(stop));
        auto sessionRes = ensureSession();
        if (!sessionRes) {
            return detail::rpcFromError(sessionRes.error());
        }
        const QByteArray compact = QJsonDocument(input).toJson(QJsonDocument::Compact);
        auto op = sessionRes.value()->callTrpc(
            procedure.toStdString(),
            std::string(compact.constData(), static_cast<std::size_t>(compact.size())),
            mutation, nodetool::Priority::Interactive, bridge.token());
        auto res = std::move(op).wait(bridge.token());
        if (!res) {
            return detail::rpcFromError(res.error());
        }
        return detail::parseTrpcDataString(res.value());
    }

    RpcResult sendJsonPost(const QString& endpoint, const QByteArray& body, std::stop_token stop) {
        return sendRawPost(endpoint, body, "application/json", stop);
    }

    RpcResult sendRawPost(const QString& endpoint, const QByteArray& body, const std::string& contentType,
                          std::stop_token stop) {
        if (cancelled() || stop.stop_requested()) {
            return detail::rpcFailure(QStringLiteral("CANCELLED"), QStringLiteral("Request cancelled"));
        }
        detail::ThreadStopBridge bridge(std::move(stop));
        auto sessionRes = ensureSession();
        if (!sessionRes) {
            return detail::rpcFromError(sessionRes.error());
        }
        auto session = sessionRes.value();

        nodetool::session::Request req;
        req.url = resolve(endpoint).toEncoded().toStdString();
        req.post = true;
        req.body.assign(body.constData(), static_cast<std::size_t>(body.size()));
        req.headers["Content-Type"] = contentType;
        req.headers["X-Nodetool-Client"] = kSessionClientHeader;
        QString effectiveToken = m_token;
        if (m_authorizer) {
            const auto auth = m_authorizer(bridge.token());
            if (auth.signedOut && auth.signedOut()) {
                return detail::rpcFailure(QStringLiteral("UNAUTHORIZED"), QStringLiteral("Account signed out"));
            }
            if (!auth.token.isEmpty()) {
                effectiveToken = auth.token;
            }
        }
        if (!effectiveToken.isEmpty()) {
            req.headers["Authorization"] = "Bearer " + effectiveToken.toStdString();
        }

        const int effectiveTimeout = (m_deadlineMs > 0) ? m_deadlineMs : m_timeoutMs;
        if (!m_expectedInstance.isEmpty()) {
            auto pinned = session->pinnedRequest(req, effectiveTimeout, bridge.token());
            if (!pinned) {
                return detail::rpcFromError(pinned.error());
            }
            return detail::parsePlainJsonHttp(pinned.value());
        }

        // Thread-safe: mu guards done and result across the waiting caller and transport callback.
        struct SendState {
            std::mutex mu;
            std::condition_variable cv;
            bool done = false;
            nodetool::Result<nodetool::session::Response> result{
                nodetool::Error{nodetool::Errc::Internal, "request incomplete", {}}};
        };
        // Shared between the waiting caller thread and ServerSession transport completion callback.
        auto st = std::make_shared<SendState>();
        session->transport().send(
            std::move(req),
            [st](nodetool::Result<nodetool::session::Response> res) {
                {
                    std::lock_guard lock(st->mu);
                    st->result = std::move(res);
                    st->done = true;
                }
                st->cv.notify_all();
            },
            bridge.token());
        {
            std::unique_lock lock(st->mu);
            st->cv.wait(lock, [&] { return st->done; });
        }
        if (!st->result) {
            return detail::rpcFromError(st->result.error());
        }
        return detail::parsePlainJsonHttp(st->result.value());
    }

    QUrl m_base;
    QString m_token;
    int m_timeoutMs = 30000;
    QString m_expectedInstance;
    int m_deadlineMs = -1;
    RpcAuthorizer m_authorizer;
    // Shared because ServerSession::create returns std::shared_ptr and callers may borrow
    // an active TimelineHost's session.
    std::shared_ptr<nodetool::session::ServerSession> m_session;
    bool m_ownsSession = false;
};

}  // namespace nt::server
