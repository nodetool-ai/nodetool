#pragma once

#include <nodetool/net/websocket.h>

#include <QJsonObject>
#include <QObject>
#include <QTimer>
#include <QUrl>

#include <memory>

namespace nt::server {
struct SaveTarget;
}

namespace nt::ai {

// A single socket session. Generation requests are never queued or resent:
// recovery looks up the original request id on a new session instead.
// The protocol is the same for a server and for the provider sidecar of a
// local timeline (docs/plans/native-apps/sidecar.md, rule R5): only the URL
// and the token differ.
// Thread affinity: UI thread only. The owned nodetool::net::WebSocket runs I/O
// on its own worker thread and hands events back through a UiReceiver + QPointer.
// A sidecar start completes on the UI thread and is dropped by close() and by
// the destructor (m_sidecarStart).
class GenerationTransport : public QObject {
    Q_OBJECT
public:
    explicit GenerationTransport(QObject* parent = nullptr);
    ~GenerationTransport() override;

    void configure(const QUrl& server, const QString& token = {});
    // The tier 1 calls of `target`: its server, or for a local target the
    // provider sidecar of the target's data folder. open() then starts the
    // sidecar when it does not run (nt::server::requestSidecar) and connects
    // with its URL and token once it answers /health. A start failure, or a
    // local target without the daemon, emits error() and disconnected().
    void configure(const nt::server::SaveTarget& target);
    void open();
    void close();
    bool ready() const { return m_ready; }
    // True when no connection or sidecar start is under way.
    bool idle() const { return !m_open && !m_sidecarStarting; }
    bool send(const QString& command, const QJsonObject& data, const QString& requestId);

signals:
    void readyChanged();
    void response(QJsonObject message);
    void message(QJsonObject message);
    void error(QString message);
    void disconnected();

private:
    void connectSocket();
    void abortSocket();
    void setReady(bool ready);
    void acknowledgeMode();
    void receiveText(const QString& text);

    QUrl m_server;
    QString m_token;
    // A local target: the data folder of its daemon, or the refusal when the
    // sidecar cannot serve it. Empty for a server target.
    QString m_sidecarDataDir;
    QString m_sidecarRefusal;
    // Counts the sidecar requests. The answer to an older request is dropped.
    quint64 m_sidecarStart = 0;
    bool m_sidecarStarting = false;
    // Shared weakly with WebSocket worker callbacks to post safely onto the UI thread.
    std::shared_ptr<nodetool::Receiver> m_receiver;
    nodetool::net::WebSocket m_socket;
    quint64 m_socketGeneration = 0;
    QTimer m_modeTimeout;
    bool m_open = false;
    bool m_ready = false;
};

} // namespace nt::ai
