#include "AudioSettingsState.h"

#include "interfaces/Assign.h"

#include <QSet>

namespace nodetool::node_editor {

AudioSettingsState::AudioSettingsState(QObject *parent) : QObject(parent) {
    rebuildDeviceOptions();
}

AudioSettingsState::~AudioSettingsState() = default;

QString AudioSettingsState::normalizeBackend(const QString &backend) {
    return backend.trimmed().toLower() == QLatin1String("null")
               ? QStringLiteral("null")
               : QStringLiteral("system");
}

int AudioSettingsState::normalizeSampleRate(int sampleRate) {
    return sampleRate == 48000 ? 48000 : 44100;
}

void AudioSettingsState::setSavedSettings(const QString &audioBackend, const QString &audioDeviceName, int sampleRate) {
    const QString normBackend = normalizeBackend(audioBackend);
    const QString normDevice = audioDeviceName.trimmed();
    const int normRate = normalizeSampleRate(sampleRate);

    bool changed = assign(savedBackend_, normBackend);
    if (assign(savedDeviceName_, normDevice)) { changed = true; }
    if (assign(savedSampleRate_, normRate)) { changed = true; }
    if (assign(draftBackend_, normBackend)) { changed = true; }
    if (assign(draftDeviceName_, normDevice)) { changed = true; }
    if (assign(draftSampleRate_, normRate)) { changed = true; }
    setApplyError({});
    rebuildDeviceOptions();
    if (changed) {
        emit draftChanged();
    }
}

void AudioSettingsState::markApplied() {
    bool changed = assign(savedBackend_, draftBackend_);
    if (assign(savedDeviceName_, draftDeviceName_)) { changed = true; }
    if (assign(savedSampleRate_, draftSampleRate_)) { changed = true; }
    setApplyError({});
    rebuildDeviceOptions();
    if (changed) {
        emit draftChanged();
    }
}

void AudioSettingsState::setDevices(const QList<DeviceEntry> &devices, const QString &error) {
    bool changed = assign(devices_, devices);
    if (assign(deviceListError_, error)) { changed = true; }
    const QStringList oldLabels = deviceLabels_;
    const QStringList oldValues = deviceValues_;
    rebuildDeviceOptions();
    if (changed || oldLabels != deviceLabels_ || oldValues != deviceValues_) {
        emit devicesChanged();
    }
}

void AudioSettingsState::setLiveStatus(bool sessionActive, bool sessionPlaying, bool audioDeviceRunning,
                                       const QString &activeBackendText, const QString &activeDeviceText,
                                       int activeSampleRate, quint64 underruns, const QString &envDeviceOverride) {
    bool changed = assign(sessionActive_, sessionActive);
    if (assign(sessionPlaying_, sessionPlaying)) { changed = true; }
    if (assign(audioDeviceRunning_, audioDeviceRunning)) { changed = true; }
    if (assign(activeBackendText_, activeBackendText)) { changed = true; }
    if (assign(activeDeviceText_, activeDeviceText)) { changed = true; }
    if (assign(activeSampleRate_, activeSampleRate)) { changed = true; }
    if (assign(underruns_, underruns)) { changed = true; }
    if (assign(envDeviceOverride_, envDeviceOverride)) { changed = true; }
    if (changed) {
        emit statusChanged();
    }
}

void AudioSettingsState::setApplyError(const QString &error) {
    if (assign(applyError_, error)) {
        emit errorChanged();
    }
}

void AudioSettingsState::setAudioBackend(const QString &backend) {
    const QString normalized = normalizeBackend(backend);
    if (assign(draftBackend_, normalized)) {
        setApplyError({});
        emit draftChanged();
    }
}

void AudioSettingsState::setAudioDeviceName(const QString &deviceName) {
    const QString normalized = deviceName.trimmed();
    if (assign(draftDeviceName_, normalized)) {
        setApplyError({});
        rebuildDeviceOptions();
        emit draftChanged();
    }
}

void AudioSettingsState::setSampleRate(int sampleRate) {
    const int normalized = normalizeSampleRate(sampleRate);
    if (assign(draftSampleRate_, normalized)) {
        setApplyError({});
        emit draftChanged();
    }
}

void AudioSettingsState::rebuildDeviceOptions() {
    QStringList labels;
    QStringList values;
    labels.reserve(devices_.size() + 3);
    values.reserve(devices_.size() + 3);

    labels.append(tr("System Default"));
    values.append(QString{});

    QSet<QString> availableNames;
    for (const auto &device : devices_) {
        const QString name = device.name.trimmed();
        if (name.isEmpty() || availableNames.contains(name)) {
            continue;
        }
        availableNames.insert(name);
        labels.append(device.isDefault ? tr("%1 (Default)").arg(name) : name);
        values.append(name);
    }

    // Preserve a previously saved or selected offline/disconnected device with an
    // explicit "(unavailable)" tag so saved preferences are never silently lost.
    const auto appendIfUnavailable = [&](const QString &name) {
        if (!name.isEmpty() && !availableNames.contains(name)) {
            availableNames.insert(name);
            labels.append(tr("%1 (unavailable)").arg(name));
            values.append(name);
        }
    };
    appendIfUnavailable(savedDeviceName_);
    appendIfUnavailable(draftDeviceName_);

    const bool changed = (labels != deviceLabels_) || (values != deviceValues_);
    deviceLabels_ = std::move(labels);
    deviceValues_ = std::move(values);
    if (changed) {
        emit devicesChanged();
    }
}

}  // namespace nodetool::node_editor
