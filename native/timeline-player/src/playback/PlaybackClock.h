#pragma once

#include "audio/AudioCpuMeter.h"
#include "playback/AudioClockFeed.h"

#include <QObject>
#include <QString>
#include <QTimer>
#include <QtQmlIntegration/qqmlintegration.h>

#include <cstdint>
#include <functional>
#include <mutex>

// The transport. While playing, the current time comes from one of two
// clocks (DESIGN.md D20, D21):
//   - the audio device, when an AudioClockFeed is attached and its device
//     runs at a forward rate. The playhead is then the audible position:
//     the frames the device rendered, interpolated to now, minus the output
//     latency.
//   - the monotonic clock otherwise.
// Play, seek, a rate change, a device change, and each switch between the
// two clocks set a new anchor at the current timeline time, so the playhead
// never jumps. `currentTimeMs()` is exact whenever it is read. The `time`
// property is the value at the last `tick()`; QML drives `tick()` once per
// frame. Only the playhead and the timecode bind to it, never the track list.
// Thread affinity: UI thread only, with one exception. The render thread calls
// currentTimeMs(), seekSerial(), playing() and rate() from synchronize() while
// the UI thread is blocked. The audio callback never touches this object: it
// exchanges state with the clock only through the AudioClockFeed seqlocks.
class PlaybackClock : public QObject {
    Q_OBJECT
    QML_ELEMENT
    QML_UNCREATABLE("Owned by the host or by TimelinePlayerController")
    Q_PROPERTY(double time READ time NOTIFY timeChanged)
    Q_PROPERTY(bool playing READ playing NOTIFY playingChanged)
    Q_PROPERTY(double durationMs READ durationMs WRITE setDurationMs NOTIFY durationMsChanged)
    Q_PROPERTY(bool loop READ loop WRITE setLoop NOTIFY loopChanged)
    Q_PROPERTY(double rate READ rate WRITE setRate NOTIFY rateChanged)
    Q_PROPERTY(double rangeInMs READ rangeInMs WRITE setRangeIn NOTIFY rangeChanged)
    Q_PROPERTY(double rangeOutMs READ rangeOutMs WRITE setRangeOut NOTIFY rangeChanged)
    Q_PROPERTY(double fps READ fps WRITE setFps NOTIFY fpsChanged)
    Q_PROPERTY(bool playingInToOut READ playingInToOut NOTIFY playingInToOutChanged)
    Q_PROPERTY(bool scrubAudio READ scrubAudio WRITE setScrubAudio NOTIFY scrubAudioChanged)
    Q_PROPERTY(bool keepShuttlePitch READ keepShuttlePitch WRITE setKeepShuttlePitch NOTIFY keepShuttlePitchChanged)
    Q_PROPERTY(bool audioMaster READ audioMaster NOTIFY audioMasterChanged)
    Q_PROPERTY(double audioCpuLoad READ audioCpuLoad NOTIFY audioCpuChanged)
    Q_PROPERTY(double audioCpuPeak READ audioCpuPeak NOTIFY audioCpuChanged)
    Q_PROPERTY(qint64 audioDropouts READ audioDropouts NOTIFY audioCpuChanged)
    Q_PROPERTY(bool stopOnAudioOverload READ stopOnAudioOverload WRITE setStopOnAudioOverload NOTIFY stopOnAudioOverloadChanged)
    Q_PROPERTY(QString audioOverloadNotice READ audioOverloadNotice NOTIFY audioOverloadNoticeChanged)
    Q_PROPERTY(double audioCpuWarnThreshold READ audioCpuWarnThreshold CONSTANT)
    Q_PROPERTY(double audioCpuErrorThreshold READ audioCpuErrorThreshold CONSTANT)

public:
    explicit PlaybackClock(QObject* parent = nullptr);

    double time() const { return m_timeMs; }
    bool playing() const { return m_playing; }
    double durationMs() const { return m_durationMs; }
    void setDurationMs(double ms);
    bool loop() const { return m_loop; }
    void setLoop(bool loop);
    double rate() const { return m_rate; }
    void setRate(double rate);
    bool scrubAudio() const;
    void setScrubAudio(bool enabled);
    bool keepShuttlePitch() const;
    void setKeepShuttlePitch(bool enabled);
    double rangeInMs() const { return m_rangeInMs; }
    double rangeOutMs() const { return m_rangeOutMs; }
    double fps() const { return m_fps; }
    void setFps(double fps);
    bool playingInToOut() const { return m_playingInToOut; }
    // True while the audio device is the master clock.
    bool audioMaster() const;
    // Audio callback CPU load (smoothed 0..1+; peak since last read; total underruns/xruns).
    double audioCpuLoad() const { return m_audioCpuLoad; }
    double audioCpuPeak() const { return m_audioCpuPeak; }
    qint64 audioDropouts() const { return m_audioDropouts; }
    bool stopOnAudioOverload() const { return m_stopOnAudioOverload; }
    void setStopOnAudioOverload(bool enabled);
    QString audioOverloadNotice() const { return m_audioOverloadNotice; }
    Q_INVOKABLE void clearAudioOverloadNotice();
    static constexpr double audioCpuWarnThreshold() { return nt::audio::AudioCpuThresholds::kWarnLoad; }
    static constexpr double audioCpuErrorThreshold() { return nt::audio::AudioCpuThresholds::kErrorLoad; }
    // Reads the attached AudioClockFeed's atomic CPU meter and evaluates overload stop.
    // Driven on the GUI thread at ~10 Hz while a feed is attached; callable directly in tests.
    void pollAudioCpu();

    // The time now. Safe to call from the render thread while the GUI thread
    // is blocked in synchronize().
    double currentTimeMs() const;
    std::uint64_t seekSerial() const;

    // Attach the audio device's clock state, or detach it with nullptr.
    void setAudioFeed(nt::playback::AudioClockFeed* feed);
    // Replace the monotonic clock (nanoseconds), for tests.
    void setNowSource(std::function<std::int64_t()> nowNs);

public slots:
    void play();
    void pause();
    void toggle();
    void stop();
    void playInToOut();
    // Plays once from `fromMs` to `toMs` at normal speed without touching the
    // marks, then stops at `restMs`, or at `toMs` when it is negative. With
    // `looping` it returns to `fromMs` at `toMs` until stopped. Any pause,
    // shuttle or in-to-out play ends it.
    void playSpan(double fromMs, double toMs, double restMs = -1.0, bool looping = false);
    void shuttle(int direction);
    void shuttleStop();
    void setRangeIn(double ms);
    void setRangeOut(double ms);
    void clearRange();
    void seek(double ms);
    // A seek made while dragging the playhead. While paused it also plays a short burst of audio.
    Q_INVOKABLE void scrub(double ms);
    // Samples the clock into `time` and applies clock switches. Call once
    // per frame.
    void tick();

signals:
    void aboutToSeek(double fromMs);
    void scrubAudioChanged();
    void keepShuttlePitchChanged();
    void timeChanged();
    void playingChanged();
    void durationMsChanged();
    void loopChanged();
    void rateChanged();
    void audioMasterChanged();
    void rangeChanged();
    void fpsChanged();
    void playingInToOutChanged();
    // A drag of the playhead is about to seek. While paused it also plays a burst of audio.
    void scrubRequested();
    void audioCpuChanged();
    void stopOnAudioOverloadChanged();
    void audioOverloadNoticeChanged();
    void audioOverloadStopped(const QString& reason, qint64 dropouts);

private:
    enum class Source { Monotonic, Audio };

    double clampTime(double ms) const;
    // Refresh the active playback bounds after transport or range changes.
    void updateBoundsLocked();
    double resolveStartLocked(double ms) const;
    double boundedTimeLocked(double ms) const;
    // Raw timeline time at `nowNs` from the active source, not clamped.
    // Caller holds m_mutex.
    double rawTimeLocked(std::int64_t nowNs) const;
    bool audioUsable(const nt::playback::DeviceInfo& device) const;
    // Set both anchors at `ms`: the monotonic one directly, the audio one
    // with a seek command when the device is usable. Caller holds m_mutex.
    void anchorLocked(double ms, std::int64_t nowNs);
    void sendCommandLocked(bool seek, double seekMs, std::int64_t nowNs);
    // Whether the device crosses the loop itself (MUSIC-MODE.md MD19): the
    // loop is on, the rate is 1 and the device is the clock. The commands
    // then carry the loop range. Caller holds m_mutex.
    bool engineLoopsLocked() const;
    // Sends the loop range to the device when it changed while playing.
    void refreshEngineLoopLocked();
    bool spanActive() const { return m_spanToMs >= 0.0; }
    void clearSpanLocked();
    void onPlaybackStarted();

    // Set only for the duration of scrub(). UI thread only, so not guarded.
    bool m_scrubNext = false;
    // Audio CPU metering and sustained-overload guard. UI thread only.
    QTimer m_cpuTimer;
    nt::audio::AudioCpuOverloadDetector m_overload;
    std::uint64_t m_lastCpuCallbacks = 0;
    std::uint64_t m_lastCpuGeneration = 0;
    double m_audioCpuLoad = 0.0;
    double m_audioCpuPeak = 0.0;
    qint64 m_audioDropouts = 0;
    bool m_stopOnAudioOverload = true;
    QString m_audioOverloadNotice;
    // Guards every member below. Only the UI thread writes them, so the UI
    // thread reads them without the lock. Other threads take it.
    mutable std::mutex m_mutex;
    std::function<std::int64_t()> m_nowNs;
    nt::playback::AudioClockFeed* m_feed = nullptr;
    nt::playback::TransportCommand m_command;  // the last command sent
    nt::playback::DeviceInfo m_device;          // the device facts the audio anchor uses
    Source m_source = Source::Monotonic;
    double m_monoAnchorMs = 0.0;
    std::int64_t m_monoAnchorNs = 0;
    std::uint64_t m_seekSerial = 0;
    bool m_scrubAudio = true;
    bool m_keepShuttlePitch = true;
    double m_timeMs = 0.0;
    double m_durationMs = 0.0;
    double m_rate = 1.0;
    bool m_playing = false;
    bool m_loop = false;
    double m_rangeInMs = -1.0;
    double m_rangeOutMs = -1.0;
    double m_spanFromMs = -1.0;
    double m_spanToMs = -1.0;
    double m_spanRestMs = -1.0;
    bool m_spanLoops = false;
    double m_fps = 30.0;
    bool m_playingInToOut = false;
    double m_floorMs = 0.0;
    double m_endMs = 0.0;
};
