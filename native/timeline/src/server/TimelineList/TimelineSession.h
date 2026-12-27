#pragma once

// Owns the active document's AutosaveController and switches server timelines
// in place inside the open window without restarting the process.
//
// Thread affinity: UI thread only. Background server loads run on one owned
// Loader QThread at a time, which reads only value-captured ServerOpenOptions
// and writes its own ServerOpenResult. The UI thread consumes the result after
// QThread::finished. The destructor interrupts and waits on any running loader.

#include "model/TimelineModel.h"
#include "playback/PlaybackClock.h"
#include "server/AutosaveController.h"
#include "server/ServerTimelineProbe.h"
#include "server/TimelineHost.h"

#include <QObject>
#include <QPointer>
#include <QQuickWindow>
#include <QString>
#include <QThread>
#include <QUrl>

#include <concepts>
#include <functional>
#include <memory>

namespace nt::app {
class Preferences;
}

namespace nt::server {

class TimelineSession : public QObject {
    Q_OBJECT
    Q_PROPERTY(QObject* autosave READ autosave NOTIFY autosaveChanged)
    Q_PROPERTY(bool canSave READ canSave NOTIFY canSaveChanged)
    Q_PROPERTY(bool switching READ switching NOTIFY switchingChanged)
    Q_PROPERTY(QString switchError READ switchError NOTIFY switchErrorChanged)
    Q_PROPERTY(bool canSwitchInPlace READ canSwitchInPlace CONSTANT)

public:
    TimelineSession(TimelineModel& model, PlaybackClock& clock, QString cacheDir, bool cloudTimeline = false,
                    QObject* parent = nullptr);
    template <typename CacheLike>
        requires requires(const CacheLike& cache) {
            { cache.path() } -> std::convertible_to<QString>;
        }
    TimelineSession(TimelineModel& model, PlaybackClock& clock, const CacheLike& cache, bool cloudTimeline = false,
                    QObject* parent = nullptr)
        : TimelineSession(model, clock, QString(cache.path()), cloudTimeline, parent) {}
    ~TimelineSession() override;

    void setWindow(QQuickWindow* window);
    void setPreferences(nt::app::Preferences* preferences);
    // Optional host callbacks for app-only resources (local file saver, matte
    // resolver) that live outside timeline_qml.
    void setFlushLocalCallback(std::function<bool()> callback, std::function<QString()> error = {}) {
        m_flushLocal = std::move(callback);
        m_localSaveError = std::move(error);
        emit canSaveChanged();
    }
    void setAttachLocalCallback(std::function<void(const QString&)> callback) { m_attachLocal = std::move(callback); }
    void setRefreshMediaCallback(std::function<void()> callback) { m_refreshMedia = std::move(callback); }

    // Attaches the initial AutosaveController when serverSaveTarget() is set.
    void attachInitialServer(const QString& baseUpdatedAt);
    // Attaches host-backed autosave when starting directly on a local://timeline/<id> URI.
    void attachInitialHost(std::shared_ptr<TimelineHost> host, const QString& timelineId,
                           const QString& baseUpdatedAt);

    Q_INVOKABLE nt::server::SaveDocumentResult saveDocument();

    QObject* autosave() const { return m_autosave.get(); }
    AutosaveController* autosaveController() const { return m_autosave.get(); }
    bool canSave() const;
    bool switching() const { return m_switching; }
    QString switchError() const { return m_switchError; }
    bool canSwitchInPlace() const { return !m_cloudTimeline && !m_model.documentServiceActive(); }

    // Flushes the open document, fetches and probes the destination timeline
    // off the UI thread, and swaps it into the open window on success. On any
    // failure, leaves the open document untouched and emits switchFailed().
    bool switchToServerTimeline(const QUrl& server, const QString& timelineId, const QString& token,
                                const QString& expectedInstance, const QString& label,
                                nt::app::Preferences* preferences = nullptr);
    // Flushes the open document and switches to a timeline in the active local
    // or remote TimelineHost via Documents + MediaStore.
    bool switchToHostTimeline(std::shared_ptr<TimelineHost> host, const QString& timelineId, const QString& label,
                              nt::app::Preferences* preferences = nullptr);
    // Flushes the open document and loads a local .timeline.json file in place.
    // On any failure, leaves the open document untouched and emits switchFailed().
    bool switchToLocalFile(const QString& filePath, nt::app::Preferences* preferences = nullptr);

signals:
    void canSaveChanged();
    void autosaveChanged();
    void switchingChanged();
    void switchErrorChanged();
    void switched(const QString& timelineId);
    void switchFailed(const QString& error);

private:
    class Loader : public QThread {
    public:
        Loader(ServerOpenOptions options, QObject* parent) : QThread(parent), m_options(std::move(options)) {}
        ServerOpenResult result;

    protected:
        void run() override;

    private:
        ServerOpenOptions m_options;
    };

    void installAutosave(const SaveTarget& target, const QString& baseUpdatedAt);
    void installHostAutosave(std::shared_ptr<TimelineHost> host, const QString& timelineId, const QString& baseUpdatedAt);
    void teardownAutosave();
    void updateWindowTitle();
    void fail(const QString& error);
    void finishSwitch(const QUrl& server, const QString& timelineId, const QString& token, const QString& label,
                      QPointer<nt::app::Preferences> preferences, ServerOpenResult opened,
                      std::shared_ptr<TimelineHost> host = {});

    TimelineModel& m_model;
    PlaybackClock& m_clock;
    QString m_cacheDir;
    bool m_cloudTimeline = false;
    QPointer<QQuickWindow> m_window;
    QPointer<nt::app::Preferences> m_preferences;
    std::unique_ptr<AutosaveController> m_autosave;
    QPointer<Loader> m_loader;
    bool m_switching = false;
    QString m_switchError;
    std::function<bool()> m_flushLocal;
    std::function<QString()> m_localSaveError;
    std::function<void(const QString&)> m_attachLocal;
    std::function<void()> m_refreshMedia;
};

}  // namespace nt::server
