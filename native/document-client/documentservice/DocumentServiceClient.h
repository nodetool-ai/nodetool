#pragma once

#include <QJsonObject>
#include <QQueue>
#include <QObject>
#include <QSet>
#include <QTcpSocket>
#include <QTimer>

#include <functional>

namespace nt::documentservice {

// UI thread only. The model owns this client and the client owns its socket and timeout.
class DocumentServiceClient final : public QObject {
    Q_OBJECT
public:
    enum class Frame { Snapshot, Delta };
    enum class EditPolicy { Single, Ordered };
    // Called synchronously on the UI thread. Return false to reject a frame.
    using DocumentReceiver = std::function<bool(Frame, const QJsonObject&)>;
    DocumentServiceClient(quint16 port, QString token, DocumentReceiver receiveDocument,
                          EditPolicy editPolicy = EditPolicy::Single);
    ~DocumentServiceClient() override;

    bool reconnect();
    bool ready() const;
    bool pending() const { return inFlight() || (!m_edits.isEmpty() && !m_editsBlocked); }
    bool editsRetained() const { return m_editsBlocked; }
    void discardRetainedEdits();
    // Check an input's dependencies against the current document before sending.
    using EditCheck = std::function<bool()>;
    using EditApplied = std::function<void()>;
    // Exact bytes of the last accepted snapshot. Deltas are applied by the receiver.
    QByteArray snapshotJson() const { return m_snapshotJson; }
    qint64 revision() const { return m_revision; }
    QString error() const { return !m_editError.isEmpty() ? m_editError : m_error.isEmpty() ? m_automationError : m_error; }
    bool canUndo() const { return m_canUndo; }
    bool canRedo() const { return m_canRedo; }
    QString undoText() const { return m_undoText; }
    QString redoText() const { return m_redoText; }

    bool edit(const QString& name, const QJsonObject& payload, EditCheck check = {}, EditApplied applied = {},
              QByteArray documentJson = {});
    bool editBatch(const QJsonArray& edits, const QString& label, EditCheck check = {}, EditApplied applied = {});
    void recordAutomation(QJsonObject payload);
    bool automationRetryAvailable() const { return ready() && !pending() && !m_editsBlocked && m_automationBlocked; }
    bool undo();
    bool redo();

signals:
    void stateChanged();

private:
    QJsonObject wireEdit(const QString& name, const QJsonObject& payload, bool& canonical) const;
    bool send(const QJsonObject& request, QByteArrayView documentJson = {});
    bool mutate(QJsonObject request, QByteArrayView documentJson = {});
    bool enqueueEdit(QJsonObject request, EditCheck check, EditApplied applied, QByteArray documentJson = {});
    bool inFlight() const { return !m_pendingId.isEmpty(); }
    void flushEdits();
    void retainEdits(const QString& error);
    bool sendMutation(const QJsonObject& request, QByteArrayView documentJson = {});
    void flushAutomation();
    void completeAutomation();
    bool pendingAutomation() const;
    void connected();
    void disconnected();
    void socketError();
    void timedOut();
    void drain();
    void receive(const QJsonObject& response, QByteArray snapshotJson);
    void synchronize(const QString& error);
    void fail(const QString& error);

    QTcpSocket m_socket;
    QTimer m_timeout;
    const quint16 m_port;
    const QString m_token;
    const DocumentReceiver m_receiveDocument;
    const EditPolicy m_editPolicy;
    QByteArray m_snapshotJson;
    qint64 m_revision = -1;
    QString m_error;
    QString m_pendingId;
    struct QueuedEdit {
        QJsonObject request;
        EditCheck check;
        EditApplied applied;
        QByteArray documentJson;
    };
    QQueue<QueuedEdit> m_edits;
    EditApplied m_singleApplied;
    QString m_editError;
    bool m_editsBlocked = false;
    bool m_sendingEdit = false;
    QQueue<QJsonObject> m_automationPasses;
    QJsonObject m_automationRequest;
    QString m_automationError;
    bool m_automationBlocked = false;
    bool m_automationResending = false;
    QSet<QString> m_canonicalCommands;
    QSet<QString> m_legacyCommands;
    QString m_undoText;
    QString m_redoText;
    bool m_canUndo = false;
    bool m_canRedo = false;
    bool m_applying = false;
    bool m_waitingForSnapshot = false;
    bool m_receivedCommands = false;
};

} // namespace nt::documentservice
