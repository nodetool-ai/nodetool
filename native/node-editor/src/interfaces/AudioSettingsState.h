#pragma once
// QML-facing interface for the Audio Settings modal dialog.
//
// Thread affinity: UI thread only. Owned by its dialog host (or a component
// test fixture). QML receives a non-owning pointer through a required property
// and emits user intent via refresh/apply/cancel signals.
#include <QList>
#include <QObject>
#include <QString>
#include <QStringList>

namespace nodetool::node_editor {

class AudioSettingsState : public QObject {
    Q_OBJECT
    Q_PROPERTY(QStringList deviceLabels READ deviceLabels NOTIFY devicesChanged)
    Q_PROPERTY(QStringList deviceValues READ deviceValues NOTIFY devicesChanged)
    Q_PROPERTY(int deviceCount READ deviceCount NOTIFY devicesChanged)
    Q_PROPERTY(QString deviceListError READ deviceListError NOTIFY devicesChanged)
    Q_PROPERTY(QString audioBackend READ audioBackend NOTIFY draftChanged)
    Q_PROPERTY(QString audioDeviceName READ audioDeviceName NOTIFY draftChanged)
    Q_PROPERTY(int sampleRate READ sampleRate NOTIFY draftChanged)
    Q_PROPERTY(bool dirty READ dirty NOTIFY draftChanged)
    Q_PROPERTY(QString envDeviceOverride READ envDeviceOverride NOTIFY statusChanged)
    Q_PROPERTY(bool sessionActive READ sessionActive NOTIFY statusChanged)
    Q_PROPERTY(bool sessionPlaying READ sessionPlaying NOTIFY statusChanged)
    Q_PROPERTY(bool audioDeviceRunning READ audioDeviceRunning NOTIFY statusChanged)
    Q_PROPERTY(QString activeBackendText READ activeBackendText NOTIFY statusChanged)
    Q_PROPERTY(QString activeDeviceText READ activeDeviceText NOTIFY statusChanged)
    Q_PROPERTY(int activeSampleRate READ activeSampleRate NOTIFY statusChanged)
    Q_PROPERTY(quint64 underruns READ underruns NOTIFY statusChanged)
    Q_PROPERTY(QString applyError READ applyError NOTIFY errorChanged)
public:
    struct DeviceEntry {
        QString name;
        bool isDefault = false;
        unsigned defaultSampleRate = 0;
        unsigned channels = 0;
        bool operator==(const DeviceEntry &) const = default;
    };

    explicit AudioSettingsState(QObject *parent = nullptr);
    ~AudioSettingsState() override;

    static QString normalizeBackend(const QString &backend);
    static int normalizeSampleRate(int sampleRate);

    QStringList deviceLabels() const { return deviceLabels_; }
    QStringList deviceValues() const { return deviceValues_; }
    int deviceCount() const { return static_cast<int>(devices_.size()); }
    QString deviceListError() const { return deviceListError_; }

    QString audioBackend() const { return draftBackend_; }
    QString audioDeviceName() const { return draftDeviceName_; }
    int sampleRate() const { return draftSampleRate_; }
    bool dirty() const {
        return draftBackend_ != savedBackend_ || draftDeviceName_ != savedDeviceName_
               || draftSampleRate_ != savedSampleRate_;
    }

    QString envDeviceOverride() const { return envDeviceOverride_; }
    bool sessionActive() const { return sessionActive_; }
    bool sessionPlaying() const { return sessionPlaying_; }
    bool audioDeviceRunning() const { return audioDeviceRunning_; }
    QString activeBackendText() const { return activeBackendText_; }
    QString activeDeviceText() const { return activeDeviceText_; }
    int activeSampleRate() const { return activeSampleRate_; }
    quint64 underruns() const { return underruns_; }
    QString applyError() const { return applyError_; }

    void setSavedSettings(const QString &audioBackend, const QString &audioDeviceName, int sampleRate);
    void markApplied();
    void setDevices(const QList<DeviceEntry> &devices, const QString &error = {});
    void setLiveStatus(bool sessionActive, bool sessionPlaying, bool audioDeviceRunning,
                       const QString &activeBackendText, const QString &activeDeviceText,
                       int activeSampleRate, quint64 underruns, const QString &envDeviceOverride = {});
    void setApplyError(const QString &error);

    Q_INVOKABLE void setAudioBackend(const QString &backend);
    Q_INVOKABLE void setAudioDeviceName(const QString &deviceName);
    Q_INVOKABLE void setSampleRate(int sampleRate);
    Q_INVOKABLE void refreshDevices() { emit refreshRequested(); }
    Q_INVOKABLE void apply() { emit applyRequested(); }
    Q_INVOKABLE void applyAndClose() { emit applyAndCloseRequested(); }
    Q_INVOKABLE void cancel() { emit cancelRequested(); }

signals:
    void devicesChanged();
    void draftChanged();
    void statusChanged();
    void errorChanged();
    void refreshRequested();
    void applyRequested();
    void applyAndCloseRequested();
    void cancelRequested();

private:
    void rebuildDeviceOptions();

    QList<DeviceEntry> devices_;
    QStringList deviceLabels_;
    QStringList deviceValues_;
    QString deviceListError_;

    QString savedBackend_ = QStringLiteral("system");
    QString savedDeviceName_;
    int savedSampleRate_ = 44100;

    QString draftBackend_ = QStringLiteral("system");
    QString draftDeviceName_;
    int draftSampleRate_ = 44100;

    QString envDeviceOverride_;
    bool sessionActive_ = false;
    bool sessionPlaying_ = false;
    bool audioDeviceRunning_ = false;
    QString activeBackendText_ = QStringLiteral("Inactive");
    QString activeDeviceText_ = QStringLiteral("System Default");
    int activeSampleRate_ = 44100;
    quint64 underruns_ = 0;
    QString applyError_;
};

}  // namespace nodetool::node_editor
