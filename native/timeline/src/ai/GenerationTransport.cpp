#include "ai/GenerationTransport.h"
#include "server/ServerClient.h"

#include <QJsonDocument>
#include <QMetaObject>
#include <QPointer>

namespace nt::ai {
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

bool isModeAcknowledgment(const QByteArray& bytes) {
    // msgpackr uses map16 and compact encoders may use fixmap.
    static const auto fixmap = QByteArray::fromHex("81a76d657373616765b04d6f64652073657420746f2074657874");
    static const auto map16 = QByteArray::fromHex("de0001a76d657373616765b04d6f64652073657420746f2074657874");
    return bytes == fixmap || bytes == map16;
}

bool sameServerOrigin(const QUrl& a, const QUrl& b) {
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

GenerationTransport::GenerationTransport(QObject* parent)
    : QObject(parent), m_receiver(std::make_shared<UiReceiver>()), m_modeTimeout(this) {
    m_modeTimeout.setSingleShot(true);
    m_modeTimeout.setInterval(5000);
    connect(&m_modeTimeout, &QTimer::timeout, this, [this] {
        emit error(QStringLiteral("Server did not acknowledge text mode."));
        close();
        emit disconnected();
    });
}

GenerationTransport::~GenerationTransport() {
    abortSocket();
}

void GenerationTransport::abortSocket() {
    ++m_socketGeneration;
    m_open = false;
    if (m_socket) {
        (void)m_socket.shutdown();
        m_socket = {};
    }
}

void GenerationTransport::configure(const QUrl& server, const QString& token) {
    close();
    m_server = server;
    m_token = token;
}

void GenerationTransport::open() {
    if (m_open) { return; }
    if (!m_server.isValid() || m_server.host().isEmpty() ||
        (m_server.scheme() != u"http" && m_server.scheme() != u"https")) {
        emit error(QStringLiteral("Invalid server URL."));
        return;
    }
    auto url = m_server;
    url.setScheme(url.scheme() == u"https" ? QStringLiteral("wss") : QStringLiteral("ws"));
    url.setPath(QStringLiteral("/ws"));
    url.setQuery(QString());
    url.setFragment(QString());

    nodetool::net::WsRequest request;
    request.url = url.toEncoded().toStdString();
    request.headers.push_back({"X-Nodetool-Client", nt::server::kClientHeader});
    if (!m_token.isEmpty() && sameServerOrigin(url, m_server)) {
        request.headers.push_back({"Authorization", "Bearer " + m_token.toStdString()});
    }
    request.useSystemProxy = false;

    m_open = true;
    const quint64 generation = ++m_socketGeneration;
    const std::weak_ptr<nodetool::Receiver> weakReceiver = m_receiver;
    const QPointer<GenerationTransport> guard(this);
    nodetool::net::WsHandlers handlers;
    handlers.onOpen = [weakReceiver, guard, generation](const nodetool::net::ResponseHead&) {
        if (auto rx = weakReceiver.lock()) {
            rx->post([guard, generation] {
                if (!guard || guard->m_socketGeneration != generation || !guard->m_open) { return; }
                (void)guard->m_socket.sendText(R"({"command":"set_mode","data":{"mode":"text"}})");
                guard->m_modeTimeout.start();
            });
        }
    };
    handlers.onMessage = [weakReceiver, guard, generation](nodetool::net::WsMessage msg) {
        const bool isBinary = msg.kind == nodetool::net::WsFrameKind::Binary;
        QByteArray payload;
        if (!msg.payload.empty()) {
            const auto span = msg.payload.view();
            payload = QByteArray(reinterpret_cast<const char*>(span.data()),
                                 static_cast<qsizetype>(span.size()));
        }
        if (auto rx = weakReceiver.lock()) {
            rx->post([guard, generation, isBinary, payload = std::move(payload)] {
                if (!guard || guard->m_socketGeneration != generation || !guard->m_open) { return; }
                if (isBinary) {
                    if (isModeAcknowledgment(payload)) { guard->acknowledgeMode(); }
                } else {
                    guard->receiveText(QString::fromUtf8(payload));
                }
            });
        }
    };
    handlers.onClose = [weakReceiver, guard, generation](std::uint16_t, std::string) {
        if (auto rx = weakReceiver.lock()) {
            rx->post([guard, generation] {
                if (!guard || guard->m_socketGeneration != generation) { return; }
                guard->m_modeTimeout.stop();
                guard->abortSocket();
                guard->setReady(false);
                emit guard->disconnected();
            });
        }
    };
    handlers.onError = [weakReceiver, guard, generation](nodetool::Error err) {
        QString text = QString::fromStdString(err.message);
        if (auto rx = weakReceiver.lock()) {
            rx->post([guard, generation, text = std::move(text)] {
                if (!guard || guard->m_socketGeneration != generation) { return; }
                guard->m_modeTimeout.stop();
                guard->abortSocket();
                guard->setReady(false);
                emit guard->error(text);
                emit guard->disconnected();
            });
        }
    };
    m_socket = nodetool::net::WebSocket::connect(std::move(request), std::move(handlers));
}

void GenerationTransport::close() {
    m_modeTimeout.stop();
    abortSocket();
    setReady(false);
}

bool GenerationTransport::send(const QString& command, const QJsonObject& data, const QString& requestId) {
    if (!m_ready || !m_open || !m_socket || command.isEmpty() || requestId.isEmpty()) { return false; }
    const QJsonObject payload{{QStringLiteral("command"), command},
                              {QStringLiteral("request_id"), requestId},
                              {QStringLiteral("data"), data}};
    const QByteArray encoded = QJsonDocument(payload).toJson(QJsonDocument::Compact);
    return m_socket.sendText(std::string_view(encoded.constData(), static_cast<std::size_t>(encoded.size()))).has_value();
}

void GenerationTransport::setReady(bool ready) {
    if (m_ready == ready) { return; }
    m_ready = ready;
    emit readyChanged();
}

void GenerationTransport::acknowledgeMode() {
    m_modeTimeout.stop();
    setReady(true);
}

void GenerationTransport::receiveText(const QString& text) {
    const auto document = QJsonDocument::fromJson(text.toUtf8());
    if (!document.isObject()) { return; }
    const auto payload = document.object();
    if (payload.value("message").toString() == u"Mode set to text") {
        acknowledgeMode();
    } else if (payload.value("type").toString() == u"ping") {
        (void)m_socket.sendText(R"({"type":"pong"})");
    } else {
        emit this->message(payload);
        if (payload.value("type").toString() == u"rpc_response") { emit response(payload); }
    }
}

} // namespace nt::ai
