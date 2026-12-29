#pragma once

// Session-backed tRPC and HTTP helper for native/timeline controllers.
// Uses nodetool::session::ServerSession (callTrpc, pinnedRequest, and Transport::send)
// without Qt networking or nested Qt event loops.
//
// Thread affinity: construct one SessionRpcClient per worker call or borrow an
// active std::shared_ptr<nodetool::session::ServerSession>. Never call
// blocking methods on the Qt GUI thread.

#include "server/CacheRoot.h"
#include "qt-json/DocumentJson.h"

#include <nodetool/core/result.h>
#include <nodetool/net/client.h>
#include <nodetool/session/identity.h>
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
#include <cctype>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <functional>
#include <limits>
#include <map>
#include <memory>
#include <mutex>
#include <random>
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
    QByteArray documentJson = {};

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
        case nodetool::Errc::SidecarFailed:
            return QStringLiteral("SERVICE_UNAVAILABLE");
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

inline RpcResult parseErrorJsonHttp(const nodetool::session::Response& response) {
    const QByteArray raw(response.body.data(), static_cast<qsizetype>(response.body.size()));
    QJsonParseError parseErr{};
    const QJsonDocument doc = QJsonDocument::fromJson(raw, &parseErr);
    QString code = QStringLiteral("HTTP_%1").arg(response.status);
    QString apiCode;
    QString message = QString::fromUtf8(raw.left(512)).trimmed();
    if (parseErr.error == QJsonParseError::NoError && doc.isObject()) {
        const QJsonObject obj = doc.object();
        if (obj.value(QStringLiteral("error")).isObject()) {
            const QJsonObject errObj = obj.value(QStringLiteral("error")).toObject();
            const QJsonObject dataObj = errObj.value(QStringLiteral("data")).toObject();
            if (!dataObj.value(QStringLiteral("code")).toString().isEmpty()) {
                code = dataObj.value(QStringLiteral("code")).toString();
            }
            if (!dataObj.value(QStringLiteral("apiCode")).toString().isEmpty()) {
                apiCode = dataObj.value(QStringLiteral("apiCode")).toString();
            }
            // Preserve explicit empty error.message on structured tRPC error envelopes
            // so callers can apply their own fallback copy.
            if (errObj.contains(QStringLiteral("message"))) {
                message = errObj.value(QStringLiteral("message")).toString();
                return rpcFailure(code, message, response.status, apiCode);
            }
            message.clear();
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

inline RpcResult parsePlainJsonHttp(const nodetool::session::Response& response) {
    const QByteArray raw(response.body.data(), static_cast<qsizetype>(response.body.size()));
    QJsonParseError parseErr{};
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
    return parseErrorJsonHttp(response);
}

inline RpcResult documentResult(QJsonValue data, QByteArrayView bytes, std::initializer_list<std::string_view> path) {
    auto resource = data.toObject();
    if (!resource.value(u"document").isObject()) { return RpcResult{std::move(data), {}}; }
    QJsonValue projection;
    auto document = nt::qtjson::jsonAt(bytes, path, &projection);
    if (document.isEmpty()) { return rpcFailure("INVALID_JSON", "Invalid document data."); }
    resource.insert("document", projection);
    return RpcResult{resource, {}, std::move(document)};
}

inline RpcResult parseTrpcDataString(const std::string& jsonText) {
    if (jsonText.empty()) {
        return {};
    }
    const QByteArray wrapped = "{\"v\":" + QByteArray(jsonText.data(), static_cast<qsizetype>(jsonText.size())) + "}";
    QJsonParseError parseErr{};
    const QJsonDocument doc = QJsonDocument::fromJson(wrapped, &parseErr);
    if (parseErr.error != QJsonParseError::NoError || !doc.isObject()) {
        return rpcFailure(QStringLiteral("INVALID_JSON"), parseErr.errorString());
    }
    return documentResult(doc.object().value(QStringLiteral("v")), wrapped, {"v", "document"});
}

inline RpcResult parseTrpcHttpResponse(const nodetool::session::Response& response) {
    const QByteArray raw(response.body.data(), static_cast<qsizetype>(response.body.size()));
    QJsonParseError parseErr{};
    const QJsonDocument doc = QJsonDocument::fromJson(raw, &parseErr);
    if (parseErr.error == QJsonParseError::NoError && doc.isObject()) {
        const QJsonObject obj = doc.object();
        if (obj.contains(QStringLiteral("error"))) {
            return parseErrorJsonHttp(response);
        }
        if (response.status == 200) {
            const QJsonValue resVal = obj.value(QStringLiteral("result"));
            if (resVal.isObject() && resVal.toObject().contains(QStringLiteral("data"))) {
                return documentResult(resVal.toObject().value(QStringLiteral("data")), raw, {"result", "data", "document"});
            }
            return rpcFailure(QStringLiteral("INVALID_JSON"), QStringLiteral("missing tRPC result.data"), 200);
        }
    }
    if (response.status == 200) {
        return rpcFailure(QStringLiteral("INVALID_JSON"),
                          parseErr.error != QJsonParseError::NoError ? parseErr.errorString()
                                                                     : QStringLiteral("invalid tRPC response"),
                          200);
    }
    return parseErrorJsonHttp(response);
}

inline std::int64_t steadyNowMs() noexcept {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
               std::chrono::steady_clock::now().time_since_epoch())
        .count();
}

inline void touchActivity(const std::shared_ptr<std::atomic<std::int64_t>>& activity) noexcept {
    if (activity) {
        activity->store(steadyNowMs(), std::memory_order_release);
    }
}

inline std::string toLowerAscii(std::string_view text) {
    std::string out(text);
    std::ranges::transform(out, out.begin(), [](unsigned char ch) { return static_cast<char>(std::tolower(ch)); });
    return out;
}

inline std::string_view trimAscii(std::string_view text) noexcept {
    while (!text.empty() &&
           (text.front() == ' ' || text.front() == '\t' || text.front() == '\r' || text.front() == '\n')) {
        text.remove_prefix(1);
    }
    while (!text.empty() &&
           (text.back() == ' ' || text.back() == '\t' || text.back() == '\r' || text.back() == '\n')) {
        text.remove_suffix(1);
    }
    return text;
}

inline bool headerContainsClose(std::string_view value) {
    while (!value.empty()) {
        const auto comma = value.find(',');
        const auto part = trimAscii(value.substr(0, comma));
        if (toLowerAscii(part) == "close") {
            return true;
        }
        if (comma == std::string_view::npos) {
            break;
        }
        value.remove_prefix(comma + 1);
    }
    return false;
}

inline bool constantTimeEquals(std::string_view expected, std::string_view actual) noexcept {
    unsigned int diff = static_cast<unsigned int>(expected.size() ^ actual.size());
    for (std::size_t i = 0; i < expected.size(); ++i) {
        const unsigned int lhs = static_cast<unsigned char>(expected[i]);
        const unsigned int rhs = static_cast<unsigned char>(i < actual.size() ? actual[i] : 0);
        diff |= (lhs ^ rhs);
    }
    return diff == 0;
}

inline std::string randomChallengeHex() {
    std::random_device rd;
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out;
    out.reserve(64);
    for (int i = 0; i < 8; ++i) {
        const std::uint32_t word = rd();
        for (int shift = 28; shift >= 0; shift -= 4) {
            out.push_back(kHex[(word >> static_cast<unsigned>(shift)) & 0xfU]);
        }
    }
    return out;
}

inline bool isThreadInterrupted() {
    auto* thread = QThread::currentThread();
    return thread != nullptr && thread->isInterruptionRequested();
}

struct StopTimeouts {
    int inactivityMs = 0;
    int deadlineMs = 0;
};

// Worker-thread RAII bridge forwarding QThread::isInterruptionRequested(), an
// optional external std::stop_token, inactivity/stall timeouts, and total
// elapsed deadlines into a single std::stop_source.
class ThreadStopBridge final {
public:
    explicit ThreadStopBridge(std::stop_token external, StopTimeouts timeouts = {})
        : m_startMs(steadyNowMs()),
          m_lastActivityMs(std::make_shared<std::atomic<std::int64_t>>(m_startMs)),
          m_externalCallback(std::move(external), [this] { m_stop.request_stop(); }) {
        const QPointer<QThread> caller(QThread::currentThread());
        if (m_stop.stop_requested() || (caller && caller->isInterruptionRequested())) {
            m_stop.request_stop();
            return;
        }
        // Shared with the monitor thread and net worker callbacks so activity updates never dangle.
        auto activity = m_lastActivityMs;
        const std::int64_t startMs = m_startMs;
        const int inactivityTimeoutMs = timeouts.inactivityMs;
        const int deadlineMs = timeouts.deadlineMs;
        m_monitor = std::jthread([this, caller, activity = std::move(activity), startMs, inactivityTimeoutMs,
                                  deadlineMs](std::stop_token monitorStop) {
            std::mutex mu;
            std::condition_variable_any wake;
            std::unique_lock lock(mu);
            while (!monitorStop.stop_requested() && !m_stop.stop_requested()) {
                if (caller && caller->isInterruptionRequested()) {
                    m_stop.request_stop();
                    break;
                }
                const std::int64_t nowMs = steadyNowMs();
                if (deadlineMs > 0 && (nowMs - startMs) >= deadlineMs) {
                    m_timedOut.store(true, std::memory_order_release);
                    m_stop.request_stop();
                    break;
                }
                if (inactivityTimeoutMs > 0 &&
                    (nowMs - activity->load(std::memory_order_acquire)) >= inactivityTimeoutMs) {
                    m_timedOut.store(true, std::memory_order_release);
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
    void noteActivity() const noexcept { touchActivity(m_lastActivityMs); }
    const std::shared_ptr<std::atomic<std::int64_t>>& activityClock() const noexcept { return m_lastActivityMs; }
    bool timedOut() const noexcept { return m_timedOut.load(std::memory_order_acquire); }

private:
    std::int64_t m_startMs = 0;
    // Shared with worker/network callbacks so activity timestamps remain valid during async teardown.
    std::shared_ptr<std::atomic<std::int64_t>> m_lastActivityMs;
    std::atomic<bool> m_timedOut{false};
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
    void setMaxDownloadBytes(std::uint64_t bytes) { m_maxDownloadBytes = bytes; }
    std::uint64_t maxDownloadBytes() const noexcept { return m_maxDownloadBytes; }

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
        if (calls.empty()) {
            return results;
        }
        if (cancelled() || stop.stop_requested()) {
            for (std::size_t i = 0; i < calls.size(); ++i) {
                results.push_back(detail::rpcFailure(QStringLiteral("CANCELLED"), QStringLiteral("Request cancelled")));
            }
            return results;
        }
        detail::ThreadStopBridge bridge(std::move(stop), {.inactivityMs = m_timeoutMs, .deadlineMs = m_deadlineMs});
        auto sessionRes = ensureSession();
        if (!sessionRes) {
            for (std::size_t i = 0; i < calls.size(); ++i) {
                results.push_back(detail::rpcFromError(sessionRes.error()));
            }
            return results;
        }
        auto session = sessionRes.value();
        if (auto client = session->client()) {
            QString effectiveToken;
            if (auto authErr = resolveAuthToken(session, bridge.token(), effectiveToken)) {
                for (std::size_t i = 0; i < calls.size(); ++i) {
                    results.push_back(*authErr);
                }
                return results;
            }
            if (m_expectedInstance.isEmpty()) {
                struct PendingQuery {
                    std::shared_ptr<StreamBodyCollector> collector;
                    nodetool::Op<nodetool::net::ResponseHead> op;
                };
                std::vector<PendingQuery> pending;
                pending.reserve(calls.size());
                for (const auto& [proc, input] : calls) {
                    const QByteArray compact = QJsonDocument(input).toJson(QJsonDocument::Compact);
                    const std::string compactStr(compact.constData(), static_cast<std::size_t>(compact.size()));
                    nodetool::net::Request req;
                    req.method = "GET";
                    req.url = nodetool::session::trpcQueryUrl(session->baseUrl(), proc.toStdString(), compactStr);
                    req.priority = nodetool::Priority::Interactive;
                    req.maxRedirects = 0;
                    req.maxResponseBytes = std::uint64_t{64} << 20U;
                    req.egress = session->egressPolicy();
                    req.headers.push_back({"Accept-Encoding", "identity"});
                    req.headers.push_back({"X-Nodetool-Client", kSessionClientHeader});
                    if (!effectiveToken.isEmpty()) {
                        req.headers.push_back({"Authorization", "Bearer " + effectiveToken.toStdString()});
                    }
                    applyTimeouts(req);
                    // Shared between the net worker streaming callbacks and this caller reading the body after wait().
                    auto collector = std::make_shared<StreamBodyCollector>(req.maxResponseBytes);
                    auto handlers = makeStreamHandlers(collector, bridge.activityClock());
                    pending.push_back({collector, client->stream(std::move(req), std::move(handlers), bridge.token())});
                }
                for (auto& item : pending) {
                    auto headRes = std::move(item.op).wait(bridge.token());
                    if (!headRes) {
                        if (bridge.timedOut()) {
                            results.push_back(detail::rpcFailure(QStringLiteral("TIMEOUT"),
                                                                 QStringLiteral("Request timed out")));
                        } else {
                            results.push_back(detail::rpcFromError(headRes.error()));
                        }
                        continue;
                    }
                    nodetool::session::Response resp;
                    resp.status = headRes.value().status;
                    resp.headers = headRes.value().lowerHeaders();
                    resp.framed = headRes.value().framed;
                    resp.body = item.collector->takeBody();
                    results.push_back(detail::parseTrpcHttpResponse(resp));
                }
                return results;
            }
            for (const auto& [proc, input] : calls) {
                results.push_back(callTrpcWithSession(session, proc, input, false, bridge));
            }
            return results;
        }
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
                if (bridge.timedOut()) {
                    results.push_back(
                        detail::rpcFailure(QStringLiteral("TIMEOUT"), QStringLiteral("Request timed out")));
                } else {
                    results.push_back(detail::rpcFromError(r.error()));
                }
            } else {
                results.push_back(detail::parseTrpcDataString(r.value()));
            }
        }
        return results;
    }

    RpcResult mutate(const QString& procedure, const QJsonObject& input, std::stop_token stop = {}) {
        return callTrpcSync(procedure, input, true, stop);
    }

    RpcResult mutateJson(const QString& procedure, const QByteArray& encoded, std::stop_token stop = {}) {
        if (encoded.isEmpty()) { return detail::rpcFailure("INVALID_JSON", "Could not encode the document."); }
        return callTrpcSync(procedure, {}, true, stop, encoded);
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
        if (cancelled() || stop.stop_requested()) {
            return detail::rpcFailure(QStringLiteral("CANCELLED"), QStringLiteral("Request cancelled"));
        }
        std::error_code fsErr;
        const auto fsPath = std::filesystem::path(filePath.toStdString());
        if (!std::filesystem::is_regular_file(fsPath, fsErr) || fsErr) {
            return detail::rpcFailure(QStringLiteral("FILE"),
                                      QStringLiteral("Upload source is not a regular file."));
        }
        auto file = std::make_unique<QFile>(filePath);
        if (!file->open(QIODevice::ReadOnly)) {
            return detail::rpcFailure(QStringLiteral("FILE"), file->errorString());
        }
        const qint64 rawFileSize = file->size();
        if (rawFileSize < 0) {
            return detail::rpcFailure(QStringLiteral("FILE"), QStringLiteral("Could not determine upload file size."));
        }
        const auto fileSize = static_cast<std::uint64_t>(rawFileSize);

        const QByteArray boundary =
            "----NodeToolTimeline" + QUuid::createUuid().toByteArray(QUuid::Id128);
        QString filename = QFileInfo(filePath).fileName();
        filename.replace(QLatin1Char('\\'), QStringLiteral("\\\\"));
        filename.replace(QLatin1Char('"'), QStringLiteral("\\\""));
        filename.replace(QLatin1Char('\r'), QStringLiteral(""));
        filename.replace(QLatin1Char('\n'), QStringLiteral(""));

        const QByteArray fieldsJson = QJsonDocument(json).toJson(QJsonDocument::Compact);
        QByteArray prefixBytes;
        prefixBytes.reserve(fieldsJson.size() + 512);
        prefixBytes.append("--").append(boundary).append("\r\n");
        prefixBytes.append("Content-Disposition: form-data; name=\"json\"\r\n\r\n");
        prefixBytes.append(fieldsJson).append("\r\n");
        prefixBytes.append("--").append(boundary).append("\r\n");
        prefixBytes.append("Content-Disposition: form-data; name=\"file\"; filename=\"")
            .append(filename.toUtf8())
            .append("\"\r\n");
        if (!contentType.isEmpty()) {
            prefixBytes.append("Content-Type: ").append(contentType.toUtf8()).append("\r\n");
        }
        prefixBytes.append("\r\n");

        QByteArray suffixBytes;
        suffixBytes.append("\r\n--").append(boundary).append("--\r\n");

        const std::uint64_t totalLength =
            static_cast<std::uint64_t>(prefixBytes.size()) + fileSize +
            static_cast<std::uint64_t>(suffixBytes.size());

        detail::ThreadStopBridge bridge(std::move(stop), {.inactivityMs = m_timeoutMs, .deadlineMs = m_deadlineMs});
        auto sessionRes = ensureSession();
        if (!sessionRes) {
            return detail::rpcFromError(sessionRes.error());
        }
        auto session = sessionRes.value();
        auto client = session->client();
        if (!client) {
            return detail::rpcFailure(QStringLiteral("INTERNAL_SERVER_ERROR"),
                                      QStringLiteral("Session has no HTTP client for streaming upload."));
        }

        QString effectiveToken;
        if (auto authErr = resolveAuthToken(session, bridge.token(), effectiveToken)) {
            return *authErr;
        }

        // Shared between the copyable net::BodyReader callback (runs on net::Client worker thread)
        // and this caller (reads ioError after transfer completion).
        struct UploadStreamState {
            std::string prefix;
            std::unique_ptr<QFile> file;
            std::string suffix;
            std::uint64_t fileSize = 0;
            std::uint64_t fileRead = 0;
            std::size_t prefixPos = 0;
            std::size_t suffixPos = 0;
            std::shared_ptr<std::atomic<std::int64_t>> activity;
            std::mutex errMu;
            bool ioError = false;
            QString ioErrorMsg;
        };
        auto streamState = std::make_shared<UploadStreamState>();
        streamState->prefix.assign(prefixBytes.constData(), static_cast<std::size_t>(prefixBytes.size()));
        streamState->file = std::move(file);
        streamState->suffix.assign(suffixBytes.constData(), static_cast<std::size_t>(suffixBytes.size()));
        streamState->fileSize = fileSize;
        streamState->activity = bridge.activityClock();

        nodetool::net::Request req;
        req.method = "POST";
        req.url = resolve(endpoint).toEncoded().toStdString();
        req.priority = nodetool::Priority::Interactive;
        req.maxRedirects = 0;
        req.maxResponseBytes = std::uint64_t{64} << 20U;
        req.egress = session->egressPolicy();
        req.contentLength = totalLength;
        req.headers.push_back({"Content-Type", std::string("multipart/form-data; boundary=") + boundary.toStdString()});
        req.headers.push_back({"X-Nodetool-Client", kSessionClientHeader});
        if (!effectiveToken.isEmpty()) {
            req.headers.push_back({"Authorization", "Bearer " + effectiveToken.toStdString()});
        }
        applyTimeouts(req);
        req.bodyReader = [state = streamState](std::span<std::byte> out,
                                               nodetool::net::StreamControl) -> nodetool::net::BodyReadResult {
            constexpr std::size_t kUploadChunkCap = std::size_t{64} * 1024U;
            const std::size_t limit = std::min(out.size(), kUploadChunkCap);
            std::size_t written = 0;
            auto* dst = reinterpret_cast<char*>(out.data());

            if (written < limit && state->prefixPos < state->prefix.size()) {
                const std::size_t take = std::min(limit - written, state->prefix.size() - state->prefixPos);
                std::copy_n(state->prefix.data() + state->prefixPos, take, dst + written);
                state->prefixPos += take;
                written += take;
            }
            if (written < limit && state->fileRead < state->fileSize) {
                const auto remainingFile = state->fileSize - state->fileRead;
                const std::size_t want =
                    static_cast<std::size_t>(std::min<std::uint64_t>(limit - written, remainingFile));
                const qint64 n = state->file ? state->file->read(dst + written, static_cast<qint64>(want)) : -1;
                if (n <= 0 || !state->file || state->file->error() != QFileDevice::NoError) {
                    {
                        std::lock_guard lock(state->errMu);
                        state->ioError = true;
                        state->ioErrorMsg = (state->file && !state->file->errorString().isEmpty())
                                                ? state->file->errorString()
                                                : QStringLiteral("Unexpected end of upload file.");
                    }
                    if (state->file) {
                        state->file->close();
                    }
                    return {.bytes = 0, .eof = false, .pause = false, .abort = true};
                }
                state->fileRead += static_cast<std::uint64_t>(n);
                written += static_cast<std::size_t>(n);
            }
            if (written < limit && state->prefixPos == state->prefix.size() && state->fileRead == state->fileSize &&
                state->suffixPos < state->suffix.size()) {
                const std::size_t take = std::min(limit - written, state->suffix.size() - state->suffixPos);
                std::copy_n(state->suffix.data() + state->suffixPos, take, dst + written);
                state->suffixPos += take;
                written += take;
            }

            if (written > 0) {
                detail::touchActivity(state->activity);
            }
            const bool done = (state->prefixPos == state->prefix.size() && state->fileRead == state->fileSize &&
                               state->suffixPos == state->suffix.size());
            if (done && state->file && state->file->isOpen()) {
                state->file->close();
            }
            return {.bytes = written, .eof = done, .pause = false, .abort = false};
        };

        auto res = executeNetRequest(session, std::move(req), bridge);
        if (!res) {
            if (bridge.timedOut()) {
                return detail::rpcFailure(QStringLiteral("TIMEOUT"), QStringLiteral("Request timed out"));
            }
            {
                std::lock_guard lock(streamState->errMu);
                if (streamState->ioError) {
                    return detail::rpcFailure(QStringLiteral("FILE"), streamState->ioErrorMsg);
                }
            }
            return detail::rpcFromError(res.error());
        }
        return detail::parsePlainJsonHttp(res.value());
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
        detail::ThreadStopBridge bridge(std::move(stop), {.inactivityMs = m_timeoutMs, .deadlineMs = m_deadlineMs});
        auto sessionRes = ensureSession();
        if (!sessionRes) {
            resp.networkError = QString::fromStdString(sessionRes.error().message);
            resp.networkErrorCode = detail::errcToCode(sessionRes.error().code);
            return resp;
        }
        auto session = sessionRes.value();
        const QUrl target = resolve(urlOrPath);

        QString effectiveToken;
        if (auto authErr = resolveAuthToken(session, bridge.token(), effectiveToken)) {
            resp.networkError = authErr->error.message;
            resp.networkErrorCode = authErr->error.code;
            return resp;
        }

        nodetool::net::Request req;
        req.method = "GET";
        req.url = target.toEncoded().toStdString();
        req.priority = nodetool::Priority::Interactive;
        req.egress = session->egressPolicy();
        // Bulk downloads stream directly to `out` in bounded chunks, so lift the default 512 MiB cap.
        req.maxResponseBytes = m_maxDownloadBytes;
        req.headers.push_back({"X-Nodetool-Client", kSessionClientHeader});
        if (isServerOrigin(target) && !effectiveToken.isEmpty()) {
            req.headers.push_back({"Authorization", "Bearer " + effectiveToken.toStdString()});
        }
        applyTimeouts(req);

        bridge.noteActivity();
        auto stream = session->client()->openStream(std::move(req), {}, bridge.token());
        auto headRes = stream.waitHeaders(bridge.token());
        if (!headRes) {
            if (bridge.timedOut()) {
                resp.networkError = QStringLiteral("Request timed out");
                resp.networkErrorCode = QStringLiteral("TIMEOUT");
                return resp;
            }
            resp.networkError = QString::fromStdString(headRes.error().message);
            resp.networkErrorCode = detail::errcToCode(headRes.error().code);
            return resp;
        }
        bridge.noteActivity();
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
            if (bridge.timedOut()) {
                stream.cancel();
                resp.networkError = QStringLiteral("Request timed out");
                resp.networkErrorCode = QStringLiteral("TIMEOUT");
                return resp;
            }
            if (cancelled() || bridge.token().stop_requested()) {
                stream.cancel();
                resp.networkError = QStringLiteral("Cancelled");
                resp.networkErrorCode = QStringLiteral("CANCELLED");
                return resp;
            }
            auto chunkRes = stream.read(bridge.token());
            if (!chunkRes) {
                if (bridge.timedOut()) {
                    resp.networkError = QStringLiteral("Request timed out");
                    resp.networkErrorCode = QStringLiteral("TIMEOUT");
                    return resp;
                }
                resp.networkError = QString::fromStdString(chunkRes.error().message);
                resp.networkErrorCode = detail::errcToCode(chunkRes.error().code);
                return resp;
            }
            const auto view = chunkRes.value().view();
            if (view.empty()) {
                break;
            }
            bridge.noteActivity();
            const auto* data = reinterpret_cast<const char*>(view.data());
            const auto size = static_cast<qint64>(view.size());
            if (!is2xx) {
                if (resp.body.size() < kMaxErr) {
                    const qint64 take = std::min<qint64>(size, kMaxErr - resp.body.size());
                    resp.body.append(data, static_cast<qsizetype>(take));
                }
                if (resp.body.size() >= kMaxErr) {
                    stream.cancel();
                    break;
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
    // Thread-safe response collector for net::Client::stream().
    struct StreamBodyCollector {
        explicit StreamBodyCollector(std::uint64_t limit) : maxBytes(limit) {}
        const std::uint64_t maxBytes;
        std::mutex mu;
        std::string body;  // guarded by mu

        bool append(std::span<const std::byte> data) {
            std::lock_guard lock(mu);
            if (data.size() > maxBytes || body.size() > maxBytes - data.size()) {
                return false;
            }
            body.append(reinterpret_cast<const char*>(data.data()), data.size());
            return true;
        }

        std::string takeBody() {
            std::lock_guard lock(mu);
            return std::move(body);
        }
    };

    static nodetool::net::StreamHandlers makeStreamHandlers(
        std::shared_ptr<StreamBodyCollector> collector,
        std::shared_ptr<std::atomic<std::int64_t>> activity) {
        nodetool::net::StreamHandlers handlers;
        handlers.onStart = [activity]() { detail::touchActivity(activity); };
        handlers.onHeaders = [activity](const nodetool::net::ResponseHead&) {
            detail::touchActivity(activity);
            return true;
        };
        handlers.onData = [collector = std::move(collector), activity](
                              std::span<const std::byte> chunk,
                              nodetool::net::StreamControl) -> nodetool::net::SinkAction {
            detail::touchActivity(activity);
            return collector->append(chunk) ? nodetool::net::SinkAction::Continue
                                            : nodetool::net::SinkAction::Abort;
        };
        return handlers;
    }

    void applyTimeouts(nodetool::net::Request& req) const {
        if (m_deadlineMs > 0) {
            req.timeout = std::chrono::milliseconds(m_deadlineMs);
            req.deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(m_deadlineMs);
        } else {
            // 0 disables libcurl's fixed overall timeout; ThreadStopBridge enforces m_timeoutMs inactivity.
            req.timeout = std::chrono::milliseconds(0);
            req.deadline.reset();
        }
    }

    std::optional<RpcResult> resolveAuthToken(const std::shared_ptr<nodetool::session::ServerSession>& session,
                                              std::stop_token stop,
                                              QString& outToken) const {
        if (session && (session->isRevoked() || session->checkSignedOut())) {
            return detail::rpcFailure(QStringLiteral("UNAUTHORIZED"), QStringLiteral("Account signed out"));
        }
        outToken = m_token;
        if (m_authorizer) {
            const auto auth = m_authorizer(stop);
            if (auth.signedOut && auth.signedOut()) {
                return detail::rpcFailure(QStringLiteral("UNAUTHORIZED"), QStringLiteral("Account signed out"));
            }
            if (!auth.token.isEmpty()) {
                outToken = auth.token;
            }
            return std::nullopt;
        }
        if (session && session->authorizer()) {
            auto authRes = session->authorizer()(stop);
            if (!authRes) {
                return detail::rpcFromError(authRes.error());
            }
            if (authRes.value().signedOut && authRes.value().signedOut()) {
                session->markRevoked();
                return detail::rpcFailure(QStringLiteral("UNAUTHORIZED"), QStringLiteral("Account signed out"));
            }
            if (!authRes.value().token.empty()) {
                outToken = QString::fromStdString(authRes.value().token);
            }
            return std::nullopt;
        }
        if (outToken.isEmpty() && session && !session->token().empty()) {
            outToken = QString::fromStdString(session->token());
        }
        return std::nullopt;
    }

    nodetool::Result<nodetool::session::Response> executeNetRequest(
        const std::shared_ptr<nodetool::session::ServerSession>& session,
        nodetool::net::Request req,
        const detail::ThreadStopBridge& bridge) const {
        auto client = session->client();
        auto activity = bridge.activityClock();
        bridge.noteActivity();

        if (!m_expectedInstance.isEmpty()) {
            const std::string challenge = detail::randomChallengeHex();
            const std::string expectedProof =
                nodetool::session::hmacSha256Hex(m_expectedInstance.toStdString(), challenge);
            const QUrl readyUrl = resolve(QStringLiteral("/ready"));

            nodetool::net::Request probe;
            probe.method = "GET";
            probe.url = readyUrl.toEncoded().toStdString() + "?challenge=" + challenge;
            probe.priority = req.priority;
            probe.credentialFreeProbe = true;
            probe.maxRedirects = 0;
            probe.maxResponseBytes = std::uint64_t{64} << 20U;
            probe.egress = req.egress;
            probe.headers.push_back({"X-Nodetool-Client", kSessionClientHeader});
            probe.headers.push_back({"x-nodetool-instance-nonce", challenge});
            if (req.deadline) {
                probe.deadline = *req.deadline;
            }
            if (req.timeout) {
                probe.timeout = *req.timeout;
            }

            // Shared because PinnedStepBuilder is std::function (must be copyable) and moves the follow-up request once.
            struct FollowUpBox {
                nodetool::net::Request request;
                std::string expectedProof;
                std::shared_ptr<std::atomic<std::int64_t>> activity;
            };
            auto box = std::make_shared<FollowUpBox>(FollowUpBox{std::move(req), expectedProof, activity});
            auto pinnedOp = client->pinnedExchange(
                std::move(probe),
                [box](const nodetool::net::Response& ready) -> nodetool::Result<nodetool::net::Request> {
                    detail::touchActivity(box->activity);
                    if (ready.head.status >= 300 && ready.head.status < 400) {
                        return nodetool::Error{nodetool::Errc::Offline, "refusing an identity redirect", {}, true};
                    }
                    std::size_t proofCount = 0;
                    std::string_view actualProof;
                    bool hasClose = false;
                    for (const auto& hdr : ready.head.headers) {
                        const std::string lower = detail::toLowerAscii(hdr.name);
                        if (lower == "x-nodetool-instance-proof") {
                            ++proofCount;
                            actualProof = detail::trimAscii(hdr.value);
                        } else if (lower == "connection" && detail::headerContainsClose(hdr.value)) {
                            hasClose = true;
                        }
                    }
                    if (proofCount != 1 || !detail::constantTimeEquals(box->expectedProof, actualProof) ||
                        ready.head.status < 200 || ready.head.status >= 300) {
                        return nodetool::Error{nodetool::Errc::WrongServer,
                                               "refusing request: not the expected server instance", {}};
                    }
                    if (!ready.head.framed) {
                        return nodetool::Error{nodetool::Errc::Offline, "identity answer has no HTTP framing", {}, true};
                    }
                    if (hasClose) {
                        return nodetool::Error{nodetool::Errc::Offline, "server connection closed before request", {}, true};
                    }
                    nodetool::net::Request step2 = std::move(box->request);
                    step2.maxRedirects = 0;
                    step2.headers.push_back({"Connection", "close"});
                    if (step2.deadline) {
                        const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(
                            *step2.deadline - std::chrono::steady_clock::now());
                        if (left.count() <= 0) {
                            return nodetool::Error{nodetool::Errc::Timeout, "server request timed out", {}, true};
                        }
                        step2.timeout = left;
                    }
                    return step2;
                },
                bridge.token());
            auto res = std::move(pinnedOp).wait(bridge.token());
            if (!res) {
                return res.error();
            }
            nodetool::session::Response out;
            out.status = res.value().head.status;
            out.headers = res.value().head.lowerHeaders();
            out.framed = res.value().head.framed;
            const auto view = res.value().body.view();
            if (!view.empty()) {
                out.body.assign(reinterpret_cast<const char*>(view.data()), view.size());
            }
            return out;
        }

        // Shared between net::Client streaming callbacks and this caller reading the collected body after wait().
        auto collector = std::make_shared<StreamBodyCollector>(req.maxResponseBytes);
        auto handlers = makeStreamHandlers(collector, activity);
        auto headRes = client->stream(std::move(req), std::move(handlers), bridge.token()).wait(bridge.token());
        if (!headRes) {
            return headRes.error();
        }
        nodetool::session::Response out;
        out.status = headRes.value().status;
        out.headers = headRes.value().lowerHeaders();
        out.framed = headRes.value().framed;
        out.body = collector->takeBody();
        return out;
    }

    RpcResult callTrpcWithSession(const std::shared_ptr<nodetool::session::ServerSession>& session,
                                  const QString& procedure, const QJsonObject& input, bool mutation,
                                  const detail::ThreadStopBridge& bridge, const QByteArray& encoded = {}) const {
        const QByteArray compact = encoded.isEmpty() ? QJsonDocument(input).toJson(QJsonDocument::Compact) : encoded;
        const std::string compactStr(compact.constData(), static_cast<std::size_t>(compact.size()));
        if (session->client()) {
            QString effectiveToken;
            if (auto authErr = resolveAuthToken(session, bridge.token(), effectiveToken)) {
                return *authErr;
            }
            nodetool::net::Request req;
            req.method = mutation ? "POST" : "GET";
            req.url = mutation ? nodetool::session::trpcMutationUrl(session->baseUrl(), procedure.toStdString())
                               : nodetool::session::trpcQueryUrl(session->baseUrl(), procedure.toStdString(), compactStr);
            req.priority = nodetool::Priority::Interactive;
            req.maxRedirects = 0;
            req.maxResponseBytes = std::uint64_t{64} << 20U;
            req.egress = session->egressPolicy();
            req.headers.push_back({"Accept-Encoding", "identity"});
            req.headers.push_back({"X-Nodetool-Client", kSessionClientHeader});
            if (mutation) {
                req.headers.push_back({"Content-Type", "application/json"});
                std::vector<std::byte> raw(compactStr.size());
                if (!raw.empty()) {
                    std::memcpy(raw.data(), compactStr.data(), raw.size());
                }
                req.body = nodetool::Bytes(std::move(raw));
            }
            if (!effectiveToken.isEmpty()) {
                req.headers.push_back({"Authorization", "Bearer " + effectiveToken.toStdString()});
            }
            applyTimeouts(req);
            auto res = executeNetRequest(session, std::move(req), bridge);
            if (!res) {
                if (bridge.timedOut()) {
                    return detail::rpcFailure(QStringLiteral("TIMEOUT"), QStringLiteral("Request timed out"));
                }
                return detail::rpcFromError(res.error());
            }
            return detail::parseTrpcHttpResponse(res.value());
        }

        auto op = session->callTrpc(procedure.toStdString(), compactStr, mutation, nodetool::Priority::Interactive,
                                    bridge.token());
        auto res = std::move(op).wait(bridge.token());
        if (!res) {
            if (bridge.timedOut()) {
                return detail::rpcFailure(QStringLiteral("TIMEOUT"), QStringLiteral("Request timed out"));
            }
            return detail::rpcFromError(res.error());
        }
        return detail::parseTrpcDataString(res.value());
    }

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

    RpcResult callTrpcSync(const QString& procedure, const QJsonObject& input, bool mutation, std::stop_token stop, const QByteArray& encoded = {}) {
        if (cancelled() || stop.stop_requested()) {
            return detail::rpcFailure(QStringLiteral("CANCELLED"), QStringLiteral("Request cancelled"));
        }
        detail::ThreadStopBridge bridge(std::move(stop), {.inactivityMs = m_timeoutMs, .deadlineMs = m_deadlineMs});
        auto sessionRes = ensureSession();
        if (!sessionRes) {
            return detail::rpcFromError(sessionRes.error());
        }
        return callTrpcWithSession(sessionRes.value(), procedure, input, mutation, bridge, encoded);
    }

    RpcResult sendJsonPost(const QString& endpoint, const QByteArray& body, std::stop_token stop) {
        return sendRawPost(endpoint, body, "application/json", stop);
    }

    RpcResult sendRawPost(const QString& endpoint, const QByteArray& body, const std::string& contentType,
                          std::stop_token stop) {
        if (cancelled() || stop.stop_requested()) {
            return detail::rpcFailure(QStringLiteral("CANCELLED"), QStringLiteral("Request cancelled"));
        }
        detail::ThreadStopBridge bridge(std::move(stop), {.inactivityMs = m_timeoutMs, .deadlineMs = m_deadlineMs});
        auto sessionRes = ensureSession();
        if (!sessionRes) {
            return detail::rpcFromError(sessionRes.error());
        }
        auto session = sessionRes.value();

        QString effectiveToken;
        if (auto authErr = resolveAuthToken(session, bridge.token(), effectiveToken)) {
            return *authErr;
        }

        if (session->client()) {
            nodetool::net::Request req;
            req.method = "POST";
            req.url = resolve(endpoint).toEncoded().toStdString();
            req.priority = nodetool::Priority::Interactive;
            req.maxRedirects = 0;
            req.maxResponseBytes = std::uint64_t{64} << 20U;
            req.egress = session->egressPolicy();
            req.headers.push_back({"Content-Type", contentType});
            req.headers.push_back({"X-Nodetool-Client", kSessionClientHeader});
            if (!effectiveToken.isEmpty()) {
                req.headers.push_back({"Authorization", "Bearer " + effectiveToken.toStdString()});
            }
            std::vector<std::byte> raw(static_cast<std::size_t>(body.size()));
            if (!raw.empty()) {
                std::memcpy(raw.data(), body.constData(), raw.size());
            }
            req.body = nodetool::Bytes(std::move(raw));
            applyTimeouts(req);
            auto res = executeNetRequest(session, std::move(req), bridge);
            if (!res) {
                if (bridge.timedOut()) {
                    return detail::rpcFailure(QStringLiteral("TIMEOUT"), QStringLiteral("Request timed out"));
                }
                return detail::rpcFromError(res.error());
            }
            return detail::parsePlainJsonHttp(res.value());
        }

        nodetool::session::Request req;
        req.url = resolve(endpoint).toEncoded().toStdString();
        req.post = true;
        req.body.assign(body.constData(), static_cast<std::size_t>(body.size()));
        req.headers["Content-Type"] = contentType;
        req.headers["X-Nodetool-Client"] = kSessionClientHeader;
        if (!effectiveToken.isEmpty()) {
            req.headers["Authorization"] = "Bearer " + effectiveToken.toStdString();
        }

        if (!m_expectedInstance.isEmpty()) {
            const int effectiveTimeout = (m_deadlineMs > 0) ? m_deadlineMs : m_timeoutMs;
            auto pinned = session->pinnedRequest(req, effectiveTimeout, bridge.token());
            if (!pinned) {
                if (bridge.timedOut()) {
                    return detail::rpcFailure(QStringLiteral("TIMEOUT"), QStringLiteral("Request timed out"));
                }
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
            if (bridge.timedOut()) {
                return detail::rpcFailure(QStringLiteral("TIMEOUT"), QStringLiteral("Request timed out"));
            }
            return detail::rpcFromError(st->result.error());
        }
        return detail::parsePlainJsonHttp(st->result.value());
    }

    QUrl m_base;
    QString m_token;
    int m_timeoutMs = 30000;
    QString m_expectedInstance;
    int m_deadlineMs = -1;
    std::uint64_t m_maxDownloadBytes = std::numeric_limits<std::uint64_t>::max();
    RpcAuthorizer m_authorizer;
    // Shared because ServerSession::create returns std::shared_ptr and callers may borrow
    // an active TimelineHost's session.
    std::shared_ptr<nodetool::session::ServerSession> m_session;
    bool m_ownsSession = false;
};

}  // namespace nt::server
