// Native Step Sequencer expander parity and audio stage tests (SQ9-SQ21, SQ41-SQ42, SQ47, SQ60).
// Runs the pinned TS oracle vectors (native/timeline/src/midi/fixtures/step-pattern-oracle.json)
// through nt::midi::PatternExpand and verifies exact equality, plus real-time-safe device
// automation playback through PatternAudioStage.

#include "../../tests/RequireValue.h"
#include "audio/Mixer.h"
#include "audio/TestAllocationCounter.h"
#include "audio/automation/AutomationCurves.h"
#include "audio/effects/Effects.h"
#include "audio/vst/VstAudioStages.h"
#include "midi/PatternAudioStage.h"
#include "midi/PatternExpand.h"
#include "midi/PatternOps.h"
#include "midi/StepPatternTyped.h"
#include "midi/tst_patternopsjson.h"
#include "model/TimelineJson.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QScopeGuard>
#include <QSet>
#include <QTemporaryDir>
#include <QProcess>
#include <QCoreApplication>
#include <QtTest>

#include <algorithm>
#include <array>
#include <cmath>
#include <memory>
#include <numbers>
#include <vector>

using namespace nt::midi;

namespace {

QJsonObject loadOracle() {
    QFile file(QStringLiteral(NT_PATTERN_ORACLE_FIXTURE));
    if (!file.open(QIODevice::ReadOnly)) {
        return {};
    }
    return QJsonDocument::fromJson(file.readAll()).object();
}

// Test-only JSON adapters for running the JSON oracle vectors through the typed engine.
QJsonObject resultToJson(const ExpandPatternResult& r) {
    QJsonArray notes;
    for (const auto& n : r.notes) notes.append(n.toJson());
    QJsonArray ctrls;
    for (const auto& c : r.controllers) ctrls.append(c.toJson());
    QJsonArray devAuto;
    for (const auto& da : r.deviceAutomation) {
        QJsonArray pts;
        for (const auto& p : da.points) {
            pts.append(QJsonObject{{"tick", static_cast<double>(p.tick)}, {"value", p.value}});
        }
        devAuto.append(QJsonObject{{"rowId", da.rowId},
                                   {"target", nt::schema::toJson_StepAutomationTarget(da.target)},
                                   {"automationMode", da.automationMode},
                                   {"points", pts}});
    }
    QJsonObject obj{{"notes", notes}, {"controllers", ctrls}, {"deviceAutomation", devAuto}};
    if (r.error) obj.insert("error", *r.error);
    return obj;
}

QJsonObject m2pToJson(const MidiToPatternResult& r) {
    if (r.error) return QJsonObject{{"error", *r.error}};
    return QJsonObject{{"pattern", r.pattern ? r.pattern->toJson() : QJsonObject{}},
                       {"droppedNotes", r.droppedNotes},
                       {"mergedCollisions", r.mergedCollisions}};
}

QJsonArray lanesToJson(const nt::schema::List<nt::schema::AutomationLane>& lanes) {
    QJsonArray out;
    for (const auto& l : lanes) out.append(l.toJson());
    return out;
}

ExpandPatternContext ctxFromJson(const QJsonObject& c, nt::schema::List<nt::schema::TimelineChord>& chordsHolder,
                                 std::optional<nt::schema::MidiInstrument>& instHolder, QJsonObject& rawInstHolder) {
    ExpandPatternContext ctx;
    ctx.clipLengthTicks = c.value(u"clipLengthTicks").toDouble(0.0);
    if (c.value(u"loopLengthTicks").isDouble()) ctx.loopLengthTicks = c.value(u"loopLengthTicks").toDouble();
    ctx.patternPhaseTicks = c.value(u"patternPhaseTicks").toDouble(0.0);
    ctx.clipStartDocTick = c.value(u"clipStartDocTick").toDouble(0.0);
    if (c.value(u"rowCycles").isObject()) ctx.rowCycles = parsePatternRowCycles(c.value(u"rowCycles"));
    if (c.value(u"chords").isArray()) {
        std::vector<nt::schema::TimelineChord> cv;
        for (const auto& ch : c.value(u"chords").toArray()) {
            cv.push_back(nt::schema::TimelineChord::fromJson(ch.toObject()));
        }
        chordsHolder = nt::schema::List<nt::schema::TimelineChord>(cv.begin(), cv.end());
        ctx.chords = &chordsHolder;
    }
    if (c.contains(u"key") && !c.value(u"key").isNull()) ctx.key = resolveStepKey(c.value(u"key"));
    if (c.value(u"instrument").isObject()) {
        rawInstHolder = c.value(u"instrument").toObject();
        instHolder = nt::schema::fromJson_MidiInstrument(rawInstHolder);
        ctx.instrument = &(*instHolder);
    }
    return ctx;
}

QJsonObject normalizePattern(const QJsonObject& partial = {}) {
    return typed::normalizePattern(nt::schema::StepPattern::fromJson(partial)).toJson();
}

QJsonObject normalizeStep(const QJsonObject& step = {}) {
    const auto n = typed::normalizeStep(nt::schema::StepCell::fromJson(step));
    QJsonObject cond{{"type", n.condition.type}};
    if (n.condition.type == u"recurrence") {
        cond.insert("cycles", n.condition.cycles);
        cond.insert("iteration", n.condition.iteration);
    }
    QJsonObject out{{"on", n.on}, {"velocity", n.velocity}, {"gate", n.gate}, {"tie", n.tie},
                    {"note", n.note}, {"repeat", n.repeat}, {"chance", n.chance}, {"offset", n.offset},
                    {"skip", n.skip}, {"condition", cond}, {"articulation", n.articulation},
                    {"velocityRamp", n.velocityRamp}, {"velocityCurve", n.velocityCurve},
                    {"distribution", n.distribution}};
    if (n.octave) out.insert("octave", *n.octave);
    if (n.stepRate) out.insert("stepRate", *n.stepRate);
    if (n.value) out.insert("value", *n.value);
    if (n.midiChannel) out.insert("midiChannel", *n.midiChannel);
    return out;
}

QJsonObject compactStep(const QJsonObject& step) {
    return typed::compactStep(nt::schema::StepCell::fromJson(step)).toJson();
}

QJsonObject expandPatternJson(const QJsonObject& pattern, const QJsonObject& ctxJson) {
    nt::schema::List<nt::schema::TimelineChord> ch;
    std::optional<nt::schema::MidiInstrument> inst;
    QJsonObject rawInst;
    return resultToJson(nt::midi::expandPattern(nt::schema::StepPattern::fromJson(pattern),
                                                ctxFromJson(ctxJson, ch, inst, rawInst)));
}

QJsonObject expandPatternClipJson(const QJsonObject& clip, const QJsonObject& doc = {}) {
    const auto d = nt::schema::Document::fromJson(doc);
    const auto r = nt::midi::expandPatternClip(nt::schema::TimelineClip::fromJson(clip), &d);
    return r ? resultToJson(*r) : QJsonObject{};
}

QJsonObject expandPatternClipForPlaybackJson(const QJsonObject& clip, const QJsonObject& doc = {}) {
    const auto d = nt::schema::Document::fromJson(doc);
    const auto r = nt::midi::expandPatternClipForPlayback(nt::schema::TimelineClip::fromJson(clip), &d);
    return r ? resultToJson(*r) : QJsonObject{};
}

QJsonArray deriveTrackAutomationJson(const QJsonObject& track, const QJsonArray& clips, const QJsonObject& doc = {}) {
    const auto d = nt::schema::Document::fromJson(doc);
    std::vector<nt::schema::TimelineClip> cv;
    for (const auto& c : clips) cv.push_back(nt::schema::TimelineClip::fromJson(c.toObject()));
    return lanesToJson(nt::midi::deriveTrackAutomationFromPatterns(nt::schema::TimelineTrack::fromJson(track), cv, &d));
}

QJsonObject midiToPatternJson(const QJsonArray& notes, const QJsonArray& controllers, const QJsonObject& options) {
    std::vector<nt::schema::MidiNote> nv;
    for (const auto& n : notes) nv.push_back(nt::schema::MidiNote::fromJson(n.toObject()));
    std::vector<nt::schema::MidiControllerLane> cv;
    for (const auto& l : controllers) cv.push_back(nt::schema::MidiControllerLane::fromJson(l.toObject()));
    MidiToPatternOptions opts;
    if (options.contains(u"stepRate")) {
        if (options.value(u"stepRate").isString()) opts.stepRate = options.value(u"stepRate").toString();
        else opts.invalidStepRate = true;
    }
    opts.windowStartTick = options.value(u"windowStartTick").toDouble(0.0);
    opts.clipLengthTicks = options.value(u"clipLengthTicks").toDouble(3840.0);
    if (options.value(u"name").isString()) opts.name = options.value(u"name").toString();
    if (options.value(u"seed").isDouble()) opts.seed = options.value(u"seed").toDouble();
    std::optional<nt::schema::MidiInstrument> inst;
    if (options.value(u"instrument").isObject()) {
        inst = nt::schema::fromJson_MidiInstrument(options.value(u"instrument").toObject());
        opts.instrument = &(*inst);
    }
    return m2pToJson(nt::midi::midiToPattern(nt::schema::List<nt::schema::MidiNote>(nv.begin(), nv.end()),
                                             nt::schema::List<nt::schema::MidiControllerLane>(cv.begin(), cv.end()), opts));
}

std::vector<RowScheduleEntry> rowScheduleJson(const QJsonObject& row, std::uint32_t seed, std::uint32_t cycle = 0) {
    return nt::midi::rowSchedule(nt::schema::StepRow::fromJson(row), seed, cycle);
}

std::int64_t patternMusicalLengthTicksJson(const QJsonObject& pattern) {
    return nt::midi::patternMusicalLengthTicks(nt::schema::StepPattern::fromJson(pattern));
}

std::optional<int> stepPitchJson(const QJsonObject& row, const QJsonObject& step) {
    return nt::midi::stepPitch(nt::schema::StepRow::fromJson(row), nt::schema::StepCell::fromJson(step));
}

QJsonObject patternFromTextJson(const QString& text, QString* error = nullptr) {
    const auto p = typed::patternFromText(text, QStringLiteral("Pattern"), QJsonValue(), QStringLiteral("1/16"), {}, error);
    return p ? p->toJson() : QJsonObject{};
}

QString patternToTextJson(const QJsonObject& pattern) {
    return typed::patternToText(nt::schema::StepPattern::fromJson(pattern), {});
}

QJsonObject setStepValueJson(const QJsonObject& row, int idx, const QJsonObject& values) {
    return typed::setStepValue(nt::schema::StepRow::fromJson(row), idx, values, false, nullptr).toJson();
}

// Constant DC generator processor for testing insert effect automation gain.
// Owned by TrackPlan::processors, whose registry interface requires shared_ptr.
// Thread affinity: control-thread constructed, audio-thread process() (no locks/allocs).
class ConstantToneProcessor final : public nt::audio::BlockProcessor {
public:
    ConstantToneProcessor() { id = "test-tone"; }
    bool hasPendingOutput(int) const noexcept override { return true; }
    void process(std::span<float> stereo, const nt::audio::BlockContext&) noexcept override {
        for (float& s : stereo) {
            s = 0.5f;
        }
    }
};

// Test-owned probe, constructed and destroyed on the test thread. process()
// and setParameter() use only scalar state on the simulated callback thread.
class ParameterProbe final : public nt::audio::BlockProcessor {
public:
    int writes = 0;
    double last = 0;
    bool finite = true;
    bool setParameter(std::string_view, double value) noexcept override {
        ++writes; last = value; finite = finite && std::isfinite(value); return true;
    }
    void process(std::span<float>, const nt::audio::BlockContext&) noexcept override {}
};

}  // namespace

class TestPatternExpand : public QObject {
    Q_OBJECT

private slots:
    void juceInstrumentFromDocument() {
        const auto parsed = nt::parseTimeline(QJsonObject{
            {"tracks", QJsonArray{QJsonObject{{"id", "t"}, {"type", "midi"},
                {"instrument", QJsonObject{{"type", "juce"}, {"device", "prophetx"}, {"gainDb", -6}}}}}},
            {"clips", QJsonArray{QJsonObject{{"id", "c"}, {"trackId", "t"}, {"mediaType", "midi"},
                {"startMs", 0}, {"durationMs", 1000},
                {"notes", QJsonArray{QJsonObject{{"pitch", 60}, {"velocity", 100}, {"startTick", 0}, {"durationTick", 960}}}}}}}});
        QVERIFY(parsed.timeline);
        auto plan = nt::audio::buildMixPlan(requireValue(parsed.timeline));
        nt::audio::prepareMixPlan(plan, 48000);
        QVERIFY(!plan.tracks.empty());
        QVERIFY(!plan.tracks.front().processors.empty());
        QCOMPARE(plan.tracks.front().processors.front()->id, std::string("instrument"));
        std::array<float, 256> samples{};
        nt::audio::MixStats stats{};
        double energy = 0;
        nt::testing::allocations = 0;
        nt::testing::countAllocations = true;
        for (int block = 0; block < 32; ++block) {
            samples.fill(0);
            nt::audio::mixBlock(plan, nullptr, 48000, block * 128.0 / 48.0, 1000.0 / 48000, 128, samples.data(), stats);
            for (float sample : samples) { energy += static_cast<double>(sample) * sample; }
        }
        nt::testing::countAllocations = false;
        QCOMPARE(static_cast<std::size_t>(nt::testing::allocations), std::size_t{0});
        QVERIFY(std::isfinite(energy) && energy > 1e-10);
    }

    // ASTRA-NAT-MED-6: JUCE instruments respect MIDI clip gain, fades, and overlapping clip envelopes.
    void juceInstrumentAppliesClipGainAndFades() {
        const auto renderTrack = [](const QJsonArray& clips, int blocks) {
            const auto parsed = nt::parseTimeline(QJsonObject{
                {"tracks", QJsonArray{QJsonObject{{"id", "t"}, {"type", "midi"},
                    {"instrument", QJsonObject{{"type", "juce"}, {"device", "prophetx"}, {"gainDb", 0}}}}}},
                {"clips", clips}});
            Q_ASSERT(parsed.timeline);
            auto plan = nt::audio::buildMixPlan(requireValue(parsed.timeline));
            nt::audio::prepareMixPlan(plan, 48000);
            std::vector<float> pcm(static_cast<std::size_t>(blocks) * 128 * 2, 0.0f);
            nt::audio::MixStats stats{};
            nt::testing::allocations = 0;
            nt::testing::countAllocations = true;
            for (int b = 0; b < blocks; ++b) {
                nt::audio::mixBlock(plan, nullptr, 48000, b * 128.0 / 48.0, 1000.0 / 48000.0,
                                    128, pcm.data() + static_cast<std::size_t>(b) * 256, stats);
            }
            nt::testing::countAllocations = false;
            Q_ASSERT(nt::testing::allocations == 0);
            return pcm;
        };
        const auto rmsOf = [](const std::vector<float>& pcm, std::size_t fromFrame, std::size_t toFrame) {
            double sum = 0.0;
            for (std::size_t f = fromFrame; f < toFrame; ++f) {
                const double l = pcm[f * 2];
                const double r = pcm[f * 2 + 1];
                sum += l * l + r * r;
            }
            return std::sqrt(sum / static_cast<double>((toFrame - fromFrame) * 2));
        };
        const auto makeClip = [](const QString& id, double startMs, double durMs, double volumeDb,
                                 double fadeInMs = 0.0, double fadeOutMs = 0.0) {
            return QJsonObject{
                {"id", id}, {"trackId", "t"}, {"mediaType", "midi"},
                {"startMs", startMs}, {"durationMs", durMs},
                {"volumeDb", volumeDb}, {"fadeInMs", fadeInMs}, {"fadeOutMs", fadeOutMs},
                {"notes", QJsonArray{QJsonObject{{"pitch", 60}, {"velocity", 100},
                    {"startTick", 0}, {"durationTick", 960}}}}};
        };

        const auto unity = renderTrack(QJsonArray{makeClip("c1", 0.0, 500.0, 0.0)}, 192);
        const auto quiet = renderTrack(QJsonArray{makeClip("c1", 0.0, 500.0, -30.0)}, 192);
        const double rmsUnity = rmsOf(unity, 2400, 12000);
        const double rmsQuiet = rmsOf(quiet, 2400, 12000);
        QVERIFY(rmsUnity > 1e-4);
        const double dbDiff = 20.0 * std::log10(std::max(rmsQuiet, 1e-12) / rmsUnity);
        QVERIFY2(std::abs(dbDiff - (-30.0)) < 0.5,
                 qPrintable(QStringLiteral("Expected -30 dB clip gain difference, got %1 dB").arg(dbDiff)));

        // Timed fade-in: first 10 ms of a 200 ms fade-in must be strongly attenuated vs unity.
        const auto faded = renderTrack(QJsonArray{makeClip("c1", 0.0, 500.0, 0.0, 200.0, 0.0)}, 192);
        const double earlyUnity = rmsOf(unity, 0, 480);
        const double earlyFaded = rmsOf(faded, 0, 480);
        if (earlyUnity > 1e-5) {
            QVERIFY(earlyFaded < earlyUnity * 0.15);
        }
    }
    void reviewF3NativeInstrumentCallbackAllocations_data() {
        QTest::addColumn<int>("noteCount");
        QTest::newRow("one-note") << 1;
        QTest::newRow("4096-overlapping-notes") << 4096;
    }
    void reviewF3NativeInstrumentCallbackAllocations() {
        QFETCH(int, noteCount);
        const auto pattern = normalizePattern({{"lengthSteps", 1}, {"rows", QJsonArray{
            QJsonObject{{"id", "n"}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 60}}}, {"steps", QJsonArray{QJsonObject{{"on", true}}}}},
            QJsonObject{{"id", "a"}, {"assignment", QJsonObject{{"type", "automation"}, {"target", QJsonObject{{"kind", "device"}, {"deviceId", "instrument"}, {"param", "filter.cutoff"}}}}},
                {"steps", QJsonArray{QJsonObject{{"on", true}, {"value", 1200}}}}}}}});
        QJsonArray clips{QJsonObject{{"id", "c"}, {"trackId", "t"}, {"mediaType", "midi"},
            {"startMs", 0}, {"durationMs", 1000}, {"pattern", pattern}}};
        if (noteCount > 1) {
            QJsonArray notes;
            for (int i = 1; i < noteCount; ++i) {
                notes.append(QJsonObject{{"id", QString("extra-%1").arg(i)}, {"pitch", 60}, {"velocity", 100},
                    {"startTick", 0}, {"durationTick", 1920}});
            }
            clips.append(QJsonObject{{"id", "extra"}, {"trackId", "t"}, {"mediaType", "midi"},
                {"startMs", 0}, {"durationMs", 1000}, {"notes", notes}});
        }
        const auto parsed = nt::parseTimeline(QJsonObject{{"tracks", QJsonArray{QJsonObject{{"id", "t"}, {"type", "midi"},
            {"instrument", QJsonObject{{"type", "subtractive"}, {"waveform", "saw"}, {"cutoffHz", 18000}, {"resonance", 0.707},
                {"attackMs", 0}, {"decayMs", 0}, {"sustain", 1}, {"releaseMs", 0}, {"gainDb", 0}}}}}},
            {"clips", clips}});
        QVERIFY(parsed.timeline);
        auto plan = nt::audio::buildMixPlan(requireValue(parsed.timeline));
        nt::audio::prepareMixPlan(plan, 48000);
        QVERIFY(nt::testing::countsAnAllocation());
        std::array<float, 256> samples{}; nt::audio::MixStats stats{};
        nt::testing::allocations = 0; nt::testing::countAllocations = true;
        nt::audio::mixBlock(plan, nullptr, 48000, 0, 1000.0/48000, 128, samples.data(), stats);
        for (auto& bus : plan.tracks) { for (auto& processor : bus.processors) { processor->reset(); } }
        nt::testing::countAllocations = false;
        const auto allocationCount = nt::testing::allocations;
        QCOMPARE(allocationCount, std::size_t{0});
        QVERIFY(std::ranges::any_of(samples, [](float v) { return std::abs(v) > 1e-4f; }));
    }
    void reviewF2OversizedEqGainClampsAtDspBoundary() {
        nt::audio::effects::ensureRegistered();
        const auto tone = nt::audio::registerMixPlanStage("review-eq-tone",
            [](const nt::Timeline&, nt::audio::MixPlan& plan) {
                nt::audio::TrackPlan bus; bus.trackId = "m1";
                bus.processors.push_back(std::make_shared<ConstantToneProcessor>());
                plan.tracks.push_back(std::move(bus));
            }, -10);
        const auto cleanup = qScopeGuard([tone] { nt::audio::unregisterMixPlanStage(tone); });
        const auto pattern = normalizePattern({{"lengthSteps", 1}, {"rows", QJsonArray{QJsonObject{
            {"id", "eq-row"}, {"assignment", QJsonObject{{"type", "automation"}, {"target", QJsonObject{
                {"kind", "device"}, {"deviceId", "eq"}, {"param", "lowGainDb"}}}}},
            {"steps", QJsonArray{QJsonObject{{"on", true}, {"value", 1e300}}}}}}}});
        const auto makePlan = [&](bool automated) {
            const QJsonObject effect{{"id", "eq"}, {"type", "eq3"}, {"enabled", true}, {"lowGainDb", automated ? 0.0 : 24.0}};
            const QJsonObject raw{{"tracks", QJsonArray{QJsonObject{{"id", "m1"}, {"type", "midi"}, {"effects", QJsonArray{effect}}}}},
                {"clips", automated ? QJsonArray{QJsonObject{{"id", "c"}, {"trackId", "m1"}, {"mediaType", "midi"},
                    {"startMs", 0}, {"durationMs", 1000}, {"pattern", pattern}}} : QJsonArray{}}};
            const auto parsed = nt::parseTimeline(raw);
            if (!parsed.timeline) qFatal("%s", qPrintable(parsed.error));
            auto plan = nt::audio::buildMixPlan(*parsed.timeline);
            runPatternDeviceAutomationStage(*parsed.timeline, plan);
            nt::audio::prepareMixPlan(plan, 48000);
            return plan;
        };
        auto actual = makePlan(true), reference = makePlan(false);
        std::array<float, 256> got{}, want{};
        for (int block = 0; block < 20; ++block) {
            nt::audio::MixStats a{}, b{};
            const double ms = block * 128 * 1000.0 / 48000;
            nt::audio::mixBlock(actual, nullptr, 48000, ms, 1000.0/48000, 128, got.data(), a);
            nt::audio::mixBlock(reference, nullptr, 48000, ms, 1000.0/48000, 128, want.data(), b);
        }
        QVERIFY(std::isfinite(got.back()));
        QVERIFY(std::abs(want.back()) > 1.0f);
        QVERIFY(std::abs(got.back() - want.back()) < 1e-4f);
    }
    void reviewF12RejectsInvalidRateDirectly() {
        const auto result = midiToPatternJson({}, {}, {{"stepRate", "1/12"}});
        QVERIFY(result.contains("error"));
        QVERIFY(!result.contains("pattern"));
    }
    void reviewF17HugeSeedAndTonic() {
        QCOMPARE(normalizePattern({{"seed", 1e20}}).value("seed").toDouble(), 1661992960.0);
        QCOMPARE(resolveStepKey(QJsonObject{{"tonic", 1e20}, {"mode", "major"}}).tonic, 4);
    }
    void reviewF18LargeCycleCounter() {
        QJsonObject fixture;
        for (const auto& value : loadOracle().value("fixtures").toArray()) {
            if (value.toObject().value("id").toString() == "review_F18_large_cycle") fixture = value.toObject();
        }
        QVERIFY(!fixture.isEmpty());
        QCOMPARE(expandPatternJson(fixture.value("pattern").toObject(), fixture.value("ctx").toObject()), fixture.value("expected").toObject());
    }
    void reviewF24PlaybackAndOverlayOracle() {
        const auto oracle = loadOracle();
        const auto playback = oracle.value("reviewPlayback").toArray();
        QVERIFY(!playback.isEmpty());
        for (const auto& value : playback) {
            const auto v = value.toObject();
            const auto got = expandPatternClipForPlaybackJson(v.value("clip").toObject(), v.value("doc").toObject());
            QCOMPARE(got.value("notes"), v.value("notes"));
            QCOMPARE(got.value("controllers"), v.value("controllers"));
        }
        const auto overlays = oracle.value("reviewDerivedAutomation").toArray();
        QVERIFY(!overlays.isEmpty());
        for (const auto& value : overlays) {
            const auto v = value.toObject();
            const auto got = deriveTrackAutomationJson(v.value("track").toObject(), v.value("clips").toArray(), v.value("doc").toObject());
            QCOMPARE(got, v.value("expected").toArray());
        }
    }
    void reviewF24EveryFactoryEntryCreatesOnTrack() {
        const auto entries = loadOracle().value("reviewFactory").toArray();
        QVERIFY(!entries.isEmpty());
        QCOMPARE(factoryStepPatternLibrary().size(), entries.size());
        for (const auto& value : entries) {
            const auto entry = value.toObject();
            const QJsonObject doc{{"tracks", QJsonArray{QJsonObject{{"id", "t"}, {"type", "midi"}}}}, {"clips", QJsonArray{}}};
            const auto result = nt::midi::testing::runStepPatternOpJson(doc, "apply_step_pattern", {{"trackId", "t"}, {"atBar", 2}, {"pattern", entry.value("id")}});
            QVERIFY2(result.ok, qPrintable(result.error));
            const auto clip = result.nextDocument.value("clips").toArray().first().toObject();
            QCOMPARE(clip.value("startMs").toDouble(), 2000.0);
            const auto pattern = clip.value("pattern").toObject();
            QVERIFY2(validateStepPattern(pattern).isEmpty(), qPrintable(entry.value("id").toString()));
            auto expected = entry.value("pattern").toObject(); expected.insert("seed", pattern.value("seed"));
            QCOMPARE(pattern, expected);
            if (entry.contains("instrument")) {
                QVERIFY(result.result.value("instrumentApplied").toBool());
                QCOMPARE(result.nextDocument.value("tracks").toArray().first().toObject().value("instrument"), entry.value("instrument"));
            }
        }
    }
    void reviewF24ConversionCaps() {
        const auto cases = loadOracle().value("reviewConversions").toArray();
        QVERIFY(!cases.isEmpty());
        for (const auto& value : cases) {
            const auto c = value.toObject();
            QCOMPARE(midiToPatternJson(c.value("notes").toArray(), c.value("controllers").toArray(), c.value("options").toObject()), c.value("expected").toObject());
        }
    }
    void reviewF24PlaybackRegionParams() {
        const auto pattern = normalizePattern({{"lengthSteps", 1}, {"rows", QJsonArray{QJsonObject{
            {"id", "r"}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 60}}},
            {"steps", QJsonArray{QJsonObject{{"on", true}, {"velocity", 100}}}}}}}});
        const QJsonObject clip{{"id", "c"}, {"trackId", "t"}, {"mediaType", "midi"}, {"durationMs", 125},
            {"transpose", 2}, {"velocityOffset", -10}, {"pattern", pattern}};
        const auto notes = expandPatternClipForPlaybackJson(clip).value("notes").toArray();
        QCOMPARE(notes.size(), 1);
        QCOMPARE(notes.first().toObject().value("pitch").toInt(), 62);
        QCOMPARE(notes.first().toObject().value("velocity").toInt(), 90);
    }
    void reviewAudioRouting_data() {
        QTest::addColumn<QString>("device"); QTest::addColumn<double>("value"); QTest::addColumn<int>("expectedWrites");
        QTest::addColumn<QString>("effectType"); QTest::addColumn<QString>("param"); QTest::addColumn<bool>("stored");
        QTest::newRow("F1-one-writer") << QString("g") << -6.0 << 1 << QString("gain") << QString("gainDb") << true;
        QTest::newRow("F2-finite-gain") << QString("g") << 800.0 << 1 << QString("gain") << QString("gainDb") << false;
        QTest::newRow("F3-instrument") << QString("instrument") << 1000.0 << 1 << QString("gain") << QString("filter.cutoff") << false;
        QTest::newRow("F24-filter") << QString("g") << 1200.0 << 1 << QString("filter") << QString("frequency") << true;
        QTest::newRow("F24-eq3") << QString("g") << -6.0 << 1 << QString("eq3") << QString("midGainDb") << true;
        QTest::newRow("F24-compressor") << QString("g") << 4.0 << 1 << QString("compressor") << QString("ratio") << true;
    }
    void reviewAudioRouting() {
        QFETCH(QString, device); QFETCH(double, value); QFETCH(int, expectedWrites);
        QFETCH(QString, effectType); QFETCH(QString, param); QFETCH(bool, stored);
        const QJsonObject target{{"kind", "device"}, {"deviceId", device}, {"param", param}};
        const auto pattern = normalizePattern({{"lengthSteps", 2}, {"automationMode", "slide"}, {"rows", QJsonArray{QJsonObject{
            {"id", "r"}, {"assignment", QJsonObject{{"type", "automation"}, {"target", target}}},
            {"steps", QJsonArray{QJsonObject{{"on", true}, {"value", value}}, QJsonObject{{"on", true}, {"value", value * 2}}}}}}}});
        const QJsonObject raw{{"tracks", QJsonArray{QJsonObject{{"id", "t"}, {"type", "midi"},
            {"effects", QJsonArray{QJsonObject{{"id", "g"}, {"type", effectType}, {"gainDb", 0}}}},
            {"automation", QJsonArray{QJsonObject{{"id", "stored"}, {"target", target}, {"points", QJsonArray{QJsonObject{{"timeMs", 0}, {"value", value / 2}}}}}}}}}},
            {"clips", QJsonArray{QJsonObject{{"id", "c"}, {"trackId", "t"}, {"mediaType", "midi"}, {"startMs", 0}, {"durationMs", 250}, {"pattern", pattern}}}}};
        const auto parsed = nt::parseTimeline(raw); QVERIFY2(parsed.timeline.has_value(), qPrintable(parsed.error));
        nt::audio::MixPlan plan;
        nt::audio::TrackPlan bus; bus.trackId = "t";
        // Shared because both the plan and test inspect the same processor.
        auto probe = std::make_shared<ParameterProbe>(); probe->id = device.toStdString();
        bus.processors.push_back(probe); plan.tracks.push_back(std::move(bus));
        runPatternDeviceAutomationStage(requireValue(parsed.timeline), plan);
        if (stored) nt::audio::applyMixPlanStage("automation", requireValue(parsed.timeline), plan);
        std::array<float, 2> sample{};
        nt::audio::BlockContext ctx{}; ctx.timelineMs = 25; ctx.msPerFrame = 1000.0/48000; ctx.sampleRate = 48000;
        plan.tracks.front().processors.front()->process(sample, ctx);
        QCOMPARE(probe->writes, expectedWrites);
        QVERIFY(probe->finite);
        if (device == "instrument" || effectType != "gain") {
            QVERIFY(std::abs(probe->last - value * 1.2) < 1e-3);
        }
    }
    void reviewF4BootstrapAvailable() {
        QVERIFY(nt::audio::hasMixPlanStage("patternDeviceAutomation"));
    }
    void reviewF4RegistrationIdempotent() {
        const bool alreadyRegistered = nt::audio::hasMixPlanStage("patternDeviceAutomation");
        const auto first = registerPatternAutomationStage();
        const auto second = registerPatternAutomationStage();
        if (!alreadyRegistered) nt::audio::unregisterMixPlanStage(first);
        if (first != second) nt::audio::unregisterMixPlanStage(second);
        QCOMPARE(first, second);
    }
    void reviewF6NegativeCycle() {
        if (!qEnvironmentVariableIsSet("SQ1C_CYCLE_CHILD")) {
            QProcess child;
            auto env = QProcessEnvironment::systemEnvironment(); env.insert("SQ1C_CYCLE_CHILD", "1");
            child.setProcessEnvironment(env);
            child.start(QCoreApplication::applicationFilePath(), {"reviewF6NegativeCycle"});
            const bool finished = child.waitForFinished(1500);
            if (!finished) { child.kill(); child.waitForFinished(); }
            QVERIFY2(finished, "Negative wander cycle hangs in playOrder");
            QCOMPARE(child.exitCode(), 0);
            return;
        }
        const auto pattern = normalizePattern({{"lengthSteps", 2}, {"playback", "wander"}, {"rows", QJsonArray{QJsonObject{
            {"id", "r"}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 60}}},
            {"steps", QJsonArray{QJsonObject{{"on", true}}, QJsonObject{{"on", true}}}}}}}});
        const auto got = expandPatternJson(pattern, {{"clipLengthTicks", 480}, {"rowCycles", QJsonObject{{"r", QJsonObject{{"cycleOffset", -1}}}}}});
        QVERIFY(!got.value("notes").toArray().isEmpty());
    }
    void reviewF18BoundsExpansionWork() {
        const auto pattern = normalizePattern();
        const auto result = expandPatternJson(pattern, {{"clipLengthTicks", 6912000}, {"loopLengthTicks", 1}});
        QVERIFY2(result.contains("error"), "Excessive loop segmentation must return an explicit resource error");
    }
    void reviewF23FixtureExercisesLast() {
        bool lastCovered = false;
        for (const auto& fv : loadOracle().value("fixtures").toArray()) {
            const auto f = fv.toObject();
            for (const auto& rv : f.value("pattern").toObject().value("rows").toArray()) {
                const auto row = rv.toObject();
                const auto steps = row.value("steps").toArray();
                for (qsizetype i = 0; i < steps.size(); ++i) {
                    if (steps.at(i).toObject().value("condition").toObject().value("type").toString() != "last") continue;
                    for (const auto& nv : f.value("expected").toObject().value("notes").toArray()) {
                        const auto id = nv.toObject().value("id").toString().split(':');
                        if (id.size() >= 6 && id.at(1) == row.value("id").toString() && id.at(4).toInt() == i) lastCovered = true;
                    }
                }
            }
        }
        QVERIFY(lastCovered);
    }
    void reviewF8FirstChordTrackWins() {
        const auto pattern = normalizePattern({{"pitchSource", "chords"}, {"rows", QJsonArray{QJsonObject{
            {"id", "r"}, {"assignment", QJsonObject{{"type", "degree"}, {"degree", "root"}, {"octave", 3}}},
            {"steps", QJsonArray{QJsonObject{{"on", true}}}}}}}});
        const QJsonObject clip{{"id", "c"}, {"trackId", "t"}, {"mediaType", "midi"}, {"durationMs", 500}, {"pattern", pattern}};
        const QJsonObject chord{{"id", "ch"}, {"startTick", 0}, {"durationTick", 3840}, {"root", 0}, {"quality", "maj"}};
        const QJsonObject doc{{"tracks", QJsonArray{QJsonObject{{"id", "empty"}, {"type", "chord"}},
            QJsonObject{{"id", "full"}, {"type", "chord"}, {"chords", QJsonArray{chord}}}}}};
        QVERIFY(expandPatternClipJson(clip, doc).value("notes").toArray().isEmpty());
    }
    void reviewF11AtBarAndInstrument() {
        const QJsonObject doc{{"tempo", QJsonObject{{"bpm", 120}, {"offsetMs", 100}}},
            {"tracks", QJsonArray{QJsonObject{{"id", "t"}, {"type", "midi"}}}}, {"clips", QJsonArray{}}};
        const auto out = nt::midi::testing::runStepPatternOpJson(doc, "apply_step_pattern", {{"trackId", "t"}, {"atBar", 5}, {"pattern", "Boom Bap"}});
        QVERIFY2(out.ok, qPrintable(out.error));
        QCOMPARE(out.nextDocument.value("clips").toArray().first().toObject().value("startMs").toDouble(), 8100.0);
        QVERIFY(out.result.value("instrumentApplied").toBool());
        QCOMPARE(out.result.value("instrumentPreset").toString(), QString("dr1-tr-void"));
        QVERIFY(out.nextDocument.value("tracks").toArray().first().toObject().value("instrument").isObject());
    }
    void reviewF16BakedIdsUnique_data() {
        QTest::addColumn<bool>("automation");
        QTest::addColumn<int>("stepCount"); QTest::addColumn<double>("clipDuration");
        QTest::newRow("notes") << false << 2 << 1000.0;
        QTest::newRow("controller-points") << true << 2 << 1000.0;
        QTest::newRow("large-notes") << false << 64 << 512000.0;
    }
    void reviewF16BakedIdsUnique() {
        QFETCH(bool, automation); QFETCH(int, stepCount); QFETCH(double, clipDuration);
        QJsonArray steps;
        for (int i = 0; i < stepCount; ++i) steps.append(QJsonObject{{"on", true}, {"value", i}});
        const QJsonObject assignment = automation
            ? QJsonObject{{"type", "automation"}, {"target", QJsonObject{{"kind", "cc"}, {"cc", 74}}}}
            : QJsonObject{{"type", "note"}, {"pitch", 60}};
        const auto pattern = normalizePattern({{"lengthSteps", stepCount}, {"playback", "pingPong"}, {"rows", QJsonArray{QJsonObject{
            {"id", "r"}, {"assignment", assignment},
            {"steps", steps}}}}});
        const QJsonObject doc{{"tracks", QJsonArray{QJsonObject{{"id", "t"}, {"type", "midi"}}}}, {"clips", QJsonArray{
            QJsonObject{{"id", "c"}, {"trackId", "t"}, {"mediaType", "midi"}, {"durationMs", clipDuration}, {"pattern", pattern}}}}};
        const auto out = nt::midi::testing::runStepPatternOpJson(doc, "convert_pattern_to_midi", {{"clipIds", QJsonArray{"c"}}});
        QVERIFY2(out.ok, qPrintable(out.error));
        QSet<QString> ids;
        const auto baked = out.nextDocument.value("clips").toArray().first().toObject();
        const auto notes = automation ? baked.value("controllers").toArray().first().toObject().value("points").toArray()
                                      : baked.value("notes").toArray();
        for (const auto& n : notes) { const auto id = n.toObject().value("id").toString(); QVERIFY(!ids.contains(id)); ids.insert(id); }
        QVERIFY(notes.size() > 2);
    }
    void reviewF17LargeClipLength() {
        const auto converted = midiToPatternJson({}, {}, {{"clipLengthTicks", 1e20}, {"stepRate", "1/64"}});
        QCOMPARE(converted.value("pattern").toObject().value("lengthSteps").toInt(), 64);
    }
    void reviewF19LoadValidation_data() {
        QTest::addColumn<QJsonObject>("patch");
        QTest::newRow("null-pattern") << QJsonObject{{"pattern", QJsonValue::Null}};
        QTest::newRow("null-notes") << QJsonObject{{"notes", QJsonValue::Null}};
        QTest::newRow("invalid-pattern") << QJsonObject{{"pattern", QJsonObject{{"version", 99}, {"rows", "bad"}}}};
        QTest::newRow("negative-phase") << QJsonObject{{"patternPhaseTicks", -1}};
        QTest::newRow("fractional-cycle") << QJsonObject{{"patternRowCycles", QJsonObject{{"r", QJsonObject{{"cycleOffset", 1.5}}}}}};
    }
    void reviewF19LoadValidation() {
        QFETCH(QJsonObject, patch);
        QJsonObject clip{{"id", "c"}, {"trackId", "t"}, {"mediaType", "midi"}, {"durationMs", 2000}, {"startMs", 0}};
        for (auto it = patch.begin(); it != patch.end(); ++it) clip.insert(it.key(), it.value());
        const auto parsed = nt::parseTimeline({{"tracks", QJsonArray{QJsonObject{{"id", "t"}, {"type", "midi"}}}}, {"clips", QJsonArray{clip}}});
        QVERIFY(!parsed.timeline.has_value());
    }
    void reviewF15KeySchema() {
        bool found = false;
        for (const auto& value : stepPatternAssistantTools()) {
            const auto tool = value.toMap();
            if (tool.value("name") == "ui_timeline_set_pattern") {
                found = true;
                QVERIFY(tool.value("parameters").toMap().value("properties").toMap().contains("key"));
            }
        }
        QVERIFY(found);
    }
    void reviewInvalidInputs_data() {
        QTest::addColumn<QString>("operation");
        QTest::addColumn<QJsonObject>("args");
        QTest::newRow("F9-fractional-length") << QString("set_pattern") << QJsonObject{{"lengthSteps", 16.5}};
        QTest::newRow("F12-rate") << QString("convert_midi_to_pattern") << QJsonObject{{"clipIds", QJsonArray{"c"}}, {"stepRate", "1/12"}};
        QTest::newRow("F13-scope") << QString("clear_pattern") << QJsonObject{{"scope", "step"}};
        QTest::newRow("F13-mode") << QString("clear_pattern") << QJsonObject{{"mode", "garbage"}};
        QTest::newRow("F13-rowType") << QString("clear_pattern") << QJsonObject{{"rowType", "garbage"}};
        QTest::newRow("F14-pitchSource") << QString("set_pattern") << QJsonObject{{"pitchSource", "chord"}};
        QTest::newRow("F14-key") << QString("set_pattern") << QJsonObject{{"key", QJsonObject{{"tonic", "C"}, {"mode", "dorian"}}}};
        QTest::newRow("F14-empty-rows") << QString("add_pattern_rows") << QJsonObject{{"rows", QJsonArray{}}};
        QTest::newRow("F14-null-step-field") << QString("set_steps") << QJsonObject{{"row", "r"}, {"steps", "1"}, {"values", QJsonObject{{"velocity", QJsonValue::Null}}}};
        QTest::newRow("F14-step-rate") << QString("set_steps") << QJsonObject{{"row", "r"}, {"steps", "1"}, {"values", QJsonObject{{"stepRate", "1/5"}}}};
        QTest::newRow("F14-ramp") << QString("set_steps") << QJsonObject{{"row", "r"}, {"steps", "1"}, {"ramp", QJsonObject{{"field", "velocity"}, {"from", "20"}, {"to", "80"}}}};
    }
    void reviewInvalidInputs() {
        QFETCH(QString, operation);
        QFETCH(QJsonObject, args);
        const auto pat = normalizePattern({{"rows", QJsonArray{QJsonObject{{"id", "r"}, {"name", "r"}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 60}}}}}}});
        QJsonObject clip{{"id", "c"}, {"trackId", "t"}, {"mediaType", "midi"}, {"durationMs", 2000}, {"pattern", pat}};
        if (operation == "convert_midi_to_pattern") { clip.remove("pattern"); clip.insert("notes", QJsonArray{}); }
        const auto doc = QJsonObject{{"tracks", QJsonArray{QJsonObject{{"id", "t"}, {"type", "midi"}}}}, {"clips", QJsonArray{clip}}};
        args.insert("clipId", "c");
        const auto out = nt::midi::testing::runStepPatternOpJson(doc, operation, args);
        QVERIFY2(!out.ok, qPrintable(operation + " accepted invalid input"));
    }
    void reviewF7LocaleTieBreak() {
        QJsonArray rows;
        for (const auto& id : {QString("Kick"), QString("alt"), QString("ALT"), QString("_alt"), QString("-alt"), QString("a2"), QString("a10"), QString::fromUtf8("ä"), QString::fromUtf8("é")}) {
            rows.append(QJsonObject{{"id", id}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 36}}},
                {"steps", QJsonArray{QJsonObject{{"on", true}}}}});
        }
        const auto pattern = normalizePattern({{"lengthSteps", 1}, {"rows", rows}});
        const auto notes = expandPatternJson(pattern, {{"clipLengthTicks", 240}}).value("notes").toArray();
        QCOMPARE(notes.size(), rows.size());
        // Execute the comparator in packages/timeline/src/midi/notes.ts verbatim.
        QProcess node;
        node.start("node", {"-e", "const fs = require('node:fs'); const notes = JSON.parse(fs.readFileSync(0, 'utf8')); notes.sort((a, b) => a.startTick - b.startTick || a.pitch - b.pitch || a.id.localeCompare(b.id)); process.stdout.write(JSON.stringify(notes));"});
        QVERIFY(node.waitForStarted());
        QJsonArray reversed;
        for (qsizetype i = notes.size(); i > 0; --i) { reversed.append(notes.at(i - 1)); }
        node.write(QJsonDocument(reversed).toJson(QJsonDocument::Compact)); node.closeWriteChannel();
        QVERIFY(node.waitForFinished()); QCOMPARE(node.exitCode(), 0);
        QCOMPARE(notes, QJsonDocument::fromJson(node.readAllStandardOutput()).array());
    }

    void reviewF10TsAlsoActivatesAndPromotesNull() {
        const auto pattern = normalizePattern({{"lengthSteps", 1}, {"rows", QJsonArray{QJsonObject{
            {"id", "r"}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 60}}}}}}});
        const auto row = pattern.value("rows").toArray().first().toObject();
        const auto result = setStepValueJson(row, 0, {{"octave", QJsonValue::Null}, {"velocity", QJsonValue::Null}});
        QCOMPARE(result.value("assignment").toObject().value("type").toString(), QString("melodic"));
        QVERIFY(result.value("steps").toArray().first().toObject().value("on").toBool());
    }

    void reviewF17LargeMidiDuration() {
        const auto result = midiToPatternJson(QJsonArray{QJsonObject{{"id", "n"}, {"pitch", 60},
            {"velocity", 100}, {"startTick", 0}, {"durationTick", 200000000000.0}}}, {},
            {{"stepRate", "1/64"}, {"clipLengthTicks", 3840}});
        const auto steps = result.value("pattern").toObject().value("rows").toArray().first().toObject().value("steps").toArray();
        QVERIFY(steps.at(1).toObject().value("tie").toBool());
    }

    void reviewF20ContainerValidation() {
        auto pattern = normalizePattern();
        pattern.insert("rows", "corrupt");
        QVERIFY(!validateStepPattern(pattern).isEmpty());
    }

    void stepRateTicksMatchesAll22Vectors() {
        const auto oracle = loadOracle();
        QVERIFY2(!oracle.isEmpty(), "Failed to load step-pattern-oracle.json");
        const auto rates = oracle.value(u"stepRateTicks").toObject();
        QCOMPARE(rates.size(), 22);
        for (auto it = rates.begin(); it != rates.end(); ++it) {
            const auto key = it.key().toStdString();
            const auto got = stepRateTicks(key);
            QVERIFY2(got.has_value(), qPrintable(it.key()));
            QCOMPARE(requireValue(got), it.value().toInt());
        }
        QVERIFY(!stepRateTicks("1/5").has_value());
        QCOMPARE(nudgeStepRate("1/16", 1), std::string_view("8T"));
        QCOMPARE(nudgeStepRate("1/64", -1), std::string_view("1/64"));
        QCOMPARE(nudgeStepRate("4", 1), std::string_view("4"));
    }

    void stepHashMatchesPinnedVectorsAndDistribution() {
        const auto oracle = loadOracle();
        const auto hashes = oracle.value(u"rowKeyHash").toObject();
        QCOMPARE(rowKeyHash("r1"), static_cast<std::uint32_t>(hashes.value(u"r1").toDouble()));
        QCOMPARE(rowKeyHash("kick"), static_cast<std::uint32_t>(hashes.value(u"kick").toDouble()));
        QCOMPARE(rowKeyHash("über"), static_cast<std::uint32_t>(hashes.value(u"über").toDouble()));

        const auto pinned = oracle.value(u"stepHash").toArray();
        QCOMPARE(pinned.size(), 8);
        for (int step = 0; step < 8; ++step) {
            const double got = stepHash(1u, "r1", static_cast<std::uint32_t>(step), 0u);
            const double want = pinned.at(step).toDouble();
            QCOMPARE(got, want);
        }

        int hits = 0;
        for (std::uint32_t cycle = 0; cycle < 1000; ++cycle) {
            if (stepHash(7u, "r1", 0u, cycle) * 100.0 < 50.0) {
                ++hits;
            }
        }
        QVERIFY2(hits >= 450 && hits <= 550, qPrintable(QStringLiteral("hits=%1").arg(hits)));
    }

    void playOrderMatchesPinnedVectors() {
        const auto oracle = loadOracle();
        const auto po = oracle.value(u"playOrder").toObject();
        auto toVec = [](const QJsonArray& a) {
            std::vector<int> out;
            out.reserve(static_cast<std::size_t>(a.size()));
            for (const auto& v : a) out.push_back(v.toInt());
            return out;
        };
        QCOMPARE(playOrder(4, "forward", 1, 0), toVec(po.value(u"forward_4").toArray()));
        QCOMPARE(playOrder(4, "backward", 1, 0), toVec(po.value(u"backward_4").toArray()));
        QCOMPARE(playOrder(4, "pingPong", 1, 0), toVec(po.value(u"pingPong_4").toArray()));
        QCOMPARE(playOrder(4, "pendulum", 1, 0), toVec(po.value(u"pendulum_4").toArray()));
        QCOMPARE(playOrder(8, "shuffle", 7, 0, "r1"), toVec(po.value(u"shuffle_8_7_0_r1").toArray()));
        QCOMPARE(playOrder(8, "random", 7, 0, "r1"), toVec(po.value(u"random_8_7_0_r1").toArray()));
        QCOMPARE(playOrder(8, "wander", 7, 0, "r1"), toVec(po.value(u"wander_8_7_0_r1").toArray()));
        QCOMPARE(playOrder(8, "wander", 7, 1, "r1"), toVec(po.value(u"wander_8_7_1_r1").toArray()));
        QCOMPARE(playOrder(8, "wander", 7, 2, "r1"), toVec(po.value(u"wander_8_7_2_r1").toArray()));
    }

    void rowScheduleAndMusicalLength() {
        const auto oracle = loadOracle();
        const auto rs = oracle.value(u"rowSchedule").toObject();
        auto checkSched = [](const std::vector<RowScheduleEntry>& got, const QJsonArray& want) {
            QCOMPARE(static_cast<qsizetype>(got.size()), want.size());
            for (qsizetype i = 0; i < want.size(); ++i) {
                const auto o = want.at(i).toObject();
                QCOMPARE(got[static_cast<std::size_t>(i)].stepIndex, o.value(u"stepIndex").toInt());
                QCOMPARE(got[static_cast<std::size_t>(i)].startTick,
                         static_cast<std::int64_t>(o.value(u"startTick").toDouble()));
                QCOMPARE(got[static_cast<std::size_t>(i)].lengthTicks, o.value(u"lengthTicks").toInt());
            }
        };
        const auto plainRow = QJsonObject{{"id", "r1"}, {"loopStart", 0}, {"loopEnd", 4}, {"stepRate", "1/16"},
                                          {"playback", "forward"}, {"lengthSteps", 4},
                                          {"steps", QJsonArray{QJsonObject{}, QJsonObject{}, QJsonObject{}, QJsonObject{}}}};
        checkSched(rowScheduleJson(plainRow, 1, 0), rs.value(u"plain_4").toArray());

        auto skipRow = plainRow;
        skipRow.insert("steps", QJsonArray{QJsonObject{}, QJsonObject{{"skip", true}}, QJsonObject{}, QJsonObject{}});
        checkSched(rowScheduleJson(skipRow, 1, 0), rs.value(u"skip_1").toArray());

        auto ratedRow = plainRow;
        ratedRow.insert("steps", QJsonArray{QJsonObject{}, QJsonObject{{"stepRate", "1/8"}}, QJsonObject{}, QJsonObject{}});
        checkSched(rowScheduleJson(ratedRow, 1, 0), rs.value(u"rate_1_8").toArray());

        const auto fixtures = oracle.value(u"fixtures").toArray();
        QJsonObject polyPattern;
        for (const auto& entry : fixtures) {
            if (entry.toObject().value(u"id").toString() == u"10_polymeter_16_12") {
                polyPattern = entry.toObject().value(u"pattern").toObject();
            }
        }
        QVERIFY(!polyPattern.isEmpty());
        QCOMPARE(patternMusicalLengthTicksJson(polyPattern),
                 static_cast<std::int64_t>(oracle.value(u"musicalLengthPolymeter").toDouble()));
    }

    void swingDelayAndRepeats() {
        const auto oracle = loadOracle();
        for (const auto& v : oracle.value(u"swingDelay").toArray()) {
            const auto o = v.toObject();
            QCOMPARE(swingDelay(static_cast<std::int64_t>(o.value(u"tick").toDouble()),
                                o.value(u"division").toString().toStdString(), o.value(u"swing").toInt()),
                     static_cast<std::int64_t>(o.value(u"expected").toDouble()));
        }
        for (const auto& v : oracle.value(u"repeatPositions").toArray()) {
            const auto o = v.toObject();
            const auto got = repeatPositions(static_cast<std::int64_t>(o.value(u"totalTicks").toDouble()),
                                             o.value(u"repeat").toInt(), o.value(u"distribution").toInt());
            const auto want = o.value(u"expected").toArray();
            QCOMPARE(static_cast<qsizetype>(got.size()), want.size());
            for (qsizetype i = 0; i < want.size(); ++i) {
                QCOMPARE(got[static_cast<std::size_t>(i)], static_cast<std::int64_t>(want.at(i).toDouble()));
            }
        }
        for (const auto& v : oracle.value(u"repeatVelocities").toArray()) {
            const auto o = v.toObject();
            const auto got = repeatVelocities(o.value(u"velocity").toInt(), o.value(u"repeat").toInt(),
                                              o.value(u"ramp").toInt(), o.value(u"curve").toInt());
            const auto want = o.value(u"expected").toArray();
            QCOMPARE(static_cast<qsizetype>(got.size()), want.size());
            for (qsizetype i = 0; i < want.size(); ++i) {
                QCOMPARE(got[static_cast<std::size_t>(i)], want.at(i).toInt());
            }
        }
    }

    void stepPitchAndNormalization() {
        const auto oracle = loadOracle();
        for (const auto& v : oracle.value(u"stepPitch").toArray()) {
            const auto o = v.toObject();
            const auto got = stepPitchJson(o.value(u"row").toObject(), o.value(u"step").toObject());
            QVERIFY(got.has_value());
            QCOMPARE(requireValue(got), o.value(u"expected").toInt());
        }
        const auto defPat = normalizePattern({});
        QCOMPARE(defPat.value(u"version").toInt(), 1);
        QCOMPARE(defPat.value(u"seed").toInt(), 1);
        QCOMPARE(defPat.value(u"lengthSteps").toInt(), 16);
        QCOMPARE(defPat.value(u"stepRate").toString(), QStringLiteral("1/16"));
        QCOMPARE(defPat.value(u"playback").toString(), QStringLiteral("forward"));
        QCOMPARE(defPat.value(u"swingDivision").toString(), QStringLiteral("1/16"));
        QCOMPARE(defPat.value(u"pitchSource").toString(), QStringLiteral("off"));
        QCOMPARE(defPat.value(u"scale").toString(), QStringLiteral("chromatic"));
        QCOMPARE(defPat.value(u"midiChannel").toInt(), 1);
        QCOMPARE(defPat.value(u"automationMode").toString(), QStringLiteral("latch"));
        QCOMPARE(defPat.value(u"name").toString(), QStringLiteral("Pattern"));
        QCOMPARE(defPat.value(u"rows").toArray().size(), 0);

        const auto norm = normalizeStep({});
        QCOMPARE(norm.value(u"velocity").toInt(), 100);
        QCOMPARE(norm.value(u"gate").toInt(), 100);
        QCOMPARE(norm.value(u"chance").toInt(), 100);
        QCOMPARE(compactStep(norm), QJsonObject{});
        QCOMPARE(compactStep({{"on", true}, {"velocity", 100}, {"gate", 80}}),
                 (QJsonObject{{"on", true}, {"gate", 80}}));
    }

    void patternTextAndMidiToPattern() {
        const auto oracle = loadOracle();
        const auto pt = oracle.value(u"patternText").toObject();
        QString err;
        const auto parsed = patternFromTextJson(QStringLiteral("Kick: x.x- ..X."), &err);
        QVERIFY2(err.isEmpty(), qPrintable(err));
        QCOMPARE(parsed, pt.value(u"parsed").toObject());

        const auto rt = patternFromTextJson(pt.value(u"roundTripInput").toString(), &err);
        QVERIFY2(err.isEmpty(), qPrintable(err));
        QCOMPARE(patternToTextJson(rt), pt.value(u"roundTripOutput").toString());

        const auto m2p = oracle.value(u"midiToPattern").toObject();
        const auto gotM2p = midiToPatternJson(m2p.value(u"notes").toArray(), m2p.value(u"controllers").toArray(),
                                              m2p.value(u"options").toObject());
        QCOMPARE(gotM2p, m2p.value(u"expected").toObject());
    }

    // Compare the numbered SQ60 vectors and TS-generated regression fixtures.
    void oracleFixturesExactParity() {
        const auto oracle = loadOracle();
        const auto fixtures = oracle.value(u"fixtures").toArray();
        QVERIFY2(fixtures.size() >= 19, qPrintable(QStringLiteral("Expected >=19 fixtures, got %1").arg(fixtures.size())));

        int oracleCount = 0;
        for (const auto& entry : fixtures) {
            const auto fx = entry.toObject();
            const auto id = fx.value(u"id").toString();
            if (fx.contains(u"oracleNumber")) ++oracleCount;
            const auto actual = expandPatternJson(fx.value(u"pattern").toObject(), fx.value(u"ctx").toObject());
            const auto expected = fx.value(u"expected").toObject();
            const auto actualJson = QJsonDocument(actual).toJson(QJsonDocument::Compact);
            const auto expectedJson = QJsonDocument(expected).toJson(QJsonDocument::Compact);
            QVERIFY2(actual == expected,
                     qPrintable(QStringLiteral("Fixture %1 mismatch!\nActual:   %2\nExpected: %3")
                                    .arg(id, QString::fromUtf8(actualJson), QString::fromUtf8(expectedJson))));
        }
        QCOMPARE(oracleCount, 13);  // 12 numbered SQ60 fixtures (fixture 4 has 4a and 4b)
    }

    void deriveTrackAutomationMatchesPinnedTs() {
        const auto oracle = loadOracle();
        const auto da = oracle.value(u"deriveTrackAutomation").toObject();
        const auto got = deriveTrackAutomationJson(
            da.value(u"track").toObject(), da.value(u"clips").toArray(),
            QJsonObject{{"tracks", QJsonArray{da.value(u"track").toObject()}}, {"tempo", da.value(u"tempo").toObject()}});
        const auto want = da.value(u"expected").toArray();
        QCOMPARE(got.size(), want.size());
        for (qsizetype i = 0; i < got.size(); ++i) {
            auto gotLane = got.at(i).toObject(), wantLane = want.at(i).toObject();
            gotLane.remove("points"); wantLane.remove("points");
            QCOMPARE(gotLane, wantLane);
        }
        const auto gotPts = got.at(0).toObject().value(u"points").toArray();
        const auto wantPts = want.at(0).toObject().value(u"points").toArray();
        QCOMPARE(gotPts.size(), wantPts.size());
        for (qsizetype i = 0; i < wantPts.size(); ++i) {
            const auto gp = gotPts.at(i).toObject();
            const auto wp = wantPts.at(i).toObject();
            QVERIFY(std::abs(gp.value(u"timeMs").toDouble() - wp.value(u"timeMs").toDouble()) < 1e-6);
            QVERIFY(std::abs(gp.value(u"value").toDouble() - wp.value(u"value").toDouble()) < 1e-6);
            QCOMPARE(gp.value(u"easing").toString(), wp.value(u"easing").toString());
        }
    }

    void patternDeviceAutomationStageDrivesTrackInsertRealTime() {
        nt::audio::effects::ensureRegistered();
        const auto toneStage = nt::audio::registerMixPlanStage(
            "test-pattern-auto-tone",
            [](const nt::Timeline& tl, nt::audio::MixPlan& plan) {
                for (const auto& t : tl.tracks) {
                    if (t.id == "m1") {
                        nt::audio::TrackPlan bus;
                        bus.trackId = t.id;
                        bus.processors.push_back(std::make_shared<ConstantToneProcessor>());
                        plan.tracks.push_back(std::move(bus));
                    }
                }
            },
            -10);
        const auto cleanup = qScopeGuard([toneStage] {
            nt::audio::unregisterMixPlanStage(toneStage);
        });

        // Pattern clip [1000ms..3000ms) drives insert "g1" gainDb in latch mode:
        // beat 1 (1000ms): -6 dB (~0.501x), beat 3 (2000ms): 0 dB (1.0x).
        // Stored track automation holds -12 dB (~0.251x) outside the clip.
        const QJsonObject pattern = normalizePattern({
            {"lengthSteps", 4},
            {"stepRate", "1/4"},
            {"rows", QJsonArray{QJsonObject{
                {"id", "g_row"},
                {"assignment", QJsonObject{{"type", "automation"},
                                           {"target", QJsonObject{{"kind", "device"}, {"deviceId", "g1"}, {"param", "gainDb"}}}}},
                {"lengthSteps", 4},
                {"loopStart", 0},
                {"loopEnd", 4},
                {"stepRate", "1/4"},
                {"automationMode", "latch"},
                {"steps", QJsonArray{QJsonObject{{"on", true}, {"value", -6.0}}, QJsonObject{},
                                     QJsonObject{{"on", true}, {"value", 0.0}}, QJsonObject{}}}}}}});
        const QJsonObject raw{
            {"id", "tl"}, {"name", "AutoTest"}, {"fps", 30}, {"width", 1920}, {"height", 1080}, {"durationMs", 4000},
            {"tempo", QJsonObject{{"bpm", 120}, {"offsetMs", 0},
                                  {"timeSignature", QJsonObject{{"beatsPerBar", 4}, {"beatUnit", 4}}}}},
            {"tracks", QJsonArray{QJsonObject{
                {"id", "m1"}, {"name", "Synth"}, {"type", "midi"}, {"index", 0},
                {"effects", QJsonArray{QJsonObject{{"id", "g1"}, {"type", "gain"}, {"enabled", true},
                                                   {"gainDb", 0.0}}}},
                {"automation", QJsonArray{QJsonObject{
                    {"id", "stored"}, {"enabled", true},
                    {"target", QJsonObject{{"kind", "device"}, {"deviceId", "g1"}, {"param", "gainDb"}}},
                    {"points", QJsonArray{QJsonObject{{"timeMs", 0.0}, {"value", -12.0}}}}}}}}}},
            {"clips", QJsonArray{QJsonObject{
                {"id", "c1"}, {"trackId", "m1"}, {"name", "Pat"}, {"mediaType", "midi"},
                {"startMs", 1000.0}, {"durationMs", 2000.0}, {"inPointMs", 0.0}, {"outPointMs", 2000.0},
                {"pattern", pattern}}}}};
        const auto parsed = nt::parseTimeline(raw);
        QVERIFY2(parsed.timeline.has_value(), qPrintable(parsed.error));

        auto plan = nt::audio::buildMixPlan(requireValue(parsed.timeline));
        nt::audio::prepareMixPlan(plan, 48000.0);

        // Render blocks and verify zero audio-thread allocations.
        QVERIFY(nt::testing::countsAnAllocation());
        std::size_t totalAllocs = 0;
        auto sampleAt = [&](double ms) -> float {
            std::array<float, std::size_t{128} * 2> buf{};
            nt::audio::MixStats stats{};
            nt::testing::allocations = 0;
            nt::testing::countAllocations = true;
            nt::audio::mixBlock(plan, nullptr, 48000.0, ms, 1000.0 / 48000.0, 128, buf.data(), stats);
            nt::testing::countAllocations = false;
            totalAllocs += nt::testing::allocations;
            return buf[std::size_t{64} * 2];
        };

        const float beforeClip = sampleAt(500.0);    // stored -12 dB => 0.5 * 10^(-12/20) ~= 0.1256
        const float firstHalf = sampleAt(1500.0);    // pattern -6 dB => 0.5 * 10^(-6/20)  ~= 0.2506
        const float secondHalf = sampleAt(2500.0);   // pattern  0 dB => 0.5 * 1.0          = 0.5000
        const float afterClip = sampleAt(3500.0);    // stored -12 dB => 0.5 * 10^(-12/20) ~= 0.1256
        QCOMPARE(totalAllocs, std::size_t{0});

        const float wantStored = static_cast<float>(0.5 * std::pow(10.0, -12.0 / 20.0));
        const float wantMinus6 = static_cast<float>(0.5 * std::pow(10.0, -6.0 / 20.0));
        const float wantZero = 0.5f;

        QVERIFY2(std::abs(beforeClip - wantStored) < 0.01f,
                 qPrintable(QStringLiteral("beforeClip=%1 want=%2").arg(beforeClip).arg(wantStored)));
        QVERIFY2(std::abs(firstHalf - wantMinus6) < 0.01f,
                 qPrintable(QStringLiteral("firstHalf=%1 want=%2").arg(firstHalf).arg(wantMinus6)));
        QVERIFY2(std::abs(secondHalf - wantZero) < 0.01f,
                 qPrintable(QStringLiteral("secondHalf=%1 want=%2").arg(secondHalf).arg(wantZero)));
        QVERIFY2(std::abs(afterClip - wantStored) < 0.01f,
                 qPrintable(QStringLiteral("afterClip=%1 want=%2").arg(afterClip).arg(wantStored)));
    }

    void patternAudioStageRendersAllInstrumentTypes() {
        QTemporaryDir tempDir;
        QVERIFY(tempDir.isValid());
        const QString wavPath = tempDir.filePath(QStringLiteral("sampler_zone_c3.wav"));
        constexpr int kRate = 48000;
        std::vector<float> sineStereo(std::size_t{kRate / 2} * 2, 0.0f);
        for (std::size_t f = 0; f < std::size_t{kRate / 2}; ++f) {
            const float v = 0.6f * static_cast<float>(std::sin(2.0 * std::numbers::pi * 261.625565 * static_cast<double>(f) / kRate));
            sineStereo[f * 2] = v;
            sineStereo[f * 2 + 1] = v;
        }
        QVERIFY(nt::audio::vst::writeStereoFloatWav(wavPath, kRate, sineStereo));

        struct Case {
            QString name;
            int pitch;
            QJsonObject instrument;
        };
        const std::vector<Case> cases{
            {QStringLiteral("subtractive"), 60, QJsonObject{{"type", "subtractive"}, {"waveform", "saw"}, {"cutoffHz", 4000}, {"gainDb", -6}}},
            {QStringLiteral("drum"), 36, QJsonObject{{"type", "drum"}, {"kit", "808"}}},
            {QStringLiteral("sampler-oneshot-drum"), 36, QJsonObject{{"type", "sampler"}, {"oneShot", true}, {"kit", "808"}}},
            {QStringLiteral("bass"), 36, QJsonObject{{"type", "bass"}}},
            {QStringLiteral("wavetable"), 60, QJsonObject{{"type", "wavetable"}}},
            {QStringLiteral("sampler-zones"), 60, QJsonObject{
                {"type", "sampler"},
                {"oneShot", false},
                {"zones", QJsonArray{QJsonObject{
                    {"id", "z1"},
                    {"name", "Sine"},
                    {"mediaPath", wavPath},
                    {"rootNote", 60},
                    {"lowNote", 0},
                    {"highNote", 127},
                }}},
            }},
            {QStringLiteral("modal"), 60, QJsonObject{{"type", "modal"}}},
        };

        for (const auto& c : cases) {
            const auto pattern = normalizePattern({
                {"lengthSteps", 4},
                {"stepRate", "1/4"},
                {"rows", QJsonArray{QJsonObject{
                    {"id", "r1"},
                    {"assignment", QJsonObject{{"type", "note"}, {"pitch", c.pitch}}},
                    {"steps", QJsonArray{
                        QJsonObject{{"on", true}, {"velocity", 110}, {"gate", 100}},
                        QJsonObject{},
                        QJsonObject{{"on", true}, {"velocity", 100}, {"gate", 100}},
                        QJsonObject{},
                    }},
                }}},
            });
            const QJsonObject raw{
                {"id", "wire1"},
                {"name", c.name},
                {"fps", 30},
                {"width", 640},
                {"height", 360},
                {"durationMs", 2000},
                {"tempo", QJsonObject{{"bpm", 120}}},
                {"tracks", QJsonArray{QJsonObject{
                    {"id", "t1"},
                    {"name", c.name},
                    {"type", "midi"},
                    {"index", 0},
                    {"instrument", c.instrument},
                }}},
                {"clips", QJsonArray{QJsonObject{
                    {"id", "c1"},
                    {"trackId", "t1"},
                    {"name", "Pat"},
                    {"mediaType", "midi"},
                    {"startMs", 0.0},
                    {"durationMs", 2000.0},
                    {"pattern", pattern},
                }}},
            };
            const auto parsed = nt::parseTimeline(raw);
            QVERIFY2(parsed.timeline.has_value(), qPrintable(c.name + ": " + parsed.error));

            auto plan = nt::audio::buildMixPlan(requireValue(parsed.timeline));
            QCOMPARE(plan.tracks.size(), std::size_t{1});
            int instrumentCount = 0;
            for (const auto& p : plan.tracks[0].processors) {
                if (p && p->id == "instrument") { ++instrumentCount; }
            }
            QVERIFY2(instrumentCount == 1,
                     qPrintable(QStringLiteral("%1: expected 1 instrument processor, got %2").arg(c.name).arg(instrumentCount)));

            nt::audio::prepareMixPlan(plan, static_cast<double>(kRate));
            constexpr int kBlock = 128;
            constexpr int kBlocks = 64;  // ~170 ms at 48 kHz
            std::array<float, std::size_t{kBlock} * 2> buf{};
            nt::audio::MixStats stats{};
            float peak = 0.0f;
            for (int b = 0; b < kBlocks; ++b) {
                buf.fill(0.0f);
                const double ms = static_cast<double>(b * kBlock) * 1000.0 / static_cast<double>(kRate);
                nt::audio::mixBlock(plan, nullptr, static_cast<double>(kRate), ms, 1000.0 / static_cast<double>(kRate),
                                    kBlock, buf.data(), stats);
                for (float s : buf) {
                    QVERIFY2(std::isfinite(s), qPrintable(c.name + ": non-finite sample"));
                    peak = std::max(peak, std::abs(s));
                }
            }
            QVERIFY2(peak > 1e-4f, qPrintable(QStringLiteral("%1: silent output (peak=%2)").arg(c.name).arg(peak)));
        }
    }

    void typedEngineParity() {
        namespace schema = nt::schema;
        auto schedToJson = [](const std::vector<RowScheduleEntry>& sched) {
            QJsonArray out;
            for (const auto& e : sched) {
                out.append(QJsonObject{{"stepIndex", e.stepIndex},
                                       {"startTick", static_cast<double>(e.startTick)},
                                       {"lengthTicks", e.lengthTicks}});
            }
            return out;
        };
        auto spansToJson = [](const PatternStepSpans& s) {
            QJsonObject rowsObj;
            QStringList keys = s.rows.keys();
            keys.sort();
            for (const auto& k : keys) {
                QJsonArray arr;
                for (const auto& sp : s.rows.value(k)) {
                    arr.append(QJsonObject{{"startTick", static_cast<double>(sp.startTick)},
                                           {"endTick", static_cast<double>(sp.endTick)},
                                           {"stepIndex", sp.stepIndex}});
                }
                rowsObj.insert(k, arr);
            }
            return QJsonObject{{"clipLengthTicks", static_cast<double>(s.clipLengthTicks)},
                               {"ticksPerMs", s.ticksPerMs},
                               {"rows", rowsObj}};
        };

        const QString expectedPath =
            QFileInfo(QStringLiteral(NT_PATTERN_ORACLE_FIXTURE)).dir().filePath(QStringLiteral("pattern-expand-typed-expected.json"));
        const bool writeExpected = qEnvironmentVariableIsSet("NT_WRITE_EXPECTED");
        QJsonObject expected;
        if (!writeExpected) {
            QFile in(expectedPath);
            QVERIFY2(in.open(QIODevice::ReadOnly), qPrintable(expectedPath));
            expected = QJsonDocument::fromJson(in.readAll()).object();
            QVERIFY(!expected.isEmpty());
        }

        auto jsonNearlyEqual = [](const auto& self, const QJsonValue& a, const QJsonValue& b) -> bool {
            if (a.type() != b.type()) { return false; }
            if (a.isDouble()) {
                const double x = a.toDouble();
                const double y = b.toDouble();
                return std::abs(x - y) <= 1e-12 * std::max(1.0, std::max(std::abs(x), std::abs(y)));
            }
            if (a.isArray()) {
                const auto aa = a.toArray();
                const auto ba = b.toArray();
                if (aa.size() != ba.size()) { return false; }
                for (qsizetype i = 0; i < aa.size(); ++i) {
                    if (!self(self, aa.at(i), ba.at(i))) { return false; }
                }
                return true;
            }
            if (a.isObject()) {
                const auto ao = a.toObject();
                const auto bo = b.toObject();
                if (ao.size() != bo.size()) { return false; }
                for (auto it = ao.constBegin(); it != ao.constEnd(); ++it) {
                    if (!bo.contains(it.key()) || !self(self, it.value(), bo.value(it.key()))) { return false; }
                }
                return true;
            }
            return a == b;
        };

        QJsonObject recorded;
        auto recordAndCheck = [&](const QString& name, const QJsonValue& typedVal) {
            recorded.insert(name, typedVal);
            if (!writeExpected) {
                QVERIFY2(expected.contains(name), qPrintable(QStringLiteral("Missing expected fixture row %1").arg(name)));
                const QJsonValue want = expected.value(name);
                QVERIFY2(jsonNearlyEqual(jsonNearlyEqual, typedVal, want),
                         qPrintable(QStringLiteral("Fixture mismatch on %1!\nActual:   %2\nExpected: %3")
                                        .arg(name,
                                             QString::fromUtf8(QJsonDocument(QJsonObject{{"v", typedVal}}).toJson(QJsonDocument::Compact)),
                                             QString::fromUtf8(QJsonDocument(QJsonObject{{"v", want}}).toJson(QJsonDocument::Compact)))));
            }
        };

        // 1. All 22 step rates.
        for (const auto rateSv : kStepRates) {
            const QString rate = QString::fromLatin1(rateSv.data(), static_cast<qsizetype>(rateSv.size()));
            const auto patTyped = typed::normalizePattern(schema::StepPattern::fromJson(QJsonObject{
                {"lengthSteps", 4}, {"stepRate", rate}, {"seed", 11},
                {"rows", QJsonArray{QJsonObject{{"id", "r"}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 60}}},
                    {"steps", QJsonArray{QJsonObject{{"on", true}}, QJsonObject{{"on", true}, {"velocity", 80}},
                                         QJsonObject{}, QJsonObject{{"on", true}, {"gate", 50}}}}}}}}));
            ExpandPatternContext ctx;
            ctx.clipLengthTicks = static_cast<double>(stepRateTicks(rateSv).value_or(240) * 4);
            recordAndCheck(QStringLiteral("rate_%1").arg(rate), resultToJson(expandPattern(patTyped, ctx)));
        }

        // Helper for expandPattern cases.
        auto checkExpand = [&](const QString& name, const QJsonObject& rawPat, const QJsonObject& ctxJson,
                               bool alreadyNormalized = false) {
            const auto typedPat = alreadyNormalized ? schema::StepPattern::fromJson(rawPat)
                                                    : typed::normalizePattern(schema::StepPattern::fromJson(rawPat));
            schema::List<schema::TimelineChord> ch;
            std::optional<schema::MidiInstrument> inst;
            QJsonObject rawInst;
            recordAndCheck(name, resultToJson(expandPattern(typedPat, ctxFromJson(ctxJson, ch, inst, rawInst))));
        };

        // 2. Swing (1/16 and 1/8).
        checkExpand("swing_1_16", QJsonObject{{"lengthSteps", 8}, {"swing", 60}, {"swingDivision", "1/16"},
            {"rows", QJsonArray{QJsonObject{{"id", "s"}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 42}}},
                {"steps", QJsonArray{QJsonObject{{"on", true}}, QJsonObject{{"on", true}}, QJsonObject{{"on", true}},
                                     QJsonObject{{"on", true}}, QJsonObject{{"on", true}}, QJsonObject{{"on", true}},
                                     QJsonObject{{"on", true}}, QJsonObject{{"on", true}}}}}}}},
            QJsonObject{{"clipLengthTicks", 1920.0}});
        checkExpand("swing_1_8", QJsonObject{{"lengthSteps", 4}, {"stepRate", "1/8"}, {"swing", 50}, {"swingDivision", "1/8"},
            {"rows", QJsonArray{QJsonObject{{"id", "s"}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 36}}},
                {"steps", QJsonArray{QJsonObject{{"on", true}}, QJsonObject{{"on", true}}, QJsonObject{{"on", true}},
                                     QJsonObject{{"on", true}}}}}}}},
            QJsonObject{{"clipLengthTicks", 1920.0}});

        // 3. Ties (multi-step chain, legato, chance on tie, repeat on tie).
        checkExpand("ties_and_legato", QJsonObject{{"lengthSteps", 8}, {"legato", true}, {"seed", 7},
            {"rows", QJsonArray{QJsonObject{{"id", "t"}, {"assignment", QJsonObject{{"type", "melodic"}, {"pitch", 60}}},
                {"steps", QJsonArray{
                    QJsonObject{{"on", true}, {"velocity", 110}},
                    QJsonObject{{"tie", true}},
                    QJsonObject{{"tie", true}, {"gate", 75}},
                    QJsonObject{},
                    QJsonObject{{"on", true}, {"repeat", 3}, {"velocityRamp", -30}, {"velocityCurve", 25}, {"distribution", 40}},
                    QJsonObject{{"tie", true}, {"chance", 50}},
                    QJsonObject{{"tie", true}, {"condition", QJsonObject{{"type", "first"}}}},
                    QJsonObject{}}}}}}},
            QJsonObject{{"clipLengthTicks", 3840.0}});

        // 4. Loops, phase, rowCycles, playback modes (backward, pingPong, pendulum, shuffle, random, wander).
        for (const QString& pb : {"forward", "backward", "pingPong", "pendulum", "shuffle", "random", "wander"}) {
            checkExpand(QStringLiteral("playback_%1").arg(pb),
                QJsonObject{{"lengthSteps", 6}, {"playback", pb}, {"seed", 99},
                    {"rows", QJsonArray{QJsonObject{{"id", "r1"}, {"loopStart", 1}, {"loopEnd", 5},
                        {"assignment", QJsonObject{{"type", "note"}, {"pitch", 64}}},
                        {"steps", QJsonArray{
                            QJsonObject{{"on", true}},
                            QJsonObject{{"on", true}, {"offset", -25}},
                            QJsonObject{{"skip", true}},
                            QJsonObject{{"on", true}, {"stepRate", "1/8"}, {"offset", 20}},
                            QJsonObject{{"on", true}, {"condition", QJsonObject{{"type", "last"}}}},
                            QJsonObject{{"on", true}}}}}}}},
                QJsonObject{{"clipLengthTicks", 3840.0}, {"loopLengthTicks", 1200.0}, {"patternPhaseTicks", 240.0},
                            {"rowCycles", QJsonObject{{"r1", QJsonObject{{"cycleOffset", 2}, {"wanderPos", 1}}}}}});
        }

        // 5. Mono, probability, conditions (first, last, recurrence, always), mute/solo.
        checkExpand("mono_prob_conditions_solo",
            QJsonObject{{"lengthSteps", 4}, {"mono", true}, {"seed", 123},
                {"rows", QJsonArray{
                    QJsonObject{{"id", "a"}, {"solo", true}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 60}}},
                        {"steps", QJsonArray{
                            QJsonObject{{"on", true}, {"chance", 0}},
                            QJsonObject{{"on", true}, {"chance", 50}, {"condition", QJsonObject{{"type", "recurrence"}, {"cycles", 3}, {"iteration", 2}}}},
                            QJsonObject{{"on", true}, {"condition", QJsonObject{{"type", "first"}}}, {"midiChannel", 3}},
                            QJsonObject{{"on", true}, {"condition", QJsonObject{{"type", "last"}}}}}}},
                    QJsonObject{{"id", "b"}, {"mute", false}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 67}}},
                        {"steps", QJsonArray{QJsonObject{{"on", true}}, QJsonObject{}, QJsonObject{}, QJsonObject{}}}}}}},
            QJsonObject{{"clipLengthTicks", 3840.0}});

        // 6. Velocity, transpose, key/scaleQuantize, chords/degree, kit drum + sampler + kitBend.
        checkExpand("transpose_key_scale",
            QJsonObject{{"lengthSteps", 4}, {"pitchSource", "key"}, {"scaleQuantize", true}, {"scale", "minor"},
                {"key", QJsonObject{{"tonic", 0}, {"mode", "major"}}},
                {"rows", QJsonArray{QJsonObject{{"id", "m"}, {"assignment", QJsonObject{{"type", "melodic"}, {"pitch", 61}}},
                    {"steps", QJsonArray{
                        QJsonObject{{"on", true}, {"note", 0}, {"velocity", 40}},
                        QJsonObject{{"on", true}, {"note", 3}, {"octave", 4}, {"velocity", 127}},
                        QJsonObject{{"on", true}, {"note", -2}, {"velocity", 1}},
                        QJsonObject{{"on", true}, {"note", 7}}}}}}}},
            QJsonObject{{"clipLengthTicks", 960.0}, {"key", QJsonObject{{"tonic", "D"}, {"mode", "minor"}}}});

        checkExpand("chords_degree",
            QJsonObject{{"lengthSteps", 4}, {"pitchSource", "chords"},
                {"rows", QJsonArray{
                    QJsonObject{{"id", "d1"}, {"assignment", QJsonObject{{"type", "degree"}, {"degree", "root"}, {"octave", 3}}},
                        {"steps", QJsonArray{QJsonObject{{"on", true}}, QJsonObject{}, QJsonObject{{"on", true}}, QJsonObject{}}}},
                    QJsonObject{{"id", "d2"}, {"assignment", QJsonObject{{"type", "degree"}, {"degree", "7th"}, {"octave", 4}}},
                        {"steps", QJsonArray{QJsonObject{{"on", true}}, QJsonObject{{"on", true}, {"octave", 5}}, QJsonObject{{"on", true}}, QJsonObject{}}}}}}},
            QJsonObject{{"clipLengthTicks", 960.0}, {"clipStartDocTick", 0.0},
                        {"chords", QJsonArray{
                            QJsonObject{{"id", "c1"}, {"startTick", 0}, {"durationTick", 480}, {"root", 0}, {"quality", "maj7"}, {"inversion", 0}},
                            QJsonObject{{"id", "c2"}, {"startTick", 480}, {"durationTick", 480}, {"root", 9}, {"quality", "dim7"}, {"inversion", 0}}}}});

        checkExpand("kit_drum_and_bend",
            QJsonObject{{"lengthSteps", 4},
                {"rows", QJsonArray{QJsonObject{{"id", "k"}, {"assignment", QJsonObject{{"type", "kit"}, {"pad", 2}}},
                    {"steps", QJsonArray{
                        QJsonObject{{"on", true}},
                        QJsonObject{{"on", true}, {"note", 5}, {"octave", 2}},
                        QJsonObject{{"on", true}, {"note", -12}, {"repeat", 2}},
                        QJsonObject{}}}}}}},
            QJsonObject{{"clipLengthTicks", 960.0},
                        {"instrument", QJsonObject{{"type", "drum"}, {"baseNote", 36},
                            {"pads", QJsonArray{QJsonObject{{"name", "K"}}, QJsonObject{{"name", "S"}}, QJsonObject{{"name", "H"}}}}}}});

        checkExpand("kit_sampler",
            QJsonObject{{"lengthSteps", 2},
                {"rows", QJsonArray{QJsonObject{{"id", "s"}, {"assignment", QJsonObject{{"type", "kit"}, {"pad", 1}}},
                    {"steps", QJsonArray{QJsonObject{{"on", true}}, QJsonObject{{"on", true}, {"note", 3}}}}}}}},
            QJsonObject{{"clipLengthTicks", 480.0},
                        {"instrument", QJsonObject{{"type", "sampler"},
                            {"zones", QJsonArray{QJsonObject{{"name", "Z0"}, {"rootNote", 48}}, QJsonObject{{"name", "Z1"}, {"rootNote", 64}}}}}}});

        // 7. Row sort normalization & sorting.
        for (const QString& rs : {"none", "typeAsc", "typeDesc", "typeAndNoteAsc", "typeAndNoteDesc",
                                  "typeAndNameAsc", "typeAndNameDesc", "typeAndKitPadAsc", "typeAndKitPadDesc", "bogus"}) {
            const QJsonObject rawPat{{"lengthSteps", 4}, {"rowSort", rs},
                {"rows", QJsonArray{
                    QJsonObject{{"id", "r1"}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 67}}}},
                    QJsonObject{{"id", "r2"}, {"assignment", QJsonObject{{"type", "automation"}, {"target", QJsonObject{{"kind", "cc"}, {"cc", 74}}}}}},
                    QJsonObject{{"id", "r3"}, {"assignment", QJsonObject{{"type", "kit"}, {"pad", 0}}}}}}};
            const auto normTyped = typed::normalizePattern(schema::StepPattern::fromJson(rawPat));
            recordAndCheck(QStringLiteral("rowsort_norm_%1").arg(rs), normTyped.toJson());
        }

        // 8. Region bake (expandPatternClipForPlayback: quantize, overlap trim, expression fit, transpose, velocityOffset).
        {
            const QJsonObject pat = normalizePattern(QJsonObject{{"lengthSteps", 4}, {"stepRate", "1/16"},
                {"rows", QJsonArray{
                    QJsonObject{{"id", "k"}, {"assignment", QJsonObject{{"type", "kit"}, {"pad", 0}}},
                        {"steps", QJsonArray{
                            QJsonObject{{"on", true}, {"offset", 45}, {"note", 4}},
                            QJsonObject{{"on", true}, {"offset", -45}, {"note", 4}},
                            QJsonObject{{"on", true}, {"velocity", 120}},
                            QJsonObject{}}}},
                    QJsonObject{{"id", "cc"}, {"assignment", QJsonObject{{"type", "automation"}, {"target", QJsonObject{{"kind", "cc"}, {"cc", 10}}}}},
                        {"steps", QJsonArray{QJsonObject{{"on", true}}, QJsonObject{{"on", true}, {"value", 100}}, QJsonObject{}, QJsonObject{}}}},
                    QJsonObject{{"id", "pb"}, {"assignment", QJsonObject{{"type", "automation"}, {"target", QJsonObject{{"kind", "pitchBend"}}}}},
                        {"steps", QJsonArray{QJsonObject{{"on", true}, {"value", 4096}}, QJsonObject{}, QJsonObject{}, QJsonObject{}}}},
                    QJsonObject{{"id", "cp"}, {"assignment", QJsonObject{{"type", "automation"}, {"target", QJsonObject{{"kind", "channelPressure"}}}}},
                        {"steps", QJsonArray{QJsonObject{{"on", true}, {"value", 80}}, QJsonObject{}, QJsonObject{}, QJsonObject{}}}}}}});
            const QJsonObject clipJson{{"id", "c1"}, {"trackId", "t1"}, {"mediaType", "midi"},
                {"startMs", 250.0}, {"durationMs", 1000.0}, {"inPointMs", 0.0},
                {"transpose", 5}, {"velocityOffset", -15},
                {"quantize", QJsonObject{{"grid", "1/8"}, {"strength", 100}}},
                {"pattern", pat}};
            const QJsonObject docJson{{"id", "d"}, {"name", "D"},
                {"tempo", QJsonObject{{"bpm", 120.0}, {"offsetMs", 0.0}}},
                {"tracks", QJsonArray{QJsonObject{{"id", "t1"}, {"type", "midi"},
                    {"instrument", QJsonObject{{"type", "drum"}, {"baseNote", 36}, {"pads", QJsonArray{QJsonObject{{"name", "K"}}}}}}}}},
                {"clips", QJsonArray{clipJson}}};
            const auto docTyped = schema::Document::fromJson(docJson);
            const auto clipTyped = schema::TimelineClip::fromJson(clipJson);
            const auto typedPb = expandPatternClipForPlayback(clipTyped, &docTyped);
            QVERIFY(typedPb.has_value());
            recordAndCheck("region_bake_playback", resultToJson(*typedPb));
            recordAndCheck("pattern_step_spans", spansToJson(patternStepSpans(clipTyped, &docTyped)));
        }

        // 9. Automation derivation (stored + latch + slide + multiple clips + empty).
        {
            const QJsonObject devTarget{{"kind", "device"}, {"deviceId", "fx1"}, {"param", "cutoff"}};
            const QJsonObject patLatch = normalizePattern(QJsonObject{{"lengthSteps", 2}, {"stepRate", "1/4"}, {"automationMode", "latch"},
                {"rows", QJsonArray{QJsonObject{{"id", "a1"}, {"assignment", QJsonObject{{"type", "automation"}, {"target", devTarget}}},
                    {"steps", QJsonArray{QJsonObject{{"on", true}, {"value", 500}}, QJsonObject{{"on", true}, {"value", 2000}}}}}}}});
            const QJsonObject patSlide = normalizePattern(QJsonObject{{"lengthSteps", 2}, {"stepRate", "1/4"}, {"automationMode", "slide"},
                {"rows", QJsonArray{QJsonObject{{"id", "a2"}, {"assignment", QJsonObject{{"type", "automation"}, {"target", devTarget}}},
                    {"steps", QJsonArray{QJsonObject{{"on", true}, {"value", 1000}}, QJsonObject{{"on", true}, {"value", 4000}}}}}}}});
            const QJsonObject trackJson{{"id", "t1"}, {"type", "midi"},
                {"automation", QJsonArray{QJsonObject{{"id", "stored1"}, {"target", devTarget}, {"enabled", true},
                    {"points", QJsonArray{QJsonObject{{"timeMs", 0.0}, {"value", 200.0}},
                                          QJsonObject{{"timeMs", 4000.0}, {"value", 800.0}}}}}}}};
            const QJsonArray clipsJson{
                QJsonObject{{"id", "c1"}, {"trackId", "t1"}, {"mediaType", "midi"}, {"startMs", 500.0}, {"durationMs", 1000.0}, {"pattern", patLatch}},
                QJsonObject{{"id", "c2"}, {"trackId", "t1"}, {"mediaType", "midi"}, {"startMs", 2000.0}, {"durationMs", 1000.0}, {"pattern", patSlide}},
                QJsonObject{{"id", "c3"}, {"trackId", "t1"}, {"mediaType", "midi"}, {"startMs", 3000.0}, {"durationMs", 500.0}, {"muted", true}, {"pattern", patLatch}}};
            const QJsonObject docJson{{"tempo", QJsonObject{{"bpm", 120.0}}}, {"tracks", QJsonArray{trackJson}}, {"clips", clipsJson}};
            const auto trackTyped = schema::TimelineTrack::fromJson(trackJson);
            const auto docTyped = schema::Document::fromJson(docJson);
            const auto typedLanes = deriveTrackAutomationFromPatterns(trackTyped, docTyped.clips, &docTyped);
            recordAndCheck("derive_automation_overlay", lanesToJson(typedLanes));
        }

        // 10. Empty and malformed patterns (huge seed, huge tonic, fractional numbers, unknown enums, budget errors).
        checkExpand("empty_pattern", QJsonObject{}, QJsonObject{{"clipLengthTicks", 960.0}});
        checkExpand("zero_length", QJsonObject{{"rows", QJsonArray{QJsonObject{{"id", "r"}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 60}}},
            {"steps", QJsonArray{QJsonObject{{"on", true}}}}}}}}, QJsonObject{{"clipLengthTicks", 0.0}});
        checkExpand("malformed_unnormalized",
            QJsonObject{{"seed", 1e20}, {"swing", 33.7}, {"swingDivision", "bogus"}, {"midiChannel", 2.5},
                {"key", QJsonObject{{"tonic", 1e20}, {"mode", "minor"}}}, {"pitchSource", "key"},
                {"rows", QJsonArray{QJsonObject{{"id", "m"}, {"loopStart", 0}, {"loopEnd", 2}, {"stepRate", "bogus"},
                    {"playback", "unknown"}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 60.4}}},
                    {"steps", QJsonArray{
                        QJsonObject{{"on", true}, {"velocity", 99.6}, {"gate", 50.4}, {"chance", 100.0}, {"offset", -10.5}},
                        QJsonObject{{"on", true}, {"stepRate", "1/12"}}}}}}}},
            QJsonObject{{"clipLengthTicks", 960.0}}, /*alreadyNormalized=*/true);
        checkExpand("budget_segments_error", QJsonObject{}, QJsonObject{{"clipLengthTicks", 6912000.0}, {"loopLengthTicks", 1.0}});
        checkExpand("budget_wander_error",
            QJsonObject{{"lengthSteps", 2}, {"playback", "wander"},
                {"rows", QJsonArray{QJsonObject{{"id", "w"}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 60}}},
                    {"steps", QJsonArray{QJsonObject{{"on", true}}, QJsonObject{{"on", true}}}}}}}},
            QJsonObject{{"clipLengthTicks", 480.0}, {"rowCycles", QJsonObject{{"w", QJsonObject{{"cycleOffset", 20000.0}}}}}});

        // 11. rowSchedule + patternMusicalLengthTicks.
        {
            const QJsonObject patJson = normalizePattern(QJsonObject{{"lengthSteps", 6}, {"seed", 5},
                {"rows", QJsonArray{
                    QJsonObject{{"id", "a"}, {"lengthSteps", 4}, {"loopEnd", 4}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 60}}},
                        {"steps", QJsonArray{QJsonObject{}, QJsonObject{{"skip", true}}, QJsonObject{{"stepRate", "1/8"}}, QJsonObject{}}}},
                    QJsonObject{{"id", "b"}, {"lengthSteps", 6}, {"loopEnd", 6}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 64}}}}}}});
            const auto patTyped = schema::StepPattern::fromJson(patJson);
            recordAndCheck("row_schedule", schedToJson(rowSchedule(patTyped.rows[0], 5, 0)));
            recordAndCheck("musical_length", static_cast<double>(patternMusicalLengthTicks(patTyped)));
        }

        // 12. midiToPattern (collisions, dropped notes, ties, controllers, drum kit, sampler, invalid rate).
        {
            const QJsonArray notesJson{
                QJsonObject{{"id", "n1"}, {"pitch", 36}, {"velocity", 90}, {"startTick", 0}, {"durationTick", 600}, {"channel", 0}},
                QJsonObject{{"id", "n2"}, {"pitch", 36}, {"velocity", 120}, {"startTick", 10}, {"durationTick", 200}, {"channel", 1}},
                QJsonObject{{"id", "n3"}, {"pitch", 38}, {"velocity", 80}, {"startTick", 480}, {"durationTick", 120}},
                QJsonObject{{"id", "n4"}, {"pitch", 60}, {"velocity", 100}, {"startTick", 9999}, {"durationTick", 240}},
                QJsonObject{{"id", "n5"}, {"pitch", 42}, {"velocity", 70}, {"startTick", 240}, {"durationTick", 240}, {"muted", true}}};
            const QJsonArray ctrlsJson{
                QJsonObject{{"id", "cc1"}, {"kind", "cc"}, {"cc", 74}, {"channel", 2}, {"interpolation", "linear"},
                    {"points", QJsonArray{QJsonObject{{"id", "p1"}, {"tick", 0}, {"value", 20}},
                                          QJsonObject{{"id", "p2"}, {"tick", 480}, {"value", 100}}}}},
                QJsonObject{{"id", "pb1"}, {"kind", "pitchBend"}, {"channel", 0}, {"interpolation", "step"},
                    {"points", QJsonArray{QJsonObject{{"id", "p3"}, {"tick", 240}, {"value", 2048}}}}}};
            std::vector<schema::MidiNote> nv;
            for (const auto& v : notesJson) nv.push_back(schema::MidiNote::fromJson(v.toObject()));
            std::vector<schema::MidiControllerLane> cv;
            for (const auto& v : ctrlsJson) cv.push_back(schema::MidiControllerLane::fromJson(v.toObject()));
            const schema::List<schema::MidiNote> notesTyped(nv.begin(), nv.end());
            const schema::List<schema::MidiControllerLane> ctrlsTyped(cv.begin(), cv.end());

            const QJsonObject drumJson{{"type", "drum"}, {"baseNote", 36},
                {"pads", QJsonArray{QJsonObject{{"name", "Kick"}}, QJsonObject{{"name", "Rim"}}, QJsonObject{{"name", "Snare"}}}}};
            const auto drumTyped = schema::fromJson_MidiInstrument(drumJson);
            MidiToPatternOptions opts;
            opts.clipLengthTicks = 960.0;
            opts.stepRate = QStringLiteral("1/16");
            opts.seed = 42.0;
            opts.name = QStringLiteral("DrumBeat");
            opts.instrument = &drumTyped;
            recordAndCheck("midi_to_pattern_drum", m2pToJson(midiToPattern(notesTyped, ctrlsTyped, opts)));

            MidiToPatternOptions badOpts;
            badOpts.stepRate = QStringLiteral("1/12");
            recordAndCheck("midi_to_pattern_bad_rate", m2pToJson(midiToPattern(notesTyped, ctrlsTyped, badOpts)));
        }

        if (writeExpected) {
            QFile out(expectedPath);
            QVERIFY2(out.open(QIODevice::WriteOnly | QIODevice::Truncate), qPrintable(expectedPath));
            out.write(QJsonDocument(recorded).toJson(QJsonDocument::Indented));
        } else {
            QCOMPARE(recorded.size(), expected.size());
        }
        qInfo("Typed engine verified against fixed expected values on %lld rows.",
              static_cast<long long>(recorded.size()));
    }

    void benchmarkEngine() {
        namespace schema = nt::schema;
        QJsonArray rows;
        for (int r = 0; r < 128; ++r) {
            QJsonArray steps;
            for (int s = 0; s < 64; ++s) {
                if (r < 120) {
                    if (s % 4 == 0) {
                        steps.append(QJsonObject{{"on", true}, {"velocity", 80 + ((r + s) % 40)}, {"gate", 85},
                                                 {"chance", (s % 16 == 0) ? 90 : 100}});
                    } else if (s % 4 == 1 && (r % 3 == 0)) {
                        steps.append(QJsonObject{{"tie", true}, {"gate", 75}});
                    } else if (s % 4 == 2 && (r % 5 == 0)) {
                        steps.append(QJsonObject{{"on", true}, {"velocity", 95}, {"repeat", 2}});
                    } else {
                        steps.append(QJsonObject{});
                    }
                } else {
                    if (s % 2 == 0) {
                        steps.append(QJsonObject{{"on", true}, {"value", static_cast<double>((s * 2 + r) % 128)}});
                    } else {
                        steps.append(QJsonObject{});
                    }
                }
            }
            QJsonObject assign;
            if (r < 120) {
                assign = QJsonObject{{"type", "note"}, {"pitch", r}};
            } else if (r < 124) {
                assign = QJsonObject{{"type", "automation"},
                                     {"target", QJsonObject{{"kind", "cc"}, {"cc", 70 + (r - 120)}}}};
            } else {
                assign = QJsonObject{{"type", "automation"},
                                     {"target", QJsonObject{{"kind", "device"}, {"deviceId", "fx1"},
                                                            {"param", QStringLiteral("p%1").arg(r - 124)}}}};
            }
            rows.append(QJsonObject{{"id", QStringLiteral("r%1").arg(r)}, {"assignment", assign},
                                    {"lengthSteps", 64}, {"loopStart", 0}, {"loopEnd", 64},
                                    {"stepRate", "1/16"}, {"playback", "forward"}, {"steps", steps}});
        }
        const auto pattern = typed::normalizePattern(schema::StepPattern::fromJson(QJsonObject{
            {"lengthSteps", 64}, {"stepRate", "1/16"}, {"swing", 25}, {"seed", 42}, {"rows", rows}}));
        ExpandPatternContext ctx;
        ctx.clipLengthTicks = 15360.0;

        ExpandPatternResult expanded;
        for (int w = 0; w < 2; ++w) expanded = expandPattern(pattern, ctx);
        const auto& notes = expanded.notes;
        const auto& ctrls = expanded.controllers;
        MidiToPatternOptions m2pOpts;
        m2pOpts.clipLengthTicks = 15360.0;
        m2pOpts.stepRate = QStringLiteral("1/16");
        m2pOpts.seed = 42.0;

        constexpr int kRuns = 10;
        std::vector<double> expandMs;
        expandMs.reserve(kRuns);
        for (int i = 0; i < kRuns; ++i) {
            QElapsedTimer t;
            t.start();
            auto res = expandPattern(pattern, ctx);
            expandMs.push_back(static_cast<double>(t.nsecsElapsed()) / 1e6);
            QVERIFY(!res.notes.empty());
        }
        MidiToPatternResult m2pRes;
        for (int w = 0; w < 2; ++w) m2pRes = midiToPattern(notes, ctrls, m2pOpts);
        std::vector<double> m2pMs;
        m2pMs.reserve(kRuns);
        for (int i = 0; i < kRuns; ++i) {
            QElapsedTimer t;
            t.start();
            auto res = midiToPattern(notes, ctrls, m2pOpts);
            m2pMs.push_back(static_cast<double>(t.nsecsElapsed()) / 1e6);
            QVERIFY(res.pattern && !res.pattern->rows.empty());
        }
        std::sort(expandMs.begin(), expandMs.end());
        std::sort(m2pMs.begin(), m2pMs.end());
        qInfo("BENCH TYPED expand 128x64 (%zu notes, %zu ctrls): median=%.3f ms min=%.3f ms",
              notes.size(), ctrls.size(), expandMs[kRuns / 2], expandMs.front());
        qInfo("BENCH TYPED midiToPattern (%zu notes, %zu ctrls): median=%.3f ms min=%.3f ms",
              notes.size(), ctrls.size(), m2pMs[kRuns / 2], m2pMs.front());
    }
};

QTEST_GUILESS_MAIN(TestPatternExpand)
#include "tst_patternexpand.moc"
