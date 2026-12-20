#pragma once
// QML-facing interface for the realtime live session transport controls and
// compiler live-node status panel (realtime design 14.2, WP20).
//
// UI thread only. Owned by EditorWindow (or a component test fixture). QML
// receives a non-owning pointer through a required property and emits intent
// via play/pause/reset/stop signals.
#include <QObject>
#include <QString>
#include <QStringList>

namespace nodetool::node_editor {

class LiveSessionState : public QObject {
    Q_OBJECT
    Q_PROPERTY(bool active READ active NOTIFY stateChanged)
    Q_PROPERTY(bool playing READ playing NOTIFY stateChanged)
    Q_PROPERTY(QString statusText READ statusText NOTIFY stateChanged)
    Q_PROPERTY(QString errorText READ errorText NOTIFY stateChanged)
    Q_PROPERTY(QString liveNodesSummary READ liveNodesSummary NOTIFY reportChanged)
    Q_PROPERTY(QStringList liveNodeLabels READ liveNodeLabels NOTIFY reportChanged)
    Q_PROPERTY(int liveNodeCount READ liveNodeCount NOTIFY reportChanged)
    Q_PROPERTY(QStringList stoppedNodeLabels READ stoppedNodeLabels NOTIFY reportChanged)
    Q_PROPERTY(QString stoppedNodesSummary READ stoppedNodesSummary NOTIFY reportChanged)
    Q_PROPERTY(QString resolutionText READ resolutionText NOTIFY statsChanged)
    Q_PROPERTY(QString streamTimeText READ streamTimeText NOTIFY statsChanged)
    Q_PROPERTY(double streamSeconds READ streamSeconds NOTIFY statsChanged)
    Q_PROPERTY(quint64 framesRendered READ framesRendered NOTIFY statsChanged)
    Q_PROPERTY(quint64 planRevision READ planRevision NOTIFY statsChanged)
    Q_PROPERTY(quint64 planSwaps READ planSwaps NOTIFY statsChanged)
    Q_PROPERTY(quint64 underruns READ underruns NOTIFY statsChanged)
    Q_PROPERTY(quint64 linkedStates READ linkedStates NOTIFY statsChanged)
    Q_PROPERTY(bool batchPending READ batchPending NOTIFY statsChanged)
    Q_PROPERTY(int batchInFlight READ batchInFlight NOTIFY statsChanged)
    Q_PROPERTY(bool surfaceAttached READ surfaceAttached NOTIFY statsChanged)
    Q_PROPERTY(bool deviceLost READ deviceLost NOTIFY statsChanged)
    Q_PROPERTY(bool audioDeviceRunning READ audioDeviceRunning NOTIFY statsChanged)
public:
    explicit LiveSessionState(QObject *parent = nullptr);
    ~LiveSessionState() override;

    bool active() const { return active_; }
    bool playing() const { return playing_; }
    QString statusText() const { return statusText_; }
    QString errorText() const { return errorText_; }
    QString liveNodesSummary() const { return liveNodesSummary_; }
    QStringList liveNodeLabels() const { return liveNodeLabels_; }
    int liveNodeCount() const { return static_cast<int>(liveNodeLabels_.size()); }
    QStringList stoppedNodeLabels() const { return stoppedNodeLabels_; }
    QString stoppedNodesSummary() const { return stoppedNodesSummary_; }
    QString resolutionText() const { return resolutionText_; }
    QString streamTimeText() const { return streamTimeText_; }
    double streamSeconds() const { return streamSeconds_; }
    quint64 framesRendered() const { return framesRendered_; }
    quint64 planRevision() const { return planRevision_; }
    quint64 planSwaps() const { return planSwaps_; }
    quint64 underruns() const { return underruns_; }
    quint64 linkedStates() const { return linkedStates_; }
    bool batchPending() const { return batchInFlight_ > 0; }
    int batchInFlight() const { return batchInFlight_; }
    bool surfaceAttached() const { return surfaceAttached_; }
    bool deviceLost() const { return deviceLost_; }
    bool audioDeviceRunning() const { return audioDeviceRunning_; }

    void setSessionState(bool active, bool playing, const QString &statusText, const QString &errorText = {});
    void setCompileReport(const QStringList &liveNodeLabels, const QStringList &stoppedNodeLabels,
                          const QString &liveSummary, const QString &stoppedSummary);
    void setCandidateError(const QString &errorText);
    void setStats(const QString &resolutionText, const QString &streamTimeText,
                  quint64 framesRendered, quint64 planRevision, quint64 planSwaps,
                  quint64 underruns, quint64 linkedStates, int batchInFlight,
                  bool surfaceAttached, bool deviceLost, double streamSeconds = 0.0,
                  bool audioDeviceRunning = false);
    void resetState();

    Q_INVOKABLE void play() { emit playRequested(); }
    Q_INVOKABLE void pause() { emit pauseRequested(); }
    Q_INVOKABLE void reset() { emit resetRequested(); }
    Q_INVOKABLE void stop() { emit stopRequested(); }
    Q_INVOKABLE void openAudioSettings() { emit audioSettingsRequested(); }

signals:
    void stateChanged();
    void reportChanged();
    void statsChanged();
    void playRequested();
    void pauseRequested();
    void resetRequested();
    void stopRequested();
    void audioSettingsRequested();

private:
    bool active_ = false;
    bool playing_ = false;
    QString statusText_ = QStringLiteral("Stopped");
    QString errorText_;
    QString liveNodesSummary_ = QStringLiteral("No live nodes");
    QStringList liveNodeLabels_;
    QStringList stoppedNodeLabels_;
    QString stoppedNodesSummary_;
    QString resolutionText_;
    QString streamTimeText_ = QStringLiteral("0:00.0");
    double streamSeconds_ = 0.0;
    quint64 framesRendered_ = 0;
    quint64 planRevision_ = 0;
    quint64 planSwaps_ = 0;
    quint64 underruns_ = 0;
    quint64 linkedStates_ = 0;
    int batchInFlight_ = 0;
    bool surfaceAttached_ = false;
    bool deviceLost_ = false;
    bool audioDeviceRunning_ = false;
};

}  // namespace nodetool::node_editor
