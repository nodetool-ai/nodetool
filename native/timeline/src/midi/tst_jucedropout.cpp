#include "audio/NodeJson.h"
#include "MutexProbe.h"
#include "JuceEditorSession.h"
#include "JuceEditorWindows.h"
#include "JuceInstrument.h"
#include "audio/AudioEngine.h"
#include "audio/TestAllocationCounter.h"
#include "audio/automation/Meters.h"
#include "audio/loudness/AppReadout.h"
#include "midi/PatternAudioStage.h"
#include "model/TimelineJson.h"
#include "model/TimelineModel.h"

#include <QFile>
#include <QGuiApplication>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QtTest>

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <vector>

#if defined(__APPLE__) && !defined(NT_SANITIZED)
#define NT_OBSERVE_C_MALLOC 1
#include <pthread.h>
extern "C" {
using MallocLogger = void(std::uint32_t, std::uintptr_t, std::uintptr_t, std::uintptr_t, std::uintptr_t, std::uint32_t);
extern MallocLogger* malloc_logger;
}
#endif

namespace {

#ifdef NT_OBSERVE_C_MALLOC
// Immutable TLS key holding non-owning pointers to stack-owned probes on observed threads.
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
// Registers a stack-owned CallbackProbe for the current thread and unbinds before destruction.
class ProbeRegistration {
public:
    explicit ProbeRegistration(CallbackProbe& probe) : key_(probeKey().get()) {
        pthread_setspecific(key_, &probe);
    }
    ~ProbeRegistration() {
        pthread_setspecific(key_, nullptr);
    }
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

// Installs the macOS malloc_logger observer for the scope of a test slot.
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
    static void observe(std::uint32_t type, std::uintptr_t, std::uintptr_t,
                        std::uintptr_t, std::uintptr_t, std::uint32_t) {
        if ((type & 2u) == 0u) { return; }
        auto* probe = static_cast<CallbackProbe*>(pthread_getspecific(probeKey().get()));
        if (probe && probe->active.load(std::memory_order_relaxed)) {
            probe->cAllocations.fetch_add(1, std::memory_order_relaxed);
        }
    }
    MallocLogger* prev_ = nullptr;
#endif
};

struct TimingSummary {
    double meanUs = 0.0;
    double p99Us = 0.0;
    double maxUs = 0.0;
    std::size_t overDeadline = 0;
};

TimingSummary summarize(std::vector<double> timesUs, double deadlineUs) {
    TimingSummary out;
    if (timesUs.empty()) { return out; }
    double sum = 0.0;
    for (double t : timesUs) {
        sum += t;
        if (t >= deadlineUs) { ++out.overDeadline; }
    }
    std::sort(timesUs.begin(), timesUs.end());
    out.meanUs = sum / static_cast<double>(timesUs.size());
    out.p99Us = timesUs[timesUs.size() * 99 / 100];
    out.maxUs = timesUs.back();
    return out;
}

nt::Timeline loadFixture() {
    QFile file(qEnvironmentVariable("NT_DROPOUT_DOCUMENT", QStringLiteral(NT_DROPOUT_FIXTURE)));
    if (!file.open(QIODevice::ReadOnly)) {
        throw std::runtime_error("cannot open dropout fixture");
    }
    auto parsed = nt::parseTimeline(QJsonDocument::fromJson(file.readAll()).object());
    if (!parsed.timeline) {
        throw std::runtime_error(parsed.error.toStdString());
    }
    return std::move(*parsed.timeline);
}

nt::Timeline timelineWithMidiClip(const nt::Timeline& base, int noteCount = 5) {
    QJsonObject raw = nt::doc::documentJson(base);  // json-boundary: the test edits the document JSON and parses it again
    const QString trackId = QString::fromStdString(base.tracks.front().id);
    QJsonArray notes;
    const std::array<int, 5> pitches{60, 64, 67, 71, 74};
    for (int i = 0; i < noteCount; ++i) {
        notes.append(QJsonObject{
            {QStringLiteral("id"), QStringLiteral("n%1").arg(i)},
            {QStringLiteral("pitch"), pitches[static_cast<std::size_t>(i) % pitches.size()]},
            {QStringLiteral("velocity"), 100},
            {QStringLiteral("startTick"), i * 240.0},
            {QStringLiteral("durationTick"), 3840.0},
        });
    }
    QJsonArray clips;
    clips.append(QJsonObject{
        {QStringLiteral("id"), QStringLiteral("clip-1")},
        {QStringLiteral("trackId"), trackId},
        {QStringLiteral("name"), QStringLiteral("MIDI 1")},
        {QStringLiteral("mediaType"), QStringLiteral("midi")},
        {QStringLiteral("sourceType"), QStringLiteral("generated")},
        {QStringLiteral("status"), QStringLiteral("generated")},
        {QStringLiteral("startMs"), 0.0},
        {QStringLiteral("durationMs"), 16000.0},
        {QStringLiteral("inPointMs"), 0.0},
        {QStringLiteral("notes"), notes},
    });
    raw.insert(QStringLiteral("clips"), clips);
    raw.insert(QStringLiteral("durationMs"), 16000.0);
    auto parsed = nt::parseTimeline(raw);
    if (!parsed.timeline) {
        throw std::runtime_error(parsed.error.toStdString());
    }
    return std::move(*parsed.timeline);
}

}  // namespace

// Control thread owns the engine and model. Manual backend runs the real audio
// callback synchronously or on a dedicated audio thread with stack probes.
class TstJuceDropout : public QObject {
    Q_OBJECT
private slots:
    void initTestCase() {
        (void)nt::midi::registerPatternAutomationStage();
        nt::automation::registerMeterStage();

        CallbackProbe probe;
        ProbeRegistration registration(probe);
        MallocObservation mallocObs;

        QVERIFY2(nt::testing::countsAnAllocation(), "C++ operator new counter control failed");
#ifdef NT_OBSERVE_C_MALLOC
        probe.cAllocations = 0;
        probe.active.store(true, std::memory_order_relaxed);
        // native-rules #14: test-local volatile sink preventing -O3 dead-store elimination
        static void* volatile cSink = nullptr;
        cSink = std::malloc(64);  // NOLINT(cppcoreguidelines-no-malloc,cppcoreguidelines-owning-memory): allocator probe control
        std::free(cSink);         // NOLINT(cppcoreguidelines-no-malloc,cppcoreguidelines-owning-memory): allocator probe control
        cSink = nullptr;
        probe.active.store(false, std::memory_order_relaxed);
        QVERIFY2(probe.cAllocations.load() > 0, "macOS malloc_logger control failed");

        std::mutex mutex;
        nt_mutex_probe_reset();
        nt_mutex_probe_set_active(1);
        mutex.lock();
        mutex.unlock();
        nt_mutex_probe_set_active(0);
        std::size_t pLocks = 0;
        std::size_t uLocks = 0;
        double maxUs = 0.0;
        nt_mutex_probe_read(&pLocks, &uLocks, &maxUs);
        qInfo("CONTROL: cAllocs=%zu pthreadLocks=%zu unfairLocks=%zu maxLockUs=%.3f",
              probe.cAllocations.load(), pLocks, uLocks, maxUs);
        QVERIFY2(pLocks > 0, "pthread_mutex_lock interposition control failed");
#endif
    }

    // Empty JUCE MIDI track (0 clips, prophetx, 44100 Hz): plan build must skip
    // JuceInstrument construction and the audio callback must have 0 allocs/locks.
    void emptyTrackDoc() {
        CallbackProbe probe;
        ProbeRegistration registration(probe);
        MallocObservation mallocObs;

        const auto tl = loadFixture();
        QCOMPARE(tl.clips.size(), std::size_t{0});

        TimelineModel model;
        model.setTimeline(tl);
        const auto snap = model.snapshot();

        const auto warmPlan = nt::audio::buildMixPlan(*snap, nt::audio::RenderMode::Live, 44100.0, 480);
        Q_UNUSED(warmPlan);

        probe.cAllocations = 0;
        nt::testing::allocations = 0;
        nt_mutex_probe_reset();
        const auto t0 = std::chrono::steady_clock::now();
        probe.active.store(true, std::memory_order_relaxed);
        nt::testing::countAllocations = true;
        nt_mutex_probe_set_active(1);
        auto plan = nt::audio::buildMixPlan(*snap, nt::audio::RenderMode::Live, 44100.0, 480);
        nt_mutex_probe_set_active(0);
        nt::testing::countAllocations = false;
        probe.active.store(false, std::memory_order_relaxed);
        const double buildMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
        const std::size_t emptyCppAllocs = nt::testing::allocations;
        const std::size_t emptyCAllocs = probe.cAllocations.load();
        std::size_t buildPLocks = 0;
        std::size_t buildULocks = 0;
        double buildMaxLockUs = 0.0;
        nt_mutex_probe_read(&buildPLocks, &buildULocks, &buildMaxLockUs);
        qInfo("EMPTY buildMixPlan: %.3f ms, cppAllocs=%zu, cAllocs=%zu, pLocks=%zu, uLocks=%zu, tracks=%zu",
              buildMs, emptyCppAllocs, emptyCAllocs, buildPLocks, buildULocks, plan.tracks.size());

        auto mutedTl = tl;
        mutedTl.tracks.front().muted = true;
        TimelineModel mutedModel;
        mutedModel.setTimeline(mutedTl);
        const auto mutedSnap = mutedModel.snapshot();
        probe.cAllocations = 0;
        nt::testing::allocations = 0;
        probe.active.store(true, std::memory_order_relaxed);
        nt::testing::countAllocations = true;
        auto mutedPlan = nt::audio::buildMixPlan(*mutedSnap, nt::audio::RenderMode::Live, 44100.0, 480);
        nt::testing::countAllocations = false;
        probe.active.store(false, std::memory_order_relaxed);
        const std::size_t mutedCppAllocs = nt::testing::allocations;
        qInfo("MUTED buildMixPlan: cppAllocs=%zu, cAllocs=%zu, tracks=%zu",
              mutedCppAllocs, probe.cAllocations.load(), mutedPlan.tracks.size());

        QCOMPARE(plan.tracks.size(), std::size_t{0});
        QCOMPARE(emptyCppAllocs, mutedCppAllocs);

        for (int period : {64, 480}) {
            nt::audio::AudioEngine engine;
            engine.setTimeline(snap);
            nt::audio::AudioEngine::Options options;
            options.backend = nt::audio::AudioEngine::Backend::Manual;
            options.sampleRate = 44100;
            options.periodFrames = period;
            options.loudness = &nt::audio::appLoudnessReadout();
            std::string error;
            QVERIFY2(engine.start(options, &error), error.c_str());

            nt::playback::TransportCommand cmd;
            cmd.seq = 1;
            cmd.seekSeq = 1;
            cmd.playing = true;
            cmd.rate = 1.0;
            const auto hostNs = std::chrono::duration_cast<std::chrono::nanoseconds>(
                std::chrono::steady_clock::now().time_since_epoch()).count();
            cmd.seekIssuedNs = hostNs;
            engine.feed().command.store(cmd);
            QTest::qWait(25);

            std::vector<float> buffer(static_cast<std::size_t>(period) * 2, 0.0f);
            std::vector<double> timesUs(1024, 0.0);
            probe.cAllocations = 0;
            nt::testing::allocations = 0;
            nt_mutex_probe_reset();

            probe.active.store(true, std::memory_order_relaxed);
            nt::testing::countAllocations = true;
            nt_mutex_probe_set_active(1);
            for (std::size_t i = 0; i < timesUs.size(); ++i) {
                const auto s0 = std::chrono::steady_clock::now();
                engine.renderManual(buffer, hostNs + static_cast<std::int64_t>(i) * period * 1000000000LL / 44100);
                timesUs[i] = std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - s0).count();
            }
            nt_mutex_probe_set_active(0);
            nt::testing::countAllocations = false;
            probe.active.store(false, std::memory_order_relaxed);

            std::size_t pLocks = 0;
            std::size_t uLocks = 0;
            double maxLockUs = 0.0;
            nt_mutex_probe_read(&pLocks, &uLocks, &maxLockUs);
            const double deadlineUs = static_cast<double>(period) * 1e6 / 44100.0;
            const auto summary = summarize(timesUs, deadlineUs);
            const auto st = engine.stats();
            engine.stop();
            qInfo("EMPTY AudioEngine period=%d: mean=%.2f us p99=%.2f us max=%.2f us deadline=%.2f us cppAlloc=%zu cAlloc=%zu pLocks=%zu uLocks=%zu underruns=%lld",
                  period, summary.meanUs, summary.p99Us, summary.maxUs, deadlineUs,
                  std::size_t{nt::testing::allocations}, probe.cAllocations.load(), pLocks, uLocks,
                  static_cast<long long>(st.underruns));

            QCOMPARE(std::size_t{nt::testing::allocations}, std::size_t{0});
            QCOMPARE(probe.cAllocations.load(), std::size_t{0});
            QCOMPARE(pLocks, std::size_t{0});
            QCOMPARE(uLocks, std::size_t{0});
            QCOMPARE(st.underruns, std::int64_t{0});
#ifndef NT_SANITIZED
            QVERIFY2(summary.p99Us < deadlineUs, "empty track callback p99 exceeded block deadline");
#endif
        }
    }

    // H1 & H2: Concurrent model edits + plan rebuilds + GUI parameter sends while
    // audio renders at 44100 Hz / 480 frames (128+128+128+96 chunking).
    void concurrentEditsAndParameterSends() {
        MallocObservation mallocObs;

        for (bool withClip : {false, true}) {
            const auto baseTl = loadFixture();
            const auto tl = withClip ? timelineWithMidiClip(baseTl, 5) : baseTl;
            TimelineModel model;
            model.setTimeline(tl);
            const QString trackId = QString::fromStdString(tl.tracks.front().id);

            nt::audio::AudioEngine engine;
            engine.setTimeline(model.snapshot());
            nt::audio::AudioEngine::Options options;
            options.backend = nt::audio::AudioEngine::Backend::Manual;
            options.sampleRate = 44100;
            options.periodFrames = 480;
            std::string error;
            QVERIFY2(engine.start(options, &error), error.c_str());

            nt::playback::TransportCommand cmd;
            cmd.seq = 1;
            cmd.seekSeq = 1;
            cmd.playing = true;
            cmd.rate = 1.0;
            const auto startNs = std::chrono::duration_cast<std::chrono::nanoseconds>(
                std::chrono::steady_clock::now().time_since_epoch()).count();
            cmd.seekIssuedNs = startNs;
            engine.feed().command.store(cmd);
            QTest::qWait(30);

            std::atomic<bool> stopAudio{false};
            std::vector<double> audioTimesUs;
            audioTimesUs.reserve(8192);
            std::size_t audioCppAllocs = 0;
            std::size_t audioCAllocs = 0;
            std::size_t audioPLocks = 0;
            std::size_t audioULocks = 0;
            double audioMaxLockUs = 0.0;

            std::jthread audioThread([&] {
                CallbackProbe probe;
                ProbeRegistration reg(probe);
                std::array<float, 960> buf{};
                std::int64_t blockIdx = 0;
                nt_mutex_probe_reset();
                nt::testing::allocations = 0;
                probe.cAllocations = 0;

                probe.active.store(true, std::memory_order_relaxed);
                nt::testing::countAllocations = true;
                nt_mutex_probe_set_active(1);
                while (!stopAudio.load(std::memory_order_relaxed) && audioTimesUs.size() < 4096) {
                    const auto t0 = std::chrono::steady_clock::now();
                    engine.renderManual(buf, startNs + blockIdx * 480 * 1000000000LL / 44100);
                    const double us = std::chrono::duration<double, std::micro>(
                        std::chrono::steady_clock::now() - t0).count();
                    audioTimesUs.push_back(us);
                    ++blockIdx;
                    nt_mutex_probe_set_active(0);
                    nt::testing::countAllocations = false;
                    probe.active.store(false, std::memory_order_relaxed);
                    std::this_thread::sleep_for(std::chrono::microseconds(250));
                    probe.active.store(true, std::memory_order_relaxed);
                    nt::testing::countAllocations = true;
                    nt_mutex_probe_set_active(1);
                }
                nt_mutex_probe_set_active(0);
                nt::testing::countAllocations = false;
                probe.active.store(false, std::memory_order_relaxed);

                audioCppAllocs = nt::testing::allocations;
                audioCAllocs = probe.cAllocations.load();
                nt_mutex_probe_read(&audioPLocks, &audioULocks, &audioMaxLockUs);
            });

            std::vector<double> publishMs;
            int sendsOk = 0;
            for (int iter = 0; iter < 25; ++iter) {
                for (int s = 0; s < 10; ++s) {
                    if (model.sendInstrumentParameter(trackId, 0, static_cast<double>(s) / 10.0)) {
                        ++sendsOk;
                    }
                }
                model.addMarker(static_cast<double>(iter) * 100.0, QStringLiteral("m%1").arg(iter));
                const auto p0 = std::chrono::steady_clock::now();
                engine.setTimelineAsync(model.snapshot());
                publishMs.push_back(std::chrono::duration<double, std::milli>(
                    std::chrono::steady_clock::now() - p0).count());
                QTest::qWait(5);
            }

            stopAudio.store(true, std::memory_order_relaxed);
            audioThread.join();
            const auto st = engine.stats();
            engine.stop();

            const double deadlineUs = 480e6 / 44100.0;
            const auto aSum = summarize(audioTimesUs, deadlineUs);
            std::sort(publishMs.begin(), publishMs.end());
            qInfo("H1/H2 withClip=%d: audioBlocks=%zu mean=%.2f us p99=%.2f us max=%.2f us deadline=%.2f us cppAlloc=%zu cAlloc=%zu pLocks=%zu uLocks=%zu underruns=%lld | GUI publishPlan p50=%.3f ms max=%.3f ms sendsOk=%d",
                  withClip ? 1 : 0, audioTimesUs.size(), aSum.meanUs, aSum.p99Us, aSum.maxUs, deadlineUs,
                  audioCppAllocs, audioCAllocs, audioPLocks, audioULocks,
                  static_cast<long long>(st.underruns), publishMs[publishMs.size() / 2], publishMs.back(), sendsOk);

            QVERIFY(!audioTimesUs.empty());
            QCOMPARE(audioCppAllocs, std::size_t{0});
            QCOMPARE(audioCAllocs, std::size_t{0});
            QCOMPARE(audioPLocks, std::size_t{0});
            QCOMPARE(audioULocks, std::size_t{0});
            QCOMPARE(st.underruns, std::int64_t{0});
            if (withClip) { QVERIFY(sendsOk > 0); }
#ifndef NT_SANITIZED
            QVERIFY2(aSum.p99Us < deadlineUs, "audio callback p99 exceeded deadline during concurrent edits");
#endif
        }
    }

    // H4: Open JUCE editor + pump + parameter drags concurrently with playback.
    void editorAndPumpDuringPlayback() {
        MallocObservation mallocObs;

        const auto tl = timelineWithMidiClip(loadFixture(), 5);
        TimelineModel model;
        model.setTimeline(tl);
        const QString trackId = QString::fromStdString(tl.tracks.front().id);

        nt::audio::AudioEngine engine;
        engine.setTimeline(model.snapshot());
        nt::audio::AudioEngine::Options options;
        options.backend = nt::audio::AudioEngine::Backend::Manual;
        options.sampleRate = 44100;
        options.periodFrames = 480;
        std::string error;
        QVERIFY2(engine.start(options, &error), error.c_str());

        nt::playback::TransportCommand cmd;
        cmd.seq = 1;
        cmd.seekSeq = 1;
        cmd.playing = true;
        cmd.rate = 1.0;
        const auto startNs = std::chrono::duration_cast<std::chrono::nanoseconds>(
            std::chrono::steady_clock::now().time_since_epoch()).count();
        cmd.seekIssuedNs = startNs;
        engine.feed().command.store(cmd);
        QTest::qWait(30);

        nt::jucebridge::JuceEditorSession panelSession(QStringLiteral("prophetx"), {});
        nt::jucebridge::JuceEditorWindows windows(false);
        QVERIFY(windows.open(trackId, {QStringLiteral("prophetx"), {}}, QStringLiteral("Prophet")));
        auto* winSession = windows.session(trackId);
        QVERIFY(winSession != nullptr);
        QObject::connect(winSession, &nt::jucebridge::JuceEditorSession::parameterChanged, &model,
                         [&](int idx, double val) { (void)model.sendInstrumentParameter(trackId, idx, val); });

        std::atomic<bool> stopAudio{false};
        std::vector<double> audioTimesUs;
        audioTimesUs.reserve(8192);
        std::size_t audioCppAllocs = 0;
        std::size_t audioCAllocs = 0;
        std::size_t audioPLocks = 0;
        std::size_t audioULocks = 0;
        double audioMaxLockUs = 0.0;

        std::jthread audioThread([&] {
            CallbackProbe probe;
            ProbeRegistration reg(probe);
            std::array<float, 960> buf{};
            std::int64_t blockIdx = 0;
            nt_mutex_probe_reset();
            nt::testing::allocations = 0;
            probe.cAllocations = 0;

            probe.active.store(true, std::memory_order_relaxed);
            nt::testing::countAllocations = true;
            nt_mutex_probe_set_active(1);
            while (!stopAudio.load(std::memory_order_relaxed) && audioTimesUs.size() < 4096) {
                const auto t0 = std::chrono::steady_clock::now();
                engine.renderManual(buf, startNs + blockIdx * 480 * 1000000000LL / 44100);
                const double us = std::chrono::duration<double, std::micro>(
                    std::chrono::steady_clock::now() - t0).count();
                audioTimesUs.push_back(us);
                ++blockIdx;
                nt_mutex_probe_set_active(0);
                nt::testing::countAllocations = false;
                probe.active.store(false, std::memory_order_relaxed);
                std::this_thread::sleep_for(std::chrono::microseconds(250));
                probe.active.store(true, std::memory_order_relaxed);
                nt::testing::countAllocations = true;
                nt_mutex_probe_set_active(1);
            }
            nt_mutex_probe_set_active(0);
            nt::testing::countAllocations = false;
            probe.active.store(false, std::memory_order_relaxed);

            audioCppAllocs = nt::testing::allocations;
            audioCAllocs = probe.cAllocations.load();
            nt_mutex_probe_read(&audioPLocks, &audioULocks, &audioMaxLockUs);
        });

        for (int iter = 0; iter < 15; ++iter) {
            winSession->beginEdit(0);
            for (int step = 0; step < 5; ++step) {
                winSession->setParameter(0, static_cast<double>((iter * 5 + step) % 100) / 100.0);
                nt::jucebridge::JuceEditorSession::pumpMessages();
            }
            winSession->endEdit(0);
            QTest::qWait(10);
        }

        stopAudio.store(true, std::memory_order_relaxed);
        audioThread.join();
        windows.closeAll();
        const auto st = engine.stats();
        engine.stop();

        const double deadlineUs = 480e6 / 44100.0;
        const auto aSum = summarize(audioTimesUs, deadlineUs);
        qInfo("H4 editor+pump: audioBlocks=%zu mean=%.2f us p99=%.2f us max=%.2f us deadline=%.2f us cppAlloc=%zu cAlloc=%zu pLocks=%zu uLocks=%zu underruns=%lld",
              audioTimesUs.size(), aSum.meanUs, aSum.p99Us, aSum.maxUs, deadlineUs,
              audioCppAllocs, audioCAllocs, audioPLocks, audioULocks, static_cast<long long>(st.underruns));

        QCOMPARE(audioCppAllocs, std::size_t{0});
        QCOMPARE(audioCAllocs, std::size_t{0});
        QCOMPARE(audioPLocks, std::size_t{0});
        QCOMPARE(audioULocks, std::size_t{0});
        QCOMPARE(st.underruns, std::int64_t{0});
#ifndef NT_SANITIZED
        QVERIFY2(aSum.p99Us < deadlineUs, "audio callback p99 exceeded deadline with open JUCE editor");
#endif
    }

    // H3 & H5: Per-block cost of prophetx across block sizes (including block 0
    // for non-128-multiple 480-frame chunks) and idle short-circuit verification.
    void prophetAndIdleBlockCost() {
        CallbackProbe probe;
        ProbeRegistration registration(probe);
        MallocObservation mallocObs;

        struct Case {
            const char* device;
            const char* label;
            std::vector<nt::jucebridge::Note> notes;
            bool enableFx;
            double startMs;
            bool expectSound;
        };
        const std::vector<Case> cases{
            {"prophetx", "idle", {}, false, 0.0, false},
            {"prophetx", "pre-note", {{50000.0, 60000.0, 60, 100}}, false, 0.0, false},
            {"prophetx", "post-tail", {{0.0, 100.0, 60, 100}}, false, 10000.0, false},
            {"prophetx", "1voice", {{0.0, 100000.0, 60, 100}}, false, 0.0, true},
            {"prophetx", "5voice-fx",
             {{0.0, 100000.0, 60, 100}, {0.0, 100000.0, 64, 100}, {0.0, 100000.0, 67, 100},
              {0.0, 100000.0, 71, 100}, {0.0, 100000.0, 74, 100}},
             true, 0.0, true},
            {"physix", "idle", {}, false, 0.0, false},
        };

        for (const auto& c : cases) {
            const std::vector<int> sizes = (QString::fromLatin1(c.device) == u"prophetx" &&
                                            (QString::fromLatin1(c.label) == u"idle" ||
                                             QString::fromLatin1(c.label) == u"5voice-fx"))
                ? std::vector<int>{16, 64, 128, 480, 512}
                : std::vector<int>{480};
            for (int frames : sizes) {
                nt::jucebridge::JuceInstrument inst(
                    QJsonObject{{QStringLiteral("type"), QStringLiteral("juce")},
                                {QStringLiteral("device"), QString::fromLatin1(c.device)}},
                    c.notes);
                if (c.enableFx) {
                    (void)inst.setParameter(QStringLiteral("fxChorusOn"), 1.0);
                    (void)inst.setParameter(QStringLiteral("fxDelayOn"), 1.0);
                    (void)inst.setParameter(QStringLiteral("fxReverbOn"), 1.0);
                }
                inst.prepare(44100.0);
                std::vector<float> buf(static_cast<std::size_t>(frames) * 2, 0.0f);
                std::vector<double> timesUs(512, 0.0);
                double energy = 0.0;

                probe.cAllocations = 0;
                nt::testing::allocations = 0;
                nt_mutex_probe_reset();

                probe.active.store(true, std::memory_order_relaxed);
                nt::testing::countAllocations = true;
                nt_mutex_probe_set_active(1);
                for (std::size_t i = 0; i < timesUs.size(); ++i) {
                    std::fill(buf.begin(), buf.end(), 0.0f);
                    const double tMs = c.startMs + static_cast<double>(i * static_cast<std::size_t>(frames)) * 1000.0 / 44100.0;
                    const auto s0 = std::chrono::steady_clock::now();
                    inst.process(buf, {44100.0, tMs, 1000.0 / 44100.0});
                    timesUs[i] = std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - s0).count();
                    for (float x : buf) { energy += static_cast<double>(x) * x; }
                }
                nt_mutex_probe_set_active(0);
                nt::testing::countAllocations = false;
                probe.active.store(false, std::memory_order_relaxed);

                std::size_t pLocks = 0;
                std::size_t uLocks = 0;
                double maxLockUs = 0.0;
                nt_mutex_probe_read(&pLocks, &uLocks, &maxLockUs);
                const double deadlineUs = static_cast<double>(frames) * 1e6 / 44100.0;
                const auto sum = summarize(timesUs, deadlineUs);
                qInfo("H3/H5 %-8s %-9s frames=%3d: mean=%6.2f us p99=%6.2f us max=%7.2f us deadline=%8.2f us (%.1f%% RT) cppAlloc=%zu cAlloc=%zu pLocks=%zu uLocks=%zu",
                      c.device, c.label, frames, sum.meanUs, sum.p99Us, sum.maxUs, deadlineUs,
                      100.0 * sum.meanUs / deadlineUs,
                      std::size_t{nt::testing::allocations}, probe.cAllocations.load(), pLocks, uLocks);

                QCOMPARE(std::size_t{nt::testing::allocations}, std::size_t{0});
                QCOMPARE(probe.cAllocations.load(), std::size_t{0});
                QCOMPARE(pLocks, std::size_t{0});
                QCOMPARE(uLocks, std::size_t{0});
                if (c.expectSound) {
                    QVERIFY2(energy > 1e-6, "expected audible output from active JUCE synth");
                } else {
                    QCOMPARE(energy, 0.0);
#ifndef NT_SANITIZED
                    QVERIFY2(sum.p99Us < 5.0, "idle JUCE synth did not short-circuit DSP");
#endif
                }
#ifndef NT_SANITIZED
                QVERIFY2(sum.p99Us < deadlineUs, "JUCE synth p99 exceeded block deadline");
#endif
            }
        }
    }
};

QTEST_MAIN(TstJuceDropout)
#include "tst_jucedropout.moc"
