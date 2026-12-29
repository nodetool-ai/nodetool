#pragma once

#include <nodetool/core/result.h>
#include <nodetool/documents/documents.h>
#include <nodetool/net/websocket.h>
#include <nodetool/qt/receiver.h>
#include <nodetool/rows/rows.h>

#include <QJsonObject> // json-boundary: storyboard document and generation request payloads
#include <QObject>
#include <QPointer>
#include <QString>
#include <QTimer>
#include <QUrl>

#include <memory>
#include <vector>

namespace nodetool::node_editor {

class EditorHost;
class StoryDocumentSource;
class StoryboardMediaBrowser;

// Drives real Storyboard shot rendering (stills and clips), take acceptance,
// cancellation, progress tracking, and prompt preview inside native/node-editor.
//
// Transport: uses EditorHost's remote ServerSession (/ws) or the local daemon's
// provider sidecar (/ws via nodetool::app::requestSidecar, lazy on first render)
// over nodetool::net::WebSocket, persists updates via Documents::save, and
// updates StoryDocumentSource immediately on completion. Degrades gracefully
// with an actionable error message when disconnected.
//
// Thread affinity: UI thread only. WebSocket and Documents/Rows callbacks are
// marshalled back onto this thread via nodetool::qt::Receiver + QPointer.
// Ownership: parented to its EditorWindow tab (or test fixture). Destructor
// shuts down the WebSocket, stops timers, and cancels all pending tasks.
class StoryboardRenderController final : public QObject {
    Q_OBJECT
    Q_PROPERTY(bool busy READ busy NOTIFY stateChanged)
    Q_PROPERTY(QString state READ state NOTIFY stateChanged)
    Q_PROPERTY(QString error READ error NOTIFY errorChanged)
    Q_PROPERTY(QString activeShotId READ activeShotId NOTIFY stateChanged)
    Q_PROPERTY(QString activeKind READ activeKind NOTIFY stateChanged)
    Q_PROPERTY(int activeRenderCount READ activeRenderCount NOTIFY stateChanged)
    Q_PROPERTY(int queuedRenderCount READ queuedRenderCount NOTIFY stateChanged)
    Q_PROPERTY(double progress READ progress NOTIFY progressChanged)
public:
    explicit StoryboardRenderController(QObject *parent = nullptr);
    ~StoryboardRenderController() override;
    StoryboardRenderController(const StoryboardRenderController &) = delete;
    StoryboardRenderController &operator=(const StoryboardRenderController &) = delete;

    void setHost(const std::shared_ptr<EditorHost> &host);
    void setStorySource(StoryDocumentSource *source);
    void setMediaBrowser(StoryboardMediaBrowser *mediaBrowser);

    // Test seams: inject a WebSocket endpoint, Documents, and Rows directly.
    void setEndpointForTest(const QUrl &httpOrWsBaseUrl, const QString &token = {}, const QString &userId = {});
    void setDocumentsForTest(std::shared_ptr<nodetool::documents::Documents> documents);
    void setRowsForTest(std::shared_ptr<nodetool::rows::Rows> rows);
    void setPollIntervalForTest(int intervalMs);

    bool busy() const;
    QString state() const { return m_state; }
    QString error() const { return m_error; }
    QString activeShotId() const { return m_shotId; }
    QString activeKind() const { return m_kind; }
    int activeRenderCount() const { return busy() ? 1 : 0; }
    int queuedRenderCount() const { return 0; }
    double progress() const { return m_progress; }

    Q_INVOKABLE void render(const QJsonObject &board, const QString &shotId, const QString &kind,
                            const QJsonObject &model, const QJsonObject &options = {}); // json-boundary: QML StoryboardBoard / ShotEditor call
    Q_INVOKABLE void accept(const QJsonObject &board, const QString &shotId, const QString &kind, int index); // json-boundary: QML ShotEditor take selection
    Q_INVOKABLE bool isShotRendering(const QString &shotId) const;
    Q_INVOKABLE void cancelShotRender(const QString &shotId);
    Q_INVOKABLE void cancel();
    Q_INVOKABLE QString prompt(const QJsonObject &document, const QJsonObject &shot, const QString &kind) const; // json-boundary: QML ShotEditForm prompt preview

signals:
    void stateChanged();
    void errorChanged();
    void progressChanged();
    void changed();
    void saved(const QJsonObject &board); // json-boundary: saved storyboard row

private:
    struct Plan {
        QJsonObject request;      // json-boundary: generate_media payload
        QJsonObject renderInputs; // json-boundary: candidate render_inputs metadata
        QJsonObject shot;         // json-boundary: resolved shot object
        QString shotId;
        QString error;
    };

    static QString composePrompt(const QJsonObject &document, const QJsonObject &shot, const QString &kind);
    static Plan buildPlan(const QJsonObject &board, const QString &shotId, const QString &kind,
                          const QJsonObject &model, const QJsonArray &entityAssets,
                          const QJsonObject &options = {});

    void setState(const QString &nextState);
    void setError(const QString &nextError);
    void setProgress(double nextProgress);
    void fail(const QString &message);
    void clearPendingTasks();

    template <typename Ready>
    void loadBoard(const QJsonObject &board, Ready ready); // json-boundary: revision-checked storyboard
    void beginPlanning(const QJsonObject &board, const QString &shotId, const QString &kind,
                       const QJsonObject &model, const QJsonObject &options);
    void finishPlanning(quint64 epoch, const QJsonObject &freshBoard, const QString &shotId, const QString &kind,
                        const QJsonObject &model, const QJsonObject &options, const QJsonArray &entityAssets);
    void openTransport();
    void connectSocket(const QUrl &serverUrl, const QString &token, const QString &userId);
    void closeSocket(bool drain = false);
    bool sendCommand(const QString &command, const QJsonObject &data, const QString &requestId);
    void onSocketText(const QString &text);
    void onModeReady();
    void pollGeneration();
    void handleOutcome(const QJsonObject &outcome);
    void persistBoard(const QJsonObject &nextBoard, const QString &newAssetId = {});

    std::weak_ptr<EditorHost> m_host;
    std::shared_ptr<nodetool::documents::Documents> m_testDocuments;
    std::shared_ptr<nodetool::rows::Rows> m_testRows;
    QUrl m_testEndpoint;
    QString m_testToken;
    QString m_testUserId;
    QPointer<StoryDocumentSource> m_storySource;
    QPointer<StoryboardMediaBrowser> m_mediaBrowser;

    QString m_state;
    QString m_error;
    QString m_shotId;
    QString m_kind;
    QString m_requestId;
    QString m_lookupId;
    double m_progress = -1.0;

    QByteArray m_documentJson;
    QJsonObject m_board;        // json-boundary: storyboard snapshot
    QJsonObject m_request;      // json-boundary: generate_media payload
    QJsonObject m_renderInputs; // json-boundary: candidate render_inputs
    QJsonObject m_selectedModel;// json-boundary: selected model descriptor

    nodetool::net::WebSocket m_socket;
    quint64 m_socketGen = 0;
    quint64 m_sidecarGen = 0;
    quint64 m_epoch = 0;
    bool m_socketOpen = false;
    bool m_socketReady = false;

    QTimer m_modeTimeout;
    QTimer m_pollTimer;
    std::shared_ptr<nodetool::qt::Receiver> m_receiver;
    std::vector<nodetool::Task> m_tasks;
};

} // namespace nodetool::node_editor
