#include "ResourceChangeClient.h"
#include "server/ServerClient.h"

#include <QJsonDocument>
#include <QJsonObject>
#include <QLoggingCategory>
#include <QMetaObject>
#include <QPointer>
#include <QRandomGenerator>

#include <algorithm>
#include <utility>

namespace nt::server::sync {
Q_LOGGING_CATEGORY(resourceChangeLog, "nodetool.timeline.sync.transport", QtInfoMsg)

namespace {
struct DeleteLater {
    void operator()(QObject* obj) const noexcept {
        if (obj) { obj->deleteLater(); }
    }
};

// Thread-safe post onto the UI thread; the anchor is deleted via deleteLater().
class UiReceiver final : public nodetool::Receiver {
public:
    UiReceiver() : m_anchor(std::make_unique<QObject>().release()) {}
    ~UiReceiver() override = default;
    UiReceiver(const UiReceiver&) = delete;
    UiReceiver& operator=(const UiReceiver&) = delete;
    void post(std::function<void()> fn) override {
        QMetaObject::invokeMethod(m_anchor.get(), std::move(fn), Qt::QueuedConnection);
    }

private:
    std::unique_ptr<QObject, DeleteLater> m_anchor;
};

bool isBinaryModeAcknowledgment(const QByteArray& bytes)
{
    // set_mode returns exactly {message:"Mode set to text"}. msgpackr with
    // useRecords:false writes map16; compact MsgPack encoders use fixmap.
    static const auto fixmap = QByteArray::fromHex("81a76d657373616765b04d6f64652073657420746f2074657874");
    static const auto map16 = QByteArray::fromHex("de0001a76d657373616765b04d6f64652073657420746f2074657874");
    return bytes == fixmap || bytes == map16;
}

bool sameServerOrigin(const QUrl& a, const QUrl& b)
{
    const auto normalize = [](const QString& scheme) {
        if (scheme == u"wss") { return QStringLiteral("https"); }
        if (scheme == u"ws") { return QStringLiteral("http"); }
        return scheme;
    };
    const QString schemeA = normalize(a.scheme());
    const QString schemeB = normalize(b.scheme());
    if (schemeA != schemeB || (schemeA != u"http" && schemeA != u"https") || a.host().isEmpty()) {
        return false;
    }
    const int defaultPort = schemeA == u"https" ? 443 : 80;
    return a.host().compare(b.host(), Qt::CaseInsensitive) == 0 && a.port(defaultPort) == b.port(defaultPort);
}
}  // namespace

ResourceChangeClient::ResourceChangeClient(const QUrl& base, const QString& id,
                                           const QString& token, const QString& resourceType,
                                           QObject* parent)
    : QObject(parent), m_base(base), m_id(id), m_token(token), m_resourceType(resourceType),
      m_receiver(std::make_shared<UiReceiver>()),
      m_reconnectTimer(this), m_refreshTimer(this), m_modeAckTimer(this),
      m_heartbeatTimer(this), m_heartbeatDeadline(this),
      m_random([] { return QRandomGenerator::global()->generateDouble(); })
{
    m_reconnectTimer.setSingleShot(true);
    m_refreshTimer.setSingleShot(true);
    m_modeAckTimer.setSingleShot(true);
    m_modeAckTimer.setInterval(2000);
    // Older servers may never reply. Refresh once after the bounded wait,
    // and again if a late acknowledgment closes the subscription gap.
    connect(&m_modeAckTimer, &QTimer::timeout, this, &ResourceChangeClient::scheduleRefresh);
    m_heartbeatTimer.setSingleShot(true);
    m_heartbeatDeadline.setSingleShot(true);
    connect(&m_heartbeatTimer, &QTimer::timeout, this, [this] {
        (void)m_socket.sendText(R"({"type":"ping"})");
        m_heartbeatDeadline.start(m_heartbeatTimeout);
    });
    connect(&m_heartbeatDeadline, &QTimer::timeout, this, [this] {
        disconnected(1006, QStringLiteral("Heartbeat timeout"));
    });
    connect(&m_reconnectTimer, &QTimer::timeout, this, &ResourceChangeClient::open);
    connect(&m_refreshTimer, &QTimer::timeout, this, &ResourceChangeClient::refreshNeeded);
}

ResourceChangeClient::~ResourceChangeClient()
{
    m_running = false;
    abortSocket();
}

void ResourceChangeClient::setSession(std::shared_ptr<nodetool::session::ServerSession> session)
{
    m_session = std::move(session);
}

void ResourceChangeClient::abortSocket()
{
    ++m_socketGeneration;
    if (m_socket) {
        (void)m_socket.shutdown();
        m_socket = {};
    }
}

void ResourceChangeClient::setHeartbeatTimings(int intervalMs, int timeoutMs)
{
    m_heartbeatInterval = intervalMs;
    m_heartbeatTimeout = timeoutMs;
    if (connected()) {
        receivedInbound();
    }
}

void ResourceChangeClient::receivedInbound()
{
    m_heartbeatDeadline.stop();
    m_heartbeatTimer.stop();
    if (m_heartbeatInterval > 0) {
        m_heartbeatTimer.start(m_heartbeatInterval);
    }
}

void ResourceChangeClient::modeAcknowledged()
{
    if (!m_running || !connected() || m_modeAcknowledged) {
        return;
    }
    m_modeAcknowledged = true;
    m_modeAckTimer.stop();
    scheduleRefresh();
}

void ResourceChangeClient::scheduleRefresh()
{
    // Reconnects retain the web's jitter, starting at subscription readiness.
    m_refreshTimer.start(m_reconnectRefresh
        ? (m_refreshDelay ? m_refreshDelay() : static_cast<int>(m_random() * 3000)) : 0);
}

void ResourceChangeClient::handleBinaryMessage(const QByteArray& bytes)
{
    receivedInbound();
    if (isBinaryModeAcknowledgment(bytes)) {
        modeAcknowledged();
    }
}

void ResourceChangeClient::handleTextMessage(const QString& text)
{
    receivedInbound();
    const auto message = QJsonDocument::fromJson(text.toUtf8()).object();
    if (message["message"] == "Mode set to text") {
        modeAcknowledged();
        return;
    }
    if (message["type"] == "ping") {
        (void)m_socket.sendText(R"({"type":"pong"})");
        return;
    }
    if (message["type"] == "resource_resync") {
        emit refreshNeeded();
        return;
    }
    const auto resource = message["resource"].toObject();
    if (message["type"] != "resource_change") {
        return;
    }
    const auto type = message["resource_type"].toString();
    if (type == m_resourceType && resource["id"] == m_id) {
        emit changed(message["event"].toString(), resource["updated_at"].toString(),
                     message["ops"].toArray(), message["ops"].isArray());
    } else if (type == u"workspacefile") {
        emit workspaceFilesChanged(resource["id"].toString());
    } else if (type == u"documentfile") {
        emit documentFileChanged(resource);
    }
}

QString ResourceChangeClient::openProjectCommandId(const QString& projectId)
{
    return projectId.isEmpty() || projectId.startsWith(u"personal:") ? QStringLiteral("default") : projectId;
}

void ResourceChangeClient::setOpenProject(const QString& projectId)
{
    const auto id = openProjectCommandId(projectId);
    if (m_openProject == id) {
        return;
    }
    m_openProject = id;
    if (connected()) {
        sendOpenProject();
    }
}

void ResourceChangeClient::sendOpenProject()
{
    if (!m_openProject || !m_socket) {
        return;
    }
    const QJsonObject command{{"command", "set_open_project"},
                              {"data", QJsonObject{{"project_id", *m_openProject}}}};
    const QByteArray encoded = QJsonDocument(command).toJson(QJsonDocument::Compact);
    (void)m_socket.sendText(std::string_view(encoded.constData(), static_cast<std::size_t>(encoded.size())));
}

void ResourceChangeClient::setRandomSource(std::function<double()> source) { m_random = std::move(source); }
void ResourceChangeClient::setReconnectRefreshDelay(std::function<int()> source) { m_refreshDelay = std::move(source); }
void ResourceChangeClient::setBackoffBase(int ms)
{
    m_backoffBase = ms;
    m_backoff = ms;
}

void ResourceChangeClient::setState(State state, const QString& reason)
{
    if (m_state != state || m_reason != reason) {
        m_state = state;
        m_reason = reason;
        emit stateChanged();
    }
}

void ResourceChangeClient::start()
{
    if (m_running) {
        return;
    }
    m_running = true;
    m_everConnected = false;
    m_backoff = m_backoffBase;
    open();
}

void ResourceChangeClient::open()
{
    if (!m_running) {
        return;
    }
    abortSocket();
    auto url = m_base;
    url.setScheme((url.scheme() == u"https" || url.scheme() == u"wss")
                      ? QStringLiteral("wss")
                      : QStringLiteral("ws"));
    url.setPath(QStringLiteral("/ws"));
    url.setQuery(QString());
    url.setFragment({});

    nodetool::net::WsRequest request;
    request.url = url.toEncoded().toStdString();
    request.headers.push_back({"X-Nodetool-Client", kClientHeader});
    if (!m_token.isEmpty() && sameServerOrigin(url, m_base)) {
        request.headers.push_back({"Authorization", "Bearer " + m_token.toStdString()});
    }
    request.useSystemProxy = false;
    if (m_session) {
        const QUrl sessionBase = QUrl::fromEncoded(QByteArray::fromStdString(m_session->baseUrl()));
        if (sameServerOrigin(url, sessionBase)) {
            request.egress = m_session->egressPolicy();
        }
    }

    setState(State::Connecting);
    if (!m_running) {
        return;
    }

    const quint64 generation = ++m_socketGeneration;
    const std::weak_ptr<nodetool::Receiver> weakReceiver = m_receiver;
    const QPointer<ResourceChangeClient> guard(this);
    nodetool::net::WsHandlers handlers;
    handlers.onOpen = [weakReceiver, guard, generation](const nodetool::net::ResponseHead&) {
        if (auto rx = weakReceiver.lock()) {
            rx->post([guard, generation] {
                if (!guard || guard->m_socketGeneration != generation || !guard->m_running) {
                    return;
                }
                guard->m_backoff = guard->m_backoffBase;
                (void)guard->m_socket.sendText(R"({"command":"set_mode","data":{"mode":"text"}})");
                guard->sendOpenProject();
                guard->m_modeAcknowledged = false;
                guard->m_reconnectRefresh = guard->m_everConnected;
                guard->m_everConnected = true;
                guard->m_modeAckTimer.start();
                guard->receivedInbound();
                guard->setState(State::Connected);
            });
        }
    };
    handlers.onMessage = [weakReceiver, guard, generation](nodetool::net::WsMessage message) {
        const bool isBinary = message.kind == nodetool::net::WsFrameKind::Binary;
        QByteArray payload;
        if (!message.payload.empty()) {
            const auto span = message.payload.view();
            payload = QByteArray(reinterpret_cast<const char*>(span.data()),
                                 static_cast<qsizetype>(span.size()));
        }
        if (auto rx = weakReceiver.lock()) {
            rx->post([guard, generation, isBinary, payload = std::move(payload)] {
                if (!guard || guard->m_socketGeneration != generation || !guard->m_running) {
                    return;
                }
                if (isBinary) {
                    guard->handleBinaryMessage(payload);
                } else {
                    guard->handleTextMessage(QString::fromUtf8(payload));
                }
            });
        }
    };
    handlers.onClose = [weakReceiver, guard, generation](std::uint16_t code, std::string reason) {
        QString closeReason = QString::fromStdString(reason);
        if (auto rx = weakReceiver.lock()) {
            rx->post([guard, generation, code, closeReason = std::move(closeReason)] {
                if (!guard || guard->m_socketGeneration != generation) {
                    return;
                }
                guard->disconnected(static_cast<int>(code), closeReason);
            });
        }
    };
    handlers.onError = [weakReceiver, guard, generation](nodetool::Error err) {
        const bool unauthorized = err.code == nodetool::Errc::Unauthorized
            || err.message.find("HTTP 401") != std::string::npos;
        QString errorText = unauthorized
            ? QStringLiteral("HTTP 401 Unauthorized")
            : QString::fromStdString(err.message);
        if (auto rx = weakReceiver.lock()) {
            rx->post([guard, generation, unauthorized, errorText = std::move(errorText)] {
                if (!guard || guard->m_socketGeneration != generation) {
                    return;
                }
                guard->disconnected(unauthorized ? 401 : 1006, errorText);
            });
        }
    };

    if (m_session && m_session->client()) {
        m_socket = m_session->client()->connectWebSocket(std::move(request), std::move(handlers));
    } else {
        m_socket = nodetool::net::WebSocket::connect(std::move(request), std::move(handlers));
    }
}

void ResourceChangeClient::disconnected(int code, const QString& reason)
{
    if (!m_running || m_state == State::Reconnecting || m_state == State::Failed) {
        return;
    }
    m_refreshTimer.stop();
    m_modeAckTimer.stop();
    m_heartbeatTimer.stop();
    m_heartbeatDeadline.stop();
    if (code == 401 || code == 1008 || code == 1009 || code == 1010
        || code == 4000 || code == 4001 || code == 4003) {
        abortSocket();
        setState(State::Failed, reason.isEmpty() ? QStringLiteral("WebSocket closed (%1)").arg(code) : reason);
        if (code == 401) {
            qCWarning(resourceChangeLog, "ResourceChangeClient: WebSocket authentication failed (HTTP 401)");
        }
        return;
    }
    const auto delay = static_cast<int>(std::min(m_backoff, 30000.0) * (0.5 + m_random() * 0.5));
    m_backoff = std::min(m_backoff * 1.5, 30000.0);
    abortSocket();
    setState(State::Reconnecting, reason);
    if (!m_running) {
        return;
    }
    m_reconnectTimer.start(delay);
    emit reconnectScheduled(delay);
}

void ResourceChangeClient::stop()
{
    m_running = false;
    m_reconnectTimer.stop();
    m_refreshTimer.stop();
    m_modeAckTimer.stop();
    m_heartbeatTimer.stop();
    m_heartbeatDeadline.stop();
    abortSocket();
    setState(State::Stopped);
}
} // namespace nt::server::sync
