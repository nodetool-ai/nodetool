#include "EditorWindow.h"

#include "interfaces/AudioSettingsState.h"
#include "run/LiveSessionBackend.h"
#include "run/LiveSessionController.h"

#include <QApplication>
#include <QDialog>
#include <QPointer>
#include <QQuickItem>
#include <QQuickWidget>
#include <QScreen>
#include <QSettings>
#include <QVBoxLayout>
#include <algorithm>
#include <string>

namespace nodetool {
namespace {

constexpr auto kAudioBackendKey = "audio/backend";
constexpr auto kAudioDeviceNameKey = "audio/deviceName";
constexpr auto kAudioSampleRateKey = "audio/sampleRate";

AudioPreferences normalizeAudioPreferences(AudioPreferences prefs) {
    prefs.backend = node_editor::AudioSettingsState::normalizeBackend(prefs.backend);
    prefs.deviceName = prefs.deviceName.trimmed();
    prefs.sampleRate = node_editor::AudioSettingsState::normalizeSampleRate(prefs.sampleRate);
    return prefs;
}

AudioPreferences loadFromQSettings() {
    QSettings settings;
    AudioPreferences prefs;
    prefs.backend = settings.value(QLatin1String(kAudioBackendKey), QStringLiteral("system")).toString();
    prefs.deviceName = settings.value(QLatin1String(kAudioDeviceNameKey), QString{}).toString();
    prefs.sampleRate = settings.value(QLatin1String(kAudioSampleRateKey), 44100).toInt();
    return normalizeAudioPreferences(std::move(prefs));
}

void saveToQSettings(const AudioPreferences &prefs) {
    const AudioPreferences normalized = normalizeAudioPreferences(prefs);
    QSettings settings;
    settings.setValue(QLatin1String(kAudioBackendKey), normalized.backend);
    settings.setValue(QLatin1String(kAudioDeviceNameKey), normalized.deviceName);
    settings.setValue(QLatin1String(kAudioSampleRateKey), normalized.sampleRate);
    settings.sync();
}

void applyPreferencesToLive(const AudioPreferences &audio, node_editor::LiveSessionPreferences &live) {
    const AudioPreferences normalized = normalizeAudioPreferences(audio);
    if (normalized.backend == QLatin1String("null")) {
        live.audioMode = node_editor::LiveAudioMode::Null;
    } else {
        live.audioMode = std::nullopt;
    }
    live.audioDeviceName = normalized.deviceName.toStdString();
    live.sampleRate = normalized.sampleRate;
}

QList<node_editor::AudioSettingsState::DeviceEntry> toDeviceEntries(
    const std::vector<node_editor::LiveAudioDeviceInfo> &raw) {
    QList<node_editor::AudioSettingsState::DeviceEntry> entries;
    entries.reserve(static_cast<qsizetype>(raw.size()));
    for (const auto &device : raw) {
        node_editor::AudioSettingsState::DeviceEntry entry;
        entry.name = QString::fromStdString(device.name);
        entry.isDefault = device.isDefault;
        entry.defaultSampleRate = device.defaultSampleRate;
        entry.channels = device.channels;
        entries.push_back(std::move(entry));
    }
    return entries;
}

}  // namespace

void EditorWindow::setAudioSettingsStore(std::function<AudioPreferences()> load,
                                         std::function<void(const AudioPreferences &)> save) {
    auto *root = tabOwner_ ? tabOwner_ : this;
    root->loadAudioPreferences_ = std::move(load);
    root->saveAudioPreferences_ = std::move(save);
}

void EditorWindow::setAudioDeviceEnumerator(node_editor::AudioDeviceEnumerator enumerator) {
    auto *root = tabOwner_ ? tabOwner_ : this;
    root->audioDeviceEnumerator_ = std::move(enumerator);
}

AudioPreferences EditorWindow::audioPreferences() const {
    const auto *root = tabOwner_ ? tabOwner_ : this;
    if (root->loadAudioPreferences_) {
        return normalizeAudioPreferences(root->loadAudioPreferences_());
    }
    return loadFromQSettings();
}

void EditorWindow::seedLiveControllerAudioPreferences(node_editor::LiveSessionController &controller) const {
    auto livePrefs = controller.preferences();
    applyPreferencesToLive(audioPreferences(), livePrefs);
    controller.setPreferences(livePrefs);
}

bool EditorWindow::applyAudioPreferences(const AudioPreferences &preferences, QString *error) {
    auto *root = tabOwner_ ? tabOwner_ : this;
    const AudioPreferences normalized = normalizeAudioPreferences(preferences);

    QList<EditorWindow *> targets;
    if (!root->tabs_.isEmpty()) {
        targets = root->tabs_;
    } else {
        targets.append(root);
    }

    // Apply to any active live session first so a failing device switch rolls back
    // without overwriting saved settings.
    for (auto *tab : targets) {
        if (!tab || !tab->liveController_ || !tab->liveController_->isActive()) {
            continue;
        }
        auto updated = tab->liveController_->preferences();
        applyPreferencesToLive(normalized, updated);
        QString applyErr;
        if (!tab->liveController_->applyAudioPreferences(updated, &applyErr)) {
            if (error) {
                *error = applyErr.isEmpty() ? tr("Failed to apply audio settings to the active live session.") : applyErr;
            }
            return false;
        }
    }

    // Update idle controllers on all tabs so their next open() uses the saved values.
    for (auto *tab : targets) {
        if (!tab || !tab->liveController_ || tab->liveController_->isActive()) {
            continue;
        }
        auto updated = tab->liveController_->preferences();
        applyPreferencesToLive(normalized, updated);
        tab->liveController_->setPreferences(updated);
    }

    if (root->saveAudioPreferences_) {
        root->saveAudioPreferences_(normalized);
    } else {
        saveToQSettings(normalized);
    }
    return true;
}

void EditorWindow::showAudioSettingsDialog() {
    if (!tabOwner_) {
        if (activeEditor_) {
            activeEditor_->showAudioSettingsDialog();
        }
        return;
    }
    if (!engine_) {
        return;
    }
    auto *root = tabOwner_;
    if (root->audioSettingsDialog_) {
        root->audioSettingsDialog_->raise();
        root->audioSettingsDialog_->activateWindow();
        return;
    }

    auto *dialog = new QDialog(this);  // NOLINT(cppcoreguidelines-owning-memory): parented to EditorWindow
    root->audioSettingsDialog_ = dialog;
    dialog->setObjectName(QStringLiteral("audio-settings-dialog-host"));
    dialog->setWindowTitle(tr("Audio Settings"));
    dialog->setAttribute(Qt::WA_DeleteOnClose);
    dialog->setModal(true);

    auto *quick = new QQuickWidget(engine_, dialog);  // NOLINT(cppcoreguidelines-owning-memory): parented to dialog
    quick->setObjectName(QStringLiteral("audio-settings-dialog-view"));
    quick->setResizeMode(QQuickWidget::SizeRootObjectToView);

    // Parent state to quick so ~QQuickWidget tears down the QML root before state is destroyed.
    auto *state = new node_editor::AudioSettingsState(quick);  // NOLINT(cppcoreguidelines-owning-memory): parented to quick
    const AudioPreferences initial = audioPreferences();
    state->setSavedSettings(initial.backend, initial.deviceName, initial.sampleRate);

    const QPointer<EditorWindow> self(this);
    const QPointer<EditorWindow> guardedRoot(root);
    const QPointer<node_editor::AudioSettingsState> guardedState(state);
    const QPointer<QDialog> guardedDialog(dialog);

    const auto refreshDevices = [guardedRoot, guardedState]() {
        if (!guardedRoot || !guardedState) {
            return;
        }
        std::string err;
        const auto devices = guardedRoot->audioDeviceEnumerator_
                                 ? guardedRoot->audioDeviceEnumerator_(&err)
                                 : node_editor::listGraphRunnerAudioOutputDevices(&err);
        guardedState->setDevices(toDeviceEntries(devices), QString::fromStdString(err));
    };

    const auto syncLiveStatus = [self, guardedState]() {
        if (!self || !guardedState) {
            return;
        }
        const QString envOverride = qEnvironmentVariable("NODETOOL_LIVE_AUDIO_DEVICE").trimmed();
        const auto *ctrl = self->liveController_.get();
        const bool active = ctrl && ctrl->isActive();
        if (!active) {
            const AudioPreferences saved = self->audioPreferences();
            const QString backendText = saved.backend == QLatin1String("null")
                                            ? tr("Null / Silent")
                                            : tr("System Audio");
            const QString deviceText = saved.backend == QLatin1String("null")
                                           ? tr("Silent (Null)")
                                           : (!envOverride.isEmpty()
                                                  ? envOverride
                                                  : (saved.deviceName.isEmpty() ? tr("System Default") : saved.deviceName));
            guardedState->setLiveStatus(false, false, false, backendText, deviceText, saved.sampleRate, 0, envOverride);
            return;
        }
        const bool playing = self->liveSessionState_.playing();
        const bool deviceRunning = self->liveSessionState_.audioDeviceRunning() || ctrl->audioDeviceRunning();
        const quint64 underruns = self->liveSessionState_.underruns();
        const bool isSystem = ctrl->activeAudioMode() == node_editor::LiveAudioMode::System;
        const QString backendText = isSystem ? tr("System Audio") : tr("Null / Silent");
        const QString activeDev = QString::fromStdString(ctrl->activeAudioDeviceName());
        const QString deviceText = !isSystem
                                       ? tr("Silent (Null)")
                                       : (activeDev.isEmpty() ? tr("System Default") : activeDev);
        guardedState->setLiveStatus(true, playing, deviceRunning, backendText, deviceText,
                                    ctrl->activeSampleRate(), underruns, envOverride);
    };

    refreshDevices();
    syncLiveStatus();

    connect(&liveSessionState_, &node_editor::LiveSessionState::stateChanged, dialog, syncLiveStatus);
    connect(&liveSessionState_, &node_editor::LiveSessionState::statsChanged, dialog, syncLiveStatus);

    connect(state, &node_editor::AudioSettingsState::refreshRequested, dialog, refreshDevices);
    connect(state, &node_editor::AudioSettingsState::cancelRequested, dialog, &QDialog::reject);

    const auto tryApply = [self, guardedState, syncLiveStatus]() -> bool {
        if (!self || !guardedState) {
            return false;
        }
        AudioPreferences next;
        next.backend = guardedState->audioBackend();
        next.deviceName = guardedState->audioDeviceName();
        next.sampleRate = guardedState->sampleRate();
        QString err;
        if (!self->applyAudioPreferences(next, &err)) {
            guardedState->setApplyError(err);
            syncLiveStatus();
            return false;
        }
        guardedState->markApplied();
        syncLiveStatus();
        return true;
    };

    connect(state, &node_editor::AudioSettingsState::applyRequested, dialog, [tryApply]() {
        (void)tryApply();
    });
    connect(state, &node_editor::AudioSettingsState::applyAndCloseRequested, dialog,
            [guardedState, guardedDialog, tryApply]() {
                if (!guardedState || !guardedDialog) {
                    return;
                }
                if (guardedState->dirty() && !tryApply()) {
                    return;
                }
                guardedDialog->accept();
            });

    quick->setInitialProperties({{QStringLiteral("settings"), QVariant::fromValue(state)}});
    quick->setSource(QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/NodeEditor/AudioSettingsDialog.qml")));
    if (!quick->rootObject()) {
        dialog->deleteLater();
        return;
    }

    auto *layout = new QVBoxLayout(dialog);  // NOLINT(cppcoreguidelines-owning-memory): parented to dialog
    layout->setContentsMargins(0, 0, 0, 0);
    layout->addWidget(quick);

    const QSize targetSize(480, 500);
    dialog->setMinimumSize(440, 440);
    dialog->resize(targetSize);
    if (isVisible() && width() > 0 && height() > 0) {
        const QPoint center = mapToGlobal(rect().center());
        QPoint origin = center - QPoint(dialog->width() / 2, dialog->height() / 2);
        if (const auto *scr = screen()) {
            const QRect area = scr->availableGeometry();
            origin.setX(std::clamp(origin.x(), area.left(), std::max(area.left(), area.right() - dialog->width())));
            origin.setY(std::clamp(origin.y(), area.top(), std::max(area.top(), area.bottom() - dialog->height())));
        }
        dialog->move(origin);
    }

    const QPointer<QWidget> trigger(QApplication::focusWidget());
    connect(dialog, &QDialog::finished, dialog, [trigger, self]() {
        if (trigger && trigger->isVisible() && trigger->isEnabled()) {
            trigger->setFocus(Qt::OtherFocusReason);
        } else if (self) {
            self->focusCanvas();
        }
    });

    dialog->show();
    quick->setFocus(Qt::PopupFocusReason);
    QMetaObject::invokeMethod(quick->rootObject(), "activate");
}

}  // namespace nodetool
