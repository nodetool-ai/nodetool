// Deterministic tests for AudioCpuMeter, AudioCpuOverloadDetector, the
// allocation-free audio-thread path (reusing TestAllocationCounter.h from
// tst_jucedropout), and PlaybackClock's sustained-overload stop.

#include "audio/AudioCpuMeter.h"
#include "audio/AudioEngine.h"
#include "audio/TestAllocationCounter.h"
#include "playback/AudioClockFeed.h"
#include "playback/PlaybackClock.h"

#include <QSignalSpy>
#include <QtTest>

#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <stdexcept>
#include <vector>

#if defined(__APPLE__) && !defined(NT_SANITIZED)
#define NT_OBSERVE_C_MALLOC 1
#include <pthread.h>
extern "C" {
using MallocLogger = void(std::uint32_t, std::uintptr_t, std::uintptr_t, std::uintptr_t, std::uintptr_t, std::uint32_t);
extern MallocLogger* malloc_logger;
}
#endif

using namespace nt::audio;
using namespace nt::playback;

namespace {

constexpr std::int64_t kMsToNs = 1'000'000;
constexpr std::int64_t kDeadline10MsNs = 10 * kMsToNs;

#ifdef NT_OBSERVE_C_MALLOC
// Mirrors tst_jucedropout's per-thread C malloc observation on macOS.
class ProbeKey {
public:
    ProbeKey() : key_(create()) {}
    ~ProbeKey() { pthread_key_delete(key_); }
    ProbeKey(const ProbeKey&) = delete;
    ProbeKey& operator=(const ProbeKey&) = delete;
    pthread_key_t get() const noexcept { return key_; }

private:
    static pthread_key_t create() {
        pthread_key_t key{};
        if (pthread_key_create(&key, nullptr) != 0) {
            throw std::runtime_error("probe TLS key unavailable");
        }
        return key;
    }
    const pthread_key_t key_;
};

const ProbeKey& probeKey() {
    static const ProbeKey instance;
    return instance;
}
#endif

struct CallbackProbe {
    std::atomic<bool> active{false};
    std::atomic<std::size_t> cAllocations{0};
};

#ifdef NT_OBSERVE_C_MALLOC
class ProbeRegistration {
public:
    explicit ProbeRegistration(CallbackProbe& probe) : key_(probeKey().get()) {
        pthread_setspecific(key_, &probe);
    }
    ~ProbeRegistration() { pthread_setspecific(key_, nullptr); }
    ProbeRegistration(const ProbeRegistration&) = delete;
    ProbeRegistration& operator=(const ProbeRegistration&) = delete;

private:
    pthread_key_t key_;
};
#else
// Without malloc_logger nothing reads the probe, so registration is a no-op.
class ProbeRegistration {
public:
    explicit ProbeRegistration(CallbackProbe&) {}
    ProbeRegistration(const ProbeRegistration&) = delete;
    ProbeRegistration& operator=(const ProbeRegistration&) = delete;
};
#endif

class MallocObservation {
public:
    MallocObservation() {
#ifdef NT_OBSERVE_C_MALLOC
        prev_ = malloc_logger;
        malloc_logger = observe;
#endif
    }
    ~MallocObservation() {
#ifdef NT_OBSERVE_C_MALLOC
        malloc_logger = prev_;
#endif
    }
    MallocObservation(const MallocObservation&) = delete;
    MallocObservation& operator=(const MallocObservation&) = delete;

private:
#ifdef NT_OBSERVE_C_MALLOC
    static void observe(std::uint32_t type, std::uintptr_t, std::uintptr_t, std::uintptr_t, std::uintptr_t,
                        std::uint32_t) {
        if ((type & 2u) == 0u) {
            return;
        }
        auto* probe = static_cast<CallbackProbe*>(pthread_getspecific(probeKey().get()));
        if (probe && probe->active.load(std::memory_order_relaxed)) {
            probe->cAllocations.fetch_add(1, std::memory_order_relaxed);
        }
    }
    MallocLogger* prev_ = nullptr;
#endif
};

}  // namespace

class TstAudioCpu : public QObject {
    Q_OBJECT

private slots:
    void smoothingAndPeakSinceLastRead() {
        AudioCpuMeter meter;
        // 30 callbacks at 10 ms deadline (300 ms = 1 smoothing time constant) at 50% load.
        for (int i = 0; i < 30; ++i) {
            meter.recordCallback(5 * kMsToNs, kDeadline10MsNs);
        }
        const auto afterTau = meter.readAndResetPeak();
        const double expected = 0.5 * (1.0 - std::exp(-1.0));
        QVERIFY2(std::abs(afterTau.smoothedLoad - expected) < 0.01,
                 qPrintable(QStringLiteral("smoothed=%1 expected=%2").arg(afterTau.smoothedLoad).arg(expected)));
        QVERIFY(std::abs(afterTau.peakLoad - 0.5) < 1e-6);
        QCOMPARE(afterTau.xruns, std::uint64_t(0));
        QCOMPARE(afterTau.callbacks, std::uint64_t(30));

        // Peak resets after read: one quiet callback reports peak = 0.1, not 0.5.
        meter.recordCallback(1 * kMsToNs, kDeadline10MsNs);
        const auto next = meter.readAndResetPeak();
        QVERIFY(std::abs(next.peakLoad - 0.1) < 1e-6);

        // One spike followed by quiet callbacks keeps the spike as peak until read.
        meter.recordCallback(8 * kMsToNs, kDeadline10MsNs);
        meter.recordCallback(2 * kMsToNs, kDeadline10MsNs);
        const auto spiked = meter.readAndResetPeak();
        QVERIFY(std::abs(spiked.peakLoad - 0.8) < 1e-6);
    }

    void noFalseStopOnSingleOrSparseDropouts() {
        AudioCpuMeter meter;
        AudioCpuOverloadDetector detector;
        detector.beginPlayback(0);

        std::int64_t nowNs = 0;
        // 1 dropout (15 ms on 10 ms deadline) followed by 3 s of normal 40% callbacks.
        meter.recordCallback(15 * kMsToNs, kDeadline10MsNs);
        auto ev = detector.update(meter.readAndResetPeak(), nowNs, true);
        QVERIFY(!ev.triggered());
        QCOMPARE(ev.dropoutsInWindow, std::uint64_t(1));

        for (int i = 1; i <= 300; ++i) {
            nowNs += kDeadline10MsNs;
            meter.recordCallback(4 * kMsToNs, kDeadline10MsNs);
            ev = detector.update(meter.readAndResetPeak(), nowNs, true);
            QVERIFY(!ev.triggered());
        }

        // 2 dropouts within 2 s do not stop playback.
        meter.reset();
        detector.reset();
        detector.beginPlayback(0);
        nowNs = 0;
        meter.recordCallback(12 * kMsToNs, kDeadline10MsNs);
        QVERIFY(!detector.update(meter.readAndResetPeak(), nowNs, true).triggered());
        nowNs += 1000 * kMsToNs;
        meter.recordCallback(12 * kMsToNs, kDeadline10MsNs);
        ev = detector.update(meter.readAndResetPeak(), nowNs, true);
        QVERIFY(!ev.triggered());
        QCOMPARE(ev.dropoutsInWindow, std::uint64_t(2));

        // A 3rd dropout after the 1st aged out (> 2 s apart) does not trigger.
        nowNs += 1100 * kMsToNs;  // t = 2100 ms; first dropout at t = 0 is outside 2000 ms window
        meter.recordCallback(12 * kMsToNs, kDeadline10MsNs);
        ev = detector.update(meter.readAndResetPeak(), nowNs, true);
        QVERIFY(!ev.triggered());
        QCOMPARE(ev.dropoutsInWindow, std::uint64_t(2));
    }

    void stopsOnThreeDropoutsWithinTwoSeconds() {
        AudioCpuMeter meter;
        AudioCpuOverloadDetector detector;
        detector.beginPlayback(0);

        // Dropout 1 at t = 0 ms (callback over deadline).
        meter.recordCallback(12 * kMsToNs, kDeadline10MsNs);
        auto ev = detector.update(meter.readAndResetPeak(), 0, true);
        QVERIFY(!ev.triggered());

        // Low-load callbacks in between keep smoothed load well below 100%.
        for (int i = 1; i < 80; ++i) {
            meter.recordCallback(1 * kMsToNs, kDeadline10MsNs);
            QVERIFY(!detector.update(meter.readAndResetPeak(), i * kDeadline10MsNs, true).triggered());
        }

        // Dropout 2 at t = 800 ms (device-reported CoreAudio underrun).
        meter.recordDeviceUnderrun();
        ev = detector.update(meter.readAndResetPeak(), 800 * kMsToNs, true);
        QVERIFY(!ev.triggered());
        QCOMPARE(ev.dropoutsInWindow, std::uint64_t(2));

        // Dropout 3 at t = 1900 ms (within 2000 ms of dropout 1) triggers stop.
        meter.recordCallback(11 * kMsToNs, kDeadline10MsNs);
        ev = detector.update(meter.readAndResetPeak(), 1900 * kMsToNs, true);
        QVERIFY(ev.triggered());
        QCOMPARE(ev.reason, AudioOverloadReason::Dropouts);
        QCOMPARE(ev.dropoutsInWindow, std::uint64_t(3));
        QVERIFY(ev.smoothedLoad < AudioCpuThresholds::kOverloadLoad);
    }

    void stopsOnSustainedSmoothedLoadAbove100PercentFor500ms() {
        AudioCpuMeter meter;
        AudioCpuOverloadDetector detector;
        detector.beginPlayback(0);

        // Prime smoothed load near 95% with 0 dropouts.
        std::int64_t nowNs = 0;
        for (int i = 0; i < 200; ++i) {
            nowNs += kDeadline10MsNs;
            meter.recordCallback(9'500'000, kDeadline10MsNs);
            QVERIFY(!detector.update(meter.readAndResetPeak(), nowNs, true).triggered());
        }

        // Feed 2 heavy spikes (< 3 dropouts, so 3-in-2s rule cannot fire) to push
        // smoothed load above 100%, then keep feeding 95% callbacks (no more dropouts)
        // so smoothed load stays > 100% continuously for >= 500 ms.
        nowNs += kDeadline10MsNs;
        meter.recordCallback(250 * kMsToNs, kDeadline10MsNs);
        auto ev = detector.update(meter.readAndResetPeak(), nowNs, true);
        QVERIFY(!ev.triggered());
        const std::int64_t crossedAtNs = nowNs;

        nowNs += kDeadline10MsNs;
        meter.recordCallback(250 * kMsToNs, kDeadline10MsNs);
        ev = detector.update(meter.readAndResetPeak(), nowNs, true);
        QVERIFY(!ev.triggered());
        QCOMPARE(ev.dropoutsInWindow, std::uint64_t(2));

        bool stoppedAtExpectedTime = false;
        for (int step = 2; step <= 60; ++step) {
            nowNs = crossedAtNs + step * kDeadline10MsNs;
            meter.recordCallback(9'500'000, kDeadline10MsNs);
            ev = detector.update(meter.readAndResetPeak(), nowNs, true);
            const std::int64_t elapsedOverMs = (nowNs - crossedAtNs) / kMsToNs;
            if (elapsedOverMs < 500) {
                QVERIFY2(!ev.triggered(), qPrintable(QStringLiteral("triggered early at %1 ms").arg(elapsedOverMs)));
            } else {
                QVERIFY(ev.triggered());
                QCOMPARE(ev.reason, AudioOverloadReason::SustainedLoad);
                QCOMPARE(ev.dropoutsInWindow, std::uint64_t(2));
                QVERIFY(ev.smoothedLoad > AudioCpuThresholds::kOverloadLoad);
                stoppedAtExpectedTime = true;
                break;
            }
        }
        QVERIFY(stoppedAtExpectedTime);

        // An excursion above 100% that recovers before 500 ms resets the timer.
        detector.reset();
        detector.beginPlayback(0);
        AudioCpuMeter::Snapshot high{1.15, 1.15, 0, 1};
        AudioCpuMeter::Snapshot normal{0.80, 0.80, 0, 2};
        QVERIFY(!detector.update(high, 0, true).triggered());
        QVERIFY(!detector.update(high, 400 * kMsToNs, true).triggered());
        QVERIFY(!detector.update(normal, 450 * kMsToNs, true).triggered());
        QVERIFY(!detector.update(high, 500 * kMsToNs, true).triggered());
        QVERIFY(!detector.update(high, 900 * kMsToNs, true).triggered());
        ev = detector.update(high, 1000 * kMsToNs, true);
        QVERIFY(ev.triggered());
        QCOMPARE(ev.reason, AudioOverloadReason::SustainedLoad);
    }

    void audioThreadPathDoesNoAllocation() {
        QVERIFY2(nt::testing::countsAnAllocation(), "allocation counter failed self-check");
        MallocObservation mallocObs;
        CallbackProbe probe;
        ProbeRegistration registration(probe);

        // 1. Direct meter audio-thread methods.
        AudioCpuMeter meter;
        nt::testing::allocations = 0;
        probe.cAllocations.store(0, std::memory_order_relaxed);
        nt::testing::countAllocations = true;
        probe.active.store(true, std::memory_order_relaxed);
        for (int i = 0; i < 1000; ++i) {
            meter.recordCallback((i % 50 == 0 ? 12 : 3) * kMsToNs, kDeadline10MsNs);
            if (i % 200 == 0) {
                meter.recordDeviceUnderrun();
            }
        }
        probe.active.store(false, std::memory_order_relaxed);
        nt::testing::countAllocations = false;
        QCOMPARE(static_cast<std::size_t>(nt::testing::allocations), std::size_t(0));
        QCOMPARE(probe.cAllocations.load(std::memory_order_relaxed), std::size_t(0));

        // 2. Full AudioEngine::renderManual path with CPU metering active.
        AudioEngine engine;
        AudioEngine::Options opts;
        opts.backend = AudioEngine::Backend::Manual;
        opts.sampleRate = 48000;
        opts.periodFrames = 480;
        std::string error;
        QVERIFY2(engine.start(opts, &error), error.c_str());

        std::vector<float> out(480 * 2, 0.0f);
        // Warm up one block outside measurement.
        engine.renderManual(out, 0);

        nt::testing::allocations = 0;
        probe.cAllocations.store(0, std::memory_order_relaxed);
        nt::testing::countAllocations = true;
        probe.active.store(true, std::memory_order_relaxed);
        for (int i = 1; i <= 200; ++i) {
            engine.renderManual(out, static_cast<std::int64_t>(i) * kDeadline10MsNs);
        }
        probe.active.store(false, std::memory_order_relaxed);
        nt::testing::countAllocations = false;

        QCOMPARE(static_cast<std::size_t>(nt::testing::allocations), std::size_t(0));
        QCOMPARE(probe.cAllocations.load(std::memory_order_relaxed), std::size_t(0));

        const auto snap = engine.feed().cpu.readAndResetPeak();
        QVERIFY(snap.callbacks >= 201);
        QVERIFY(snap.smoothedLoad >= 0.0);
        engine.stop();
    }

    void playbackClockOverloadStopAndPreference() {
        AudioClockFeed feed;
        std::int64_t fakeNowNs = 1'000'000'000;
        PlaybackClock clock;
        clock.setNowSource([&]() { return fakeNowNs; });
        clock.setDurationMs(60'000.0);
        clock.setAudioFeed(&feed);
        QVERIFY(clock.stopOnAudioOverload());

        QSignalSpy stoppedSpy(&clock, &PlaybackClock::audioOverloadStopped);
        QSignalSpy noticeSpy(&clock, &PlaybackClock::audioOverloadNoticeChanged);

        clock.play();
        QVERIFY(clock.playing());

        // Single dropout does not stop playback.
        feed.cpu.recordCallback(12 * kMsToNs, kDeadline10MsNs);
        clock.pollAudioCpu();
        QVERIFY(clock.playing());
        QCOMPARE(stoppedSpy.count(), 0);
        QCOMPARE(clock.audioDropouts(), qint64(1));

        // 2 more dropouts within 2 s stop playback through the normal transport path.
        fakeNowNs += 500 * kMsToNs;
        feed.cpu.recordCallback(12 * kMsToNs, kDeadline10MsNs);
        clock.pollAudioCpu();
        QVERIFY(clock.playing());

        fakeNowNs += 500 * kMsToNs;
        feed.cpu.recordCallback(12 * kMsToNs, kDeadline10MsNs);
        clock.pollAudioCpu();

        QVERIFY(!clock.playing());
        QCOMPARE(stoppedSpy.count(), 1);
        const QString expected = QStringLiteral(
            "Playback stopped: audio CPU overload (3 dropouts). Freeze or remove a heavy instrument.");
        QCOMPARE(stoppedSpy.first().at(0).toString(), expected);
        QCOMPARE(stoppedSpy.first().at(1).toLongLong(), qint64(3));
        QCOMPARE(clock.audioOverloadNotice(), expected);
        QVERIFY(noticeSpy.count() >= 1);

        // Restarting playback clears the notice.
        clock.play();
        QVERIFY(clock.playing());
        QVERIFY(clock.audioOverloadNotice().isEmpty());

        // Turning the preference off suppresses overload stop while still updating telemetry.
        clock.setStopOnAudioOverload(false);
        for (int i = 0; i < 4; ++i) {
            fakeNowNs += 100 * kMsToNs;
            feed.cpu.recordCallback(15 * kMsToNs, kDeadline10MsNs);
            clock.pollAudioCpu();
        }
        QVERIFY(clock.playing());
        QCOMPARE(stoppedSpy.count(), 1);
        QVERIFY(clock.audioOverloadNotice().isEmpty());
        QCOMPARE(clock.audioDropouts(), qint64(7));

        clock.setAudioFeed(nullptr);
    }
};

QTEST_GUILESS_MAIN(TstAudioCpu)
#include "tst_audiocpu.moc"
