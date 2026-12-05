#pragma once

#include <nodetool/net/websocket.h>

#include <QJsonObject>
#include <QObject>
#include <QTimer>
#include <QUrl>

#include <memory>

namespace nt::ai {

// A single socket session. Generation requests are never queued or resent:
// recovery looks up the original request id on a new session instead.
// Thread affinity: UI thread only. The owned nodetool::net::WebSocket runs I/O
// on its own worker thread and hands events back through a UiReceiver + QPointer.
class GenerationTransport : public QObject {
    Q_OBJECT
public:
    explicit GenerationTransport(QObject* parent = nullptr);
    ~GenerationTransport() override;

    void configure(const QUrl& server, const QString& token = {});
    void open();
    void close();
    bool ready() const { return m_ready; }
    bool send(const QString& command, const QJsonObject& data, const QString& requestId);

signals:
    void readyChanged();
    void response(QJsonObject message);
    void message(QJsonObject message);
    void error(QString message);
    void disconnected();

private:
    void abortSocket();
    void setReady(bool ready);
    void acknowledgeMode();
    void receiveText(const QString& text);

    QUrl m_server;
    QString m_token;
    // Shared weakly with WebSocket worker callbacks to post safely onto the UI thread.
    std::shared_ptr<nodetool::Receiver> m_receiver;
    nodetool::net::WebSocket m_socket;
    quint64 m_socketGeneration = 0;
    QTimer m_modeTimeout;
    bool m_open = false;
    bool m_ready = false;
};

} // namespace nt::ai
