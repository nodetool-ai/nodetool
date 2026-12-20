// Audio Settings dialog and persistence tests:
// - Device list population (System Default, OS default tag, disconnected saved
//   device preservation with "(unavailable)"), Refresh re-enumeration
// - Sample rate (44100 / 48000) and audio mode (System Audio / Null) selection
// - QSettings round-trip persistence and NODETOOL_LIVE_AUDIO_DEVICE env override
// - Live Apply reopening an active live session preserving graph & play/pause
//   state, plus rollback + error banner when reopening on a bad device fails
// - Cancel discarding unsaved edits
// - Entry points: File > Audio Settings..., LiveTransportPanel button, action()
#include "interfaces/AudioSettingsState.h"
#include "interfaces/LiveSessionState.h"
#include "run/LiveSessionBackend.h"
#include "run/LiveSessionController.h"
#include "ui/EditorWindow.h"
#include "ui/LivePicturePanel.h"

#include <QAction>
#include <QApplication>
#include <QDialog>
#include <QImage>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMenu>
#include <QPainter>
#include <QQuickItem>
#include <QQuickWidget>
#include <QScopeGuard>
#include <QSettings>
#include <QtTest>
#include <atomic>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

using namespace nodetool;
using namespace nodetool::node_editor;

namespace {

QQuickItem *namedItem(QQuickItem *root, const QString &name) {
    if (!root) {
        return nullptr;
    }
    if (root->objectName() == name) {
        return root;
    }
    for (auto *child : root->childItems()) {
        if (auto *found = namedItem(child, name)) {
            return found;
        }
    }
    return nullptr;
}

void clickQuickItem(QQuickWidget *widget, QQuickItem *item) {
    QVERIFY(widget);
    QVERIFY(item);
    QTRY_VERIFY(item->isVisible() && item->width() > 0 && item->height() > 0);
    const QPoint pos = item->mapToScene(QPointF(item->width() / 2.0, item->height() / 2.0)).toPoint();
    QTest::mouseClick(widget, Qt::LeftButton, Qt::NoModifier, pos);
    QCoreApplication::processEvents();
}

struct FakeAudioTracker {
    std::atomic<int> openCount{0};
    std::atomic<int> liveInstances{0};
    std::mutex mutex;
    std::vector<LiveSessionOpenOptions> opens;
    std::string lastGraphJson;
    std::string failOnDeviceName;
    std::uint64_t underruns = 0;
};

class FakeAudioLiveSession final : public LiveSessionHandle {
public:
    FakeAudioLiveSession(std::shared_ptr<FakeAudioTracker> tracker, LiveSessionOpenOptions opts)
        : tracker_(std::move(tracker)), opts_(std::move(opts)) {
        tracker_->liveInstances.fetch_add(1);
        stats_.playing = opts_.startPlaying;
        stats_.audioDeviceRunning = opts_.startPlaying && opts_.audio == LiveAudioMode::System;
        stats_.underruns = tracker_->underruns;
        stats_.planRevision = 1;
        stats_.planSwaps = 1;
        stats_.framesRendered = 1;
        stats_.streamFrame = static_cast<std::uint64_t>(opts_.sampleRate);
    }

    ~FakeAudioLiveSession() override {
        tracker_->liveInstances.fetch_sub(1);
    }
    FakeAudioLiveSession(const FakeAudioLiveSession &) = delete;
    FakeAudioLiveSession &operator=(const FakeAudioLiveSession &) = delete;
    FakeAudioLiveSession(FakeAudioLiveSession &&) = delete;
    FakeAudioLiveSession &operator=(FakeAudioLiveSession &&) = delete;

    void update(std::string graphJson) override {
        std::lock_guard lock(mutex_);
        {
            std::lock_guard tlock(tracker_->mutex);
            tracker_->lastGraphJson = graphJson;
        }
        report_.revision += 1;
        report_.ok = true;
        report_.liveNodeIds = {"tone-1", "audio-out-1"};
        stats_.planRevision = report_.revision;
    }

    void setParam(std::string, std::string, std::string) override {}
    void play() override {
        std::lock_guard lock(mutex_);
        stats_.playing = true;
        stats_.audioDeviceRunning = opts_.audio == LiveAudioMode::System;
    }
    void pause() override {
        std::lock_guard lock(mutex_);
        stats_.playing = false;
        stats_.audioDeviceRunning = false;
    }
    void reset() override {}
    bool attachSurface(const LiveSurfaceTarget &, std::string *) override { return true; }
    void resizeSurface(int, int) override {}
    void detachSurface() override {}

    LiveSessionStatsSnapshot stats() const override {
        std::lock_guard lock(mutex_);
        return stats_;
    }

    LiveCompileReportSnapshot lastCompileReport() const override {
        std::lock_guard lock(mutex_);
        return report_;
    }

    bool waitForRevision(std::uint64_t revision, int) const override {
        std::lock_guard lock(mutex_);
        return report_.revision >= revision;
    }

    bool waitForSlotVersion(const std::string &, std::uint64_t, int) const override { return true; }
    bool readLastFrameRgba(std::vector<std::uint8_t> &, std::uint32_t &, std::uint32_t &, int) const override {
        return false;
    }

private:
    std::shared_ptr<FakeAudioTracker> tracker_;
    LiveSessionOpenOptions opts_;
    mutable std::mutex mutex_;
    LiveSessionStatsSnapshot stats_;
    LiveCompileReportSnapshot report_;
};

LiveSessionFactory makeFakeFactory(const std::shared_ptr<FakeAudioTracker> &tracker) {
    return [tracker](const std::shared_ptr<gr::GraphRunner> &,
                     const LiveSessionOpenOptions &opts,
                     std::string *error) -> std::unique_ptr<LiveSessionHandle> {
        {
            std::lock_guard lock(tracker->mutex);
            if (!tracker->failOnDeviceName.empty() && opts.audio == LiveAudioMode::System
                && opts.audioDeviceName == tracker->failOnDeviceName) {
                if (error) {
                    *error = "requested audio output device not found: " + opts.audioDeviceName;
                }
                return nullptr;
            }
            tracker->opens.push_back(opts);
        }
        tracker->openCount.fetch_add(1);
        return std::make_unique<FakeAudioLiveSession>(tracker, opts);
    };
}

QByteArray makeAudioSynthWorkflowJson() {
    const QJsonObject workflow{
        {"id", "audio-settings-test-wf"},
        {"name", "Live Synth"},
        {"graph", QJsonObject{
                      {"nodes", QJsonArray{
                                    QJsonObject{
                                        {"id", "tone-1"},
                                        {"type", "nodetool.audio.realtime.Oscillator"},
                                        {"data", QJsonObject{{"frequency", 220.0}, {"waveform", "sawtooth"}}},
                                        {"ui_properties", QJsonObject{{"position", QJsonObject{{"x", 120}, {"y", 140}}}, {"title", "Oscillator"}}},
                                    },
                                    QJsonObject{
                                        {"id", "audio-out-1"},
                                        {"type", "nodetool.audio.realtime.AudioOutput"},
                                        {"data", QJsonObject{{"gain", 0.5}}},
                                        {"ui_properties", QJsonObject{{"position", QJsonObject{{"x", 440}, {"y", 140}}}, {"title", "Audio Output"}}},
                                    },
                                }},
                      {"edges", QJsonArray{
                                    QJsonObject{
                                        {"id", "edge-1"},
                                        {"source", "tone-1"},
                                        {"sourceHandle", "audio"},
                                        {"target", "audio-out-1"},
                                        {"targetHandle", "audio"},
                                    },
                                }},
                  }},
    };
    return QJsonDocument(workflow).toJson(QJsonDocument::Compact);
}

void clearAudioQSettings() {
    QSettings settings;
    settings.remove(QStringLiteral("audio"));
    settings.sync();
}

}  // namespace

class AudioSettingsDialogTest : public QObject {
    Q_OBJECT
private slots:
    void init() {
        clearAudioQSettings();
        qunsetenv("NODETOOL_LIVE_AUDIO_DEVICE");
    }

    void cleanup() {
        clearAudioQSettings();
        qunsetenv("NODETOOL_LIVE_AUDIO_DEVICE");
    }

    void deviceListRefreshUnavailablePreservationAndQSettingsPersistence() {
        // Seed QSettings with a previously saved offline device.
        {
            QSettings s;
            s.setValue(QStringLiteral("audio/backend"), QStringLiteral("system"));
            s.setValue(QStringLiteral("audio/deviceName"), QStringLiteral("USB Audio Interface"));
            s.setValue(QStringLiteral("audio/sampleRate"), 48000);
            s.sync();
        }

        EditorWindow window;
        window.resize(1100, 740);
        window.show();
        QVERIFY(QTest::qWaitForWindowExposed(&window));

        std::atomic<int> enumCalls{0};
        std::vector<LiveAudioDeviceInfo> currentDevices = {
            {"MacBook Pro Speakers", true, 48000, 2},
            {"BlackHole 2ch", false, 44100, 2},
        };
        window.setAudioDeviceEnumerator([&](std::string *err) {
            if (err) { err->clear(); }
            enumCalls.fetch_add(1);
            return currentDevices;
        });

        // Open via File > Audio Settings… menu action.
        auto *fileMenu = window.findChild<QMenu *>(QStringLiteral("application-menu-file"));
        QVERIFY(fileMenu);
        QAction *audioAction = nullptr;
        for (auto *act : fileMenu->actions()) {
            if (act->text() == QStringLiteral("Audio Settings…")) {
                audioAction = act;
                break;
            }
        }
        QVERIFY(audioAction);
        audioAction->trigger();
        QCoreApplication::processEvents();

        auto *dialog = window.findChild<QDialog *>(QStringLiteral("audio-settings-dialog-host"));
        QVERIFY(dialog);
        QTRY_VERIFY(dialog->isVisible());
        auto *view = dialog->findChild<QQuickWidget *>(QStringLiteral("audio-settings-dialog-view"));
        QVERIFY(view);
        QVERIFY(view->rootObject());
        auto *state = dialog->findChild<AudioSettingsState *>();
        QVERIFY(state);

        // Verify device list: System Default + OS devices (marking default) + unavailable saved device.
        QCOMPARE(enumCalls.load(), 1);
        QCOMPARE(state->deviceCount(), 2);
        QCOMPARE(state->deviceLabels(),
                 (QStringList{QStringLiteral("System Default"),
                              QStringLiteral("MacBook Pro Speakers (Default)"),
                              QStringLiteral("BlackHole 2ch"),
                              QStringLiteral("USB Audio Interface (unavailable)")}));
        QCOMPARE(state->deviceValues(),
                 (QStringList{QString{},
                              QStringLiteral("MacBook Pro Speakers"),
                              QStringLiteral("BlackHole 2ch"),
                              QStringLiteral("USB Audio Interface")}));
        QCOMPARE(state->audioDeviceName(), QStringLiteral("USB Audio Interface"));
        QCOMPARE(state->sampleRate(), 48000);
        QCOMPARE(state->audioBackend(), QStringLiteral("system"));
        QVERIFY(!state->dirty());

        // Hot-plug a new device and re-plug the previously unavailable interface, then click Refresh.
        currentDevices.push_back({"Studio Headphones", false, 48000, 2});
        currentDevices.push_back({"USB Audio Interface", false, 48000, 2});
        auto *refreshBtn = namedItem(view->rootObject(), QStringLiteral("audio-settings-refresh"));
        clickQuickItem(view, refreshBtn);

        QCOMPARE(enumCalls.load(), 2);
        QCOMPARE(state->deviceCount(), 4);
        QVERIFY(state->deviceLabels().contains(QStringLiteral("Studio Headphones")));
        QVERIFY(state->deviceLabels().contains(QStringLiteral("USB Audio Interface")));
        QVERIFY(!state->deviceLabels().contains(QStringLiteral("USB Audio Interface (unavailable)")));

        // Select BlackHole 2ch and 44100 Hz, then click OK.
        state->setAudioDeviceName(QStringLiteral("BlackHole 2ch"));
        auto *rate441 = namedItem(view->rootObject(), QStringLiteral("audio-settings-rate-44100"));
        clickQuickItem(view, rate441);
        QVERIFY(state->dirty());

        auto *okBtn = namedItem(view->rootObject(), QStringLiteral("audio-settings-ok"));
        clickQuickItem(view, okBtn);
        QTRY_VERIFY(!window.findChild<QDialog *>(QStringLiteral("audio-settings-dialog-host")));

        // Verify QSettings round-trip on a fresh EditorWindow.
        EditorWindow secondWindow;
        const AudioPreferences reloaded = secondWindow.audioPreferences();
        QCOMPARE(reloaded.backend, QStringLiteral("system"));
        QCOMPARE(reloaded.deviceName, QStringLiteral("BlackHole 2ch"));
        QCOMPARE(reloaded.sampleRate, 44100);
    }

    void liveApplyReopensPreservingGraphPlayPauseAndRollbackOnError() {
        EditorWindow window;
        window.resize(1200, 780);
        window.show();
        QVERIFY(QTest::qWaitForWindowExposed(&window));

        // Load a live audio synth workflow into a temp file.
        QTemporaryDir tempDir;
        QVERIFY(tempDir.isValid());
        const QString wfPath = tempDir.filePath(QStringLiteral("live-synth.json"));
        {
            QFile f(wfPath);
            QVERIFY(f.open(QIODevice::WriteOnly));
            f.write(makeAudioSynthWorkflowJson());
        }
        QVERIFY(window.openFile(wfPath));

        auto tracker = std::make_shared<FakeAudioTracker>();
        tracker->underruns = 2;
        window.setLiveSessionFactory(makeFakeFactory(tracker));
        LiveSessionPreferences testPrefs = window.liveSessionController()->preferences();
        testPrefs.suppressSystemAudioOffscreen = false;
        window.setLiveSessionPreferences(testPrefs);

        window.setAudioDeviceEnumerator([](std::string *err) {
            if (err) { err->clear(); }
            return std::vector<LiveAudioDeviceInfo>{
                {"MacBook Pro Speakers", true, 48000, 2},
                {"BlackHole 2ch", false, 44100, 2},
                {"Broken Device", false, 48000, 2},
            };
        });

        QVERIFY(window.openLiveSession());
        QTRY_VERIFY(window.liveSessionActive());
        QCOMPARE(tracker->openCount.load(), 1);
        QVERIFY(window.liveSessionController()->isPlaying());
        QCOMPARE(window.liveSessionController()->activeSampleRate(), 44100);
        QCOMPARE(window.liveSessionController()->activeAudioMode(), LiveAudioMode::System);
        const std::string initialGraphJson = [&] {
            std::lock_guard lock(tracker->mutex);
            return tracker->lastGraphJson;
        }();
        QVERIFY(!initialGraphJson.empty());

        // Open Audio Settings via the LiveTransportPanel icon button.
        auto *livePanel = window.livePicturePanel();
        QVERIFY(livePanel);
        auto *transportWidget = livePanel->findChild<QQuickWidget *>(QStringLiteral("live-transport-panel"));
        QVERIFY(transportWidget);
        auto *transportAudioBtn = namedItem(transportWidget->rootObject(), QStringLiteral("live-audio-settings"));
        clickQuickItem(transportWidget, transportAudioBtn);

        auto *dialog = window.findChild<QDialog *>(QStringLiteral("audio-settings-dialog-host"));
        QVERIFY(dialog);
        QTRY_VERIFY(dialog->isVisible());
        auto *view = dialog->findChild<QQuickWidget *>(QStringLiteral("audio-settings-dialog-view"));
        QVERIFY(view);
        auto *state = dialog->findChild<AudioSettingsState *>();
        QVERIFY(state);

        // Live Status card reflects active playing session.
        QVERIFY(state->sessionActive());
        QVERIFY(state->sessionPlaying());
        QVERIFY(state->audioDeviceRunning());
        QCOMPARE(state->activeSampleRate(), 44100);
        QCOMPARE(state->underruns(), quint64{2});

        // Switch device to BlackHole 2ch and sample rate to 48000 Hz, click Apply.
        state->setAudioDeviceName(QStringLiteral("BlackHole 2ch"));
        clickQuickItem(view, namedItem(view->rootObject(), QStringLiteral("audio-settings-rate-48000")));
        QVERIFY(state->dirty());

        // Optional screenshot capture of the open Audio Settings dialog over the canvas.
        const QString shotPath = qEnvironmentVariable("NT_AUDIO_SETTINGS_SCREENSHOT_PATH");
        if (!shotPath.isEmpty()) {
            QCoreApplication::processEvents();
            QTest::qWait(50);
            QImage canvasShot = window.grab().toImage();
            QImage dialogShot = dialog->grab().toImage();
            if (!canvasShot.isNull() && !dialogShot.isNull()) {
                QPainter painter(&canvasShot);
                // Dim canvas slightly behind modal dialog for clarity.
                painter.fillRect(canvasShot.rect(), QColor(0, 0, 0, 110));
                const QPoint pos((canvasShot.width() - dialogShot.width()) / 2,
                                 (canvasShot.height() - dialogShot.height()) / 2);
                painter.drawImage(pos, dialogShot);
                painter.end();
                QVERIFY(canvasShot.save(shotPath));
            }
        }

        clickQuickItem(view, namedItem(view->rootObject(), QStringLiteral("audio-settings-apply")));

        // Verify live session reopened preserving graph and playing state.
        QCOMPARE(tracker->openCount.load(), 2);
        QCOMPARE(tracker->liveInstances.load(), 1);
        QVERIFY(window.liveSessionActive());
        QVERIFY(window.liveSessionController()->isPlaying());
        QCOMPARE(window.liveSessionController()->activeSampleRate(), 48000);
        QCOMPARE(window.liveSessionController()->activeAudioDeviceName(), std::string("BlackHole 2ch"));
        QCOMPARE(state->activeSampleRate(), 48000);
        QCOMPARE(state->activeDeviceText(), QStringLiteral("BlackHole 2ch"));
        QVERIFY(!state->dirty());
        {
            std::lock_guard lock(tracker->mutex);
            QCOMPARE(tracker->lastGraphJson, initialGraphJson);
            QCOMPARE(tracker->opens.back().sampleRate, 48000);
            QCOMPARE(tracker->opens.back().audioDeviceName, std::string("BlackHole 2ch"));
            QVERIFY(tracker->opens.back().startPlaying);
        }

        // Pause the live session, switch to Null mode, and click Apply -> preserves paused state!
        window.liveSessionController()->pause();
        QVERIFY(!window.liveSessionController()->isPlaying());
        clickQuickItem(view, namedItem(view->rootObject(), QStringLiteral("audio-settings-mode-null")));
        clickQuickItem(view, namedItem(view->rootObject(), QStringLiteral("audio-settings-apply")));

        QCOMPARE(tracker->openCount.load(), 3);
        QVERIFY(window.liveSessionActive());
        QVERIFY(!window.liveSessionController()->isPlaying());
        QCOMPARE(window.liveSessionController()->activeAudioMode(), LiveAudioMode::Null);
        QCOMPARE(state->activeBackendText(), QStringLiteral("Null / Silent"));
        {
            std::lock_guard lock(tracker->mutex);
            QCOMPARE(tracker->opens.back().audio, LiveAudioMode::Null);
            QVERIFY(!tracker->opens.back().startPlaying);
        }

        // Negative check: switch back to System Audio on a failing device -> rolls back & shows error.
        {
            std::lock_guard lock(tracker->mutex);
            tracker->failOnDeviceName = "Broken Device";
        }
        clickQuickItem(view, namedItem(view->rootObject(), QStringLiteral("audio-settings-mode-system")));
        state->setAudioDeviceName(QStringLiteral("Broken Device"));
        clickQuickItem(view, namedItem(view->rootObject(), QStringLiteral("audio-settings-apply")));

        QVERIFY(!state->applyError().isEmpty());
        auto *errBanner = namedItem(view->rootObject(), QStringLiteral("audio-settings-error"));
        QVERIFY(errBanner && errBanner->isVisible());
        // Session rolled back to Null and QSettings still holds "null" / "BlackHole 2ch".
        QVERIFY(window.liveSessionActive());
        QCOMPARE(window.liveSessionController()->activeAudioMode(), LiveAudioMode::Null);
        QCOMPARE(window.audioPreferences().backend, QStringLiteral("null"));
        QCOMPARE(window.audioPreferences().deviceName, QStringLiteral("BlackHole 2ch"));

        // Cancel discards the unsaved failing draft and closes the dialog.
        clickQuickItem(view, namedItem(view->rootObject(), QStringLiteral("audio-settings-cancel")));
        QTRY_VERIFY(!window.findChild<QDialog *>(QStringLiteral("audio-settings-dialog-host")));
        QCOMPARE(window.audioPreferences().backend, QStringLiteral("null"));
        QCOMPARE(window.audioPreferences().deviceName, QStringLiteral("BlackHole 2ch"));

        window.closeLiveSession();
        QCOMPARE(tracker->liveInstances.load(), 0);
    }

    void cancelDiscardsUnsavedEditsAndEnvVarOverridesDevice() {
        EditorWindow window;
        window.resize(1000, 700);
        window.show();
        QVERIFY(QTest::qWaitForWindowExposed(&window));

        // Persist initial known values.
        QVERIFY(window.applyAudioPreferences({QStringLiteral("system"), QStringLiteral("MacBook Pro Speakers"), 44100}));

        window.setAudioDeviceEnumerator([](std::string *err) {
            if (err) { err->clear(); }
            return std::vector<LiveAudioDeviceInfo>{
                {"MacBook Pro Speakers", true, 44100, 2},
                {"BlackHole 2ch", false, 48000, 2},
            };
        });

        window.action(QStringLiteral("Audio settings"));
        auto *dialog = window.findChild<QDialog *>(QStringLiteral("audio-settings-dialog-host"));
        QVERIFY(dialog);
        QTRY_VERIFY(dialog->isVisible());
        auto *view = dialog->findChild<QQuickWidget *>(QStringLiteral("audio-settings-dialog-view"));
        auto *state = dialog->findChild<AudioSettingsState *>();
        QVERIFY(view && state);

        // Edit everything in draft, then Cancel.
        clickQuickItem(view, namedItem(view->rootObject(), QStringLiteral("audio-settings-mode-null")));
        state->setAudioDeviceName(QStringLiteral("BlackHole 2ch"));
        clickQuickItem(view, namedItem(view->rootObject(), QStringLiteral("audio-settings-rate-48000")));
        QVERIFY(state->dirty());

        clickQuickItem(view, namedItem(view->rootObject(), QStringLiteral("audio-settings-cancel")));
        QTRY_VERIFY(!window.findChild<QDialog *>(QStringLiteral("audio-settings-dialog-host")));

        // Saved preferences remain unchanged.
        const AudioPreferences saved = window.audioPreferences();
        QCOMPARE(saved.backend, QStringLiteral("system"));
        QCOMPARE(saved.deviceName, QStringLiteral("MacBook Pro Speakers"));
        QCOMPARE(saved.sampleRate, 44100);

        // Verify NODETOOL_LIVE_AUDIO_DEVICE still overrides saved device when explicitly set.
        qputenv("NODETOOL_LIVE_AUDIO_DEVICE", "CI Override Device");
        QTemporaryDir tempDir;
        QVERIFY(tempDir.isValid());
        const QString wfPath = tempDir.filePath(QStringLiteral("env-override.json"));
        {
            QFile f(wfPath);
            QVERIFY(f.open(QIODevice::WriteOnly));
            f.write(makeAudioSynthWorkflowJson());
        }
        QVERIFY(window.openFile(wfPath));

        auto tracker = std::make_shared<FakeAudioTracker>();
        window.setLiveSessionFactory(makeFakeFactory(tracker));
        LiveSessionPreferences testPrefs = window.liveSessionController()->preferences();
        testPrefs.suppressSystemAudioOffscreen = false;
        window.setLiveSessionPreferences(testPrefs);

        QVERIFY(window.openLiveSession());
        QTRY_VERIFY(window.liveSessionActive());
        {
            std::lock_guard lock(tracker->mutex);
            QCOMPARE(tracker->opens.back().audioDeviceName, std::string("CI Override Device"));
        }
        window.closeLiveSession();
    }
};

QTEST_MAIN(AudioSettingsDialogTest)
#include "AudioSettingsDialogTest.moc"
