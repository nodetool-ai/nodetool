// UI tests for live cable signal visualization & value pills (WirePainter,
// WorkflowGraphModel, EditorCanvasScene, LiveSessionController).
// Verifies:
// - Compact value formatting (Hz/kHz, dB/-inf dB, ON/OFF, #step, note, float)
// - Wire live value update/pause/close lifecycle with zero node layout rebuilds
// - Zoom LOD hiding pills below 0.55 while preserving cable signal glow
// - Hidden-panel polling suspension (PERFORMANCE.md rule 43)
// - Optional offscreen synth canvas screenshot via NODETOOL_LIVE_CABLES_SCREENSHOT
#include "canvas/EditorCanvasScene.h"
#include "canvas/GraphCanvas.h"
#include "canvas/WirePainter.h"
#include "document/WorkflowDocument.h"
#include "graph/LiveMusicWidgets.h"
#include "graph/WorkflowGraphModel.h"
#include "interfaces/LiveSessionState.h"
#include "run/LiveSessionBackend.h"
#include "run/LiveSessionController.h"
#include "ui/CanvasCapture.h"
#include "ui/CanvasSurface.h"
#include "ui/EditorWindow.h"

#include <QApplication>
#include <QDir>
#include <QFileInfo>
#include <QImage>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QtTest>
#include <atomic>
#include <cmath>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

using namespace nodetool;
using namespace nodetool::canvas;
using namespace nodetool::node_editor;

namespace {

struct FakeWireTracker {
    std::atomic<bool> playing{true};
    std::atomic<std::uint64_t> streamFrame{44100};
    std::mutex mutex;
    std::vector<LiveWireValueSnapshot> values;

    void setValues(std::vector<LiveWireValueSnapshot> next) {
        std::lock_guard lock(mutex);
        values = std::move(next);
    }

    std::vector<LiveWireValueSnapshot> snapshot() {
        std::lock_guard lock(mutex);
        return values;
    }
};

class FakeWireLiveSession final : public LiveSessionHandle {
public:
    explicit FakeWireLiveSession(std::shared_ptr<FakeWireTracker> tracker) : tracker_(std::move(tracker)) {}

    void update(std::string graphJson) override {
        ++revision_;
        const auto doc = QJsonDocument::fromJson(QByteArray::fromStdString(graphJson));
        const auto nodes = doc.object().value(QStringLiteral("nodes")).toArray();
        LiveCompileReportSnapshot report;
        report.revision = revision_;
        report.ok = true;
        for (const auto &v : nodes) {
            report.liveNodeIds.push_back(v.toObject().value(QStringLiteral("id")).toString().toStdString());
        }
        lastReport_ = std::move(report);
    }
    void setParam(std::string, std::string, std::string) override {}
    void play() override { tracker_->playing.store(true); }
    void pause() override { tracker_->playing.store(false); }
    void reset() override { tracker_->streamFrame.store(0); }
    bool attachSurface(const LiveSurfaceTarget &, std::string *) override { return true; }
    void resizeSurface(int, int) override {}
    void detachSurface() override {}

    LiveSessionStatsSnapshot stats() const override {
        LiveSessionStatsSnapshot s;
        s.planRevision = revision_;
        s.planSwaps = revision_;
        s.publishedPlans = revision_;
        s.playing = tracker_->playing.load();
        s.quanta = 32;
        s.streamFrame = tracker_->streamFrame.load();
        s.lastAudioPeak = 0.72;
        s.lastAudioRms = 0.34;
        return s;
    }

    std::vector<LiveWireValueSnapshot> wireValues() const override { return tracker_->snapshot(); }

    LiveCompileReportSnapshot lastCompileReport() const override { return lastReport_; }
    bool waitForRevision(std::uint64_t r, int) const override { return revision_ >= r; }
    bool waitForSlotVersion(const std::string &, std::uint64_t, int) const override { return true; }
    bool readLastFrameRgba(std::vector<std::uint8_t> &, std::uint32_t &, std::uint32_t &, int) const override {
        return false;
    }

private:
    std::shared_ptr<FakeWireTracker> tracker_;
    std::uint64_t revision_ = 0;
    LiveCompileReportSnapshot lastReport_;
};

QJsonObject makeProp(const QString &name, const QString &type, const QJsonValue &def = QJsonValue(QJsonObject{})) {
    return QJsonObject{
        {QStringLiteral("name"), name},
        {QStringLiteral("title"), name},
        {QStringLiteral("type"), QJsonObject{{QStringLiteral("type"), type}}},
        {QStringLiteral("default"), def},
    };
}

QJsonObject makeOut(const QString &name, const QString &type) {
    return QJsonObject{
        {QStringLiteral("name"), name},
        {QStringLiteral("type"), QJsonObject{{QStringLiteral("type"), type}}},
    };
}

QJsonArray buildLiveCableCatalog() {
    auto makeNode = [](const QString &type, const QString &title, const QJsonArray &props, const QJsonArray &outputs) {
        return QJsonObject{
            {QStringLiteral("node_type"), type},
            {QStringLiteral("title"), title},
            {QStringLiteral("namespace"), QStringLiteral("audio.live")},
            {QStringLiteral("properties"), props},
            {QStringLiteral("outputs"), outputs},
        };
    };

    QJsonArray seqProps{
        makeProp(QStringLiteral("bpm"), QStringLiteral("float"), 120.0),
        makeProp(QStringLiteral("steps"), QStringLiteral("int"), 8),
        makeProp(QStringLiteral("subdivision"), QStringLiteral("float"), 4.0),
        makeProp(QStringLiteral("gate_length"), QStringLiteral("float"), 0.65),
        makeProp(QStringLiteral("root_note"), QStringLiteral("int"), 48),
    };
    for (int i = 0; i < 8; ++i) {
        seqProps.append(makeProp(QStringLiteral("step_%1_gate").arg(i), QStringLiteral("float"), 1.0));
        seqProps.append(makeProp(QStringLiteral("step_%1_offset").arg(i), QStringLiteral("float"), i % 4 == 0 ? 0.0 : 7.0));
        seqProps.append(makeProp(QStringLiteral("step_%1_velocity").arg(i), QStringLiteral("float"), 0.85));
    }

    return QJsonArray{
        makeNode(QString::fromLatin1(stepSequencerType), QStringLiteral("Step Sequencer"), seqProps,
                 QJsonArray{
                     makeOut(QStringLiteral("frequency"), QStringLiteral("float")),
                     makeOut(QStringLiteral("gate"), QStringLiteral("float")),
                     makeOut(QStringLiteral("velocity"), QStringLiteral("float")),
                     makeOut(QStringLiteral("step"), QStringLiteral("float")),
                 }),
        makeNode(QString::fromLatin1(miniKeyboardType), QStringLiteral("Mini Keyboard"),
                 QJsonArray{
                     makeProp(QStringLiteral("frequency"), QStringLiteral("float"), 261.63),
                     makeProp(QStringLiteral("gate"), QStringLiteral("float"), 0.0),
                     makeProp(QStringLiteral("velocity"), QStringLiteral("float"), 0.85),
                     makeProp(QStringLiteral("note"), QStringLiteral("int"), 60),
                     makeProp(QStringLiteral("octave"), QStringLiteral("int"), 4),
                     makeProp(QStringLiteral("latch"), QStringLiteral("bool"), false),
                 },
                 QJsonArray{
                     makeOut(QStringLiteral("frequency"), QStringLiteral("float")),
                     makeOut(QStringLiteral("gate"), QStringLiteral("float")),
                     makeOut(QStringLiteral("velocity"), QStringLiteral("float")),
                     makeOut(QStringLiteral("note"), QStringLiteral("int")),
                 }),
        makeNode(QStringLiteral("nodetool.audio.synth.Oscillator"), QStringLiteral("Oscillator"),
                 QJsonArray{
                     makeProp(QStringLiteral("pitch_cv"), QStringLiteral("float"), 220.0),
                     makeProp(QStringLiteral("frequency"), QStringLiteral("float"), 220.0),
                     makeProp(QStringLiteral("amplitude"), QStringLiteral("float"), 0.7),
                 },
                 QJsonArray{makeOut(QStringLiteral("chunk"), QStringLiteral("chunk"))}),
        makeNode(QStringLiteral("nodetool.live.control.Envelope"), QStringLiteral("Envelope"),
                 QJsonArray{
                     makeProp(QStringLiteral("gate"), QStringLiteral("float"), 0.0),
                     makeProp(QStringLiteral("attack"), QStringLiteral("float"), 0.01),
                     makeProp(QStringLiteral("release"), QStringLiteral("float"), 0.15),
                 },
                 QJsonArray{makeOut(QStringLiteral("output"), QStringLiteral("float"))}),
        makeNode(QStringLiteral("nodetool.audio.synth.VCA"), QStringLiteral("VCA"),
                 QJsonArray{
                     makeProp(QStringLiteral("audio"), QStringLiteral("chunk")),
                     makeProp(QStringLiteral("cv"), QStringLiteral("float"), 0.7),
                     makeProp(QStringLiteral("gain"), QStringLiteral("float"), 0.7),
                 },
                 QJsonArray{makeOut(QStringLiteral("chunk"), QStringLiteral("chunk"))}),
        makeNode(QStringLiteral("nodetool.audio.realtime.StreamingLowPass"), QStringLiteral("Low-Pass Filter"),
                 QJsonArray{
                     makeProp(QStringLiteral("chunk"), QStringLiteral("chunk")),
                     makeProp(QStringLiteral("cutoff_frequency_hz"), QStringLiteral("float"), 1800.0),
                     makeProp(QStringLiteral("q"), QStringLiteral("float"), 1.6),
                 },
                 QJsonArray{makeOut(QStringLiteral("chunk"), QStringLiteral("chunk"))}),
        makeNode(QStringLiteral("nodetool.live.control.Damp"), QStringLiteral("Cutoff Damp"),
                 QJsonArray{
                     makeProp(QStringLiteral("target"), QStringLiteral("float"), 1800.0),
                     makeProp(QStringLiteral("time_constant"), QStringLiteral("float"), 0.06),
                 },
                 QJsonArray{makeOut(QStringLiteral("output"), QStringLiteral("float"))}),
        makeNode(QStringLiteral("nodetool.live.control.Multiply"), QStringLiteral("Cutoff Mod"),
                 QJsonArray{
                     makeProp(QStringLiteral("cutoff_frequency_hz"), QStringLiteral("float"), 1800.0),
                     makeProp(QStringLiteral("b"), QStringLiteral("float"), 1.0),
                 },
                 QJsonArray{makeOut(QStringLiteral("output"), QStringLiteral("float"))}),
        makeNode(QStringLiteral("nodetool.audio.realtime.AudioOutput"), QStringLiteral("Audio Out"),
                 QJsonArray{makeProp(QStringLiteral("chunk"), QStringLiteral("chunk"))}, QJsonArray{}),
    };
}

QJsonObject buildLiveCableWorkflow() {
    auto nodeObj = [](const QString &id, const QString &type, const QString &title, double x, double y,
                      const QJsonObject &data) {
        return QJsonObject{
            {QStringLiteral("id"), id},
            {QStringLiteral("type"), type},
            {QStringLiteral("data"), data},
            {QStringLiteral("ui_properties"),
             QJsonObject{
                 {QStringLiteral("position"), QJsonObject{{QStringLiteral("x"), x}, {QStringLiteral("y"), y}}},
                 {QStringLiteral("title"), title},
             }},
        };
    };
    auto edgeObj = [](const QString &id, const QString &src, const QString &sh, const QString &dst,
                      const QString &th) {
        return QJsonObject{
            {QStringLiteral("id"), id},
            {QStringLiteral("source"), src},
            {QStringLiteral("sourceHandle"), sh},
            {QStringLiteral("target"), dst},
            {QStringLiteral("targetHandle"), th},
        };
    };

    const QJsonArray nodes{
        nodeObj(QStringLiteral("step_seq"), QString::fromLatin1(stepSequencerType), QStringLiteral("Step Sequencer"),
                0, 0, QJsonObject{{QStringLiteral("bpm"), 120.0}, {QStringLiteral("steps"), 8}, {QStringLiteral("root_note"), 48}}),
        nodeObj(QStringLiteral("mini_kbd"), QString::fromLatin1(miniKeyboardType), QStringLiteral("Mini Keyboard"),
                0, 390, QJsonObject{{QStringLiteral("frequency"), 440.0}, {QStringLiteral("gate"), 0.0}, {QStringLiteral("note"), 69}, {QStringLiteral("octave"), 4}}),
        nodeObj(QStringLiteral("osc_seq"), QStringLiteral("nodetool.audio.synth.Oscillator"), QStringLiteral("Seq Osc"),
                500, 0, QJsonObject{{QStringLiteral("frequency"), 261.63}, {QStringLiteral("amplitude"), 0.8}}),
        nodeObj(QStringLiteral("seq_env"), QStringLiteral("nodetool.live.control.Envelope"), QStringLiteral("Seq Envelope"),
                500, 260, QJsonObject{{QStringLiteral("attack"), 0.01}, {QStringLiteral("release"), 0.14}}),
        nodeObj(QStringLiteral("cutoff_damp"), QStringLiteral("nodetool.live.control.Damp"), QStringLiteral("Cutoff Sweep"),
                500, 440, QJsonObject{{QStringLiteral("target"), 1840.0}, {QStringLiteral("time_constant"), 0.06}}),
        nodeObj(QStringLiteral("vca_seq"), QStringLiteral("nodetool.audio.synth.VCA"), QStringLiteral("Seq VCA"),
                900, 40, QJsonObject{{QStringLiteral("gain"), 0.75}}),
        nodeObj(QStringLiteral("cutoff_mod"), QStringLiteral("nodetool.live.control.Multiply"), QStringLiteral("Cutoff Scale"),
                900, 440, QJsonObject{{QStringLiteral("cutoff_frequency_hz"), 1840.0}, {QStringLiteral("b"), 1.0}}),
        nodeObj(QStringLiteral("vcf_lp"), QStringLiteral("nodetool.audio.realtime.StreamingLowPass"),
                QStringLiteral("Resonant Low-Pass"), 1280, 140,
                QJsonObject{{QStringLiteral("cutoff_frequency_hz"), 1840.0}, {QStringLiteral("q"), 1.8}}),
        nodeObj(QStringLiteral("audio_out"), QStringLiteral("nodetool.audio.realtime.AudioOutput"),
                QStringLiteral("Audio Out"), 1280, 420, QJsonObject{}),
    };

    const QJsonArray edges{
        edgeObj(QStringLiteral("e_seq_freq"), QStringLiteral("step_seq"), QStringLiteral("frequency"),
                QStringLiteral("osc_seq"), QStringLiteral("pitch_cv")),
        edgeObj(QStringLiteral("e_seq_gate"), QStringLiteral("step_seq"), QStringLiteral("gate"),
                QStringLiteral("seq_env"), QStringLiteral("gate")),
        edgeObj(QStringLiteral("e_kbd_gate"), QStringLiteral("mini_kbd"), QStringLiteral("gate"),
                QStringLiteral("cutoff_damp"), QStringLiteral("time_constant")),
        edgeObj(QStringLiteral("e_osc_vca"), QStringLiteral("osc_seq"), QStringLiteral("chunk"),
                QStringLiteral("vca_seq"), QStringLiteral("audio")),
        edgeObj(QStringLiteral("e_env_vca"), QStringLiteral("seq_env"), QStringLiteral("output"),
                QStringLiteral("vca_seq"), QStringLiteral("cv")),
        edgeObj(QStringLiteral("e_vca_lp"), QStringLiteral("vca_seq"), QStringLiteral("chunk"),
                QStringLiteral("vcf_lp"), QStringLiteral("chunk")),
        edgeObj(QStringLiteral("e_cut_mod"), QStringLiteral("cutoff_damp"), QStringLiteral("output"),
                QStringLiteral("cutoff_mod"), QStringLiteral("cutoff_frequency_hz")),
        edgeObj(QStringLiteral("e_lp_out"), QStringLiteral("vcf_lp"), QStringLiteral("chunk"),
                QStringLiteral("audio_out"), QStringLiteral("chunk")),
    };

    return QJsonObject{
        {QStringLiteral("id"), QStringLiteral("live-cable-values-test")},
        {QStringLiteral("name"), QStringLiteral("Live Cable Values Test")},
        {QStringLiteral("graph"), QJsonObject{{QStringLiteral("nodes"), nodes}, {QStringLiteral("edges"), edges}}},
    };
}

} // namespace

class LiveWireValuesTest final : public QObject {
    Q_OBJECT

private slots:
    void formatLiveValues() {
        // Audio dB formatting (active, silent, clip).
        QCOMPARE(WirePainter::formatLiveValue(true, 0.0f, 0.0f, 0.0f, QStringLiteral("chunk"), QStringLiteral("audio")),
                 QStringLiteral("\u2212\u221E dB"));
        QCOMPARE(WirePainter::formatLiveValue(true, 0.2f, 0.4f, 0.2f, QStringLiteral("chunk"), QStringLiteral("audio")),
                 QStringLiteral("-14 dB"));
        QCOMPARE(WirePainter::formatLiveValue(true, 0.5f, 0.7f, 0.5f, QStringLiteral("chunk"), QStringLiteral("audio")),
                 QStringLiteral("-6 dB"));
        QCOMPARE(WirePainter::formatLiveValue(true, 1.0f, 1.0f, 1.0f, QStringLiteral("chunk"), QStringLiteral("audio")),
                 QStringLiteral("0 dB"));

        // Frequency / cutoff formatting (Hz & kHz via source or target handle).
        QCOMPARE(WirePainter::formatLiveValue(false, 440.0f, 0.0f, 0.0f, QStringLiteral("frequency"),
                                              QStringLiteral("frequency")),
                 QStringLiteral("440 Hz"));
        QCOMPARE(WirePainter::formatLiveValue(false, 1840.0f, 0.0f, 0.0f, QStringLiteral("output"),
                                              QStringLiteral("cutoff_frequency_hz")),
                 QStringLiteral("1.8 kHz"));
        QCOMPARE(WirePainter::formatLiveValue(false, 55.25f, 0.0f, 0.0f, QStringLiteral("frequency"), {}),
                 QStringLiteral("55.3 Hz"));
        QCOMPARE(WirePainter::formatLiveValue(false, 0.35f, 0.0f, 0.0f, QStringLiteral("frequency"), {}),
                 QStringLiteral("0.35 Hz"));

        // Gate / onset formatting (ON / OFF).
        QCOMPARE(WirePainter::formatLiveValue(false, 1.0f, 0.0f, 0.0f, QStringLiteral("gate"), QStringLiteral("gate")),
                 QStringLiteral("ON"));
        QCOMPARE(WirePainter::formatLiveValue(false, 0.0f, 0.0f, 0.0f, QStringLiteral("gate"), QStringLiteral("gate")),
                 QStringLiteral("OFF"));
        QCOMPARE(WirePainter::formatLiveValue(false, 0.9f, 0.0f, 0.0f, QStringLiteral("onset"), {}),
                 QStringLiteral("ON"));

        // Step & MIDI note formatting.
        QCOMPARE(WirePainter::formatLiveValue(false, 2.0f, 0.0f, 0.0f, QStringLiteral("step"), {}),
                 QStringLiteral("#3"));
        QCOMPARE(WirePainter::formatLiveValue(false, 60.0f, 0.0f, 0.0f, QStringLiteral("note"), {}),
                 QStringLiteral("C4 (60)"));
        QCOMPARE(WirePainter::formatLiveValue(false, 69.0f, 0.0f, 0.0f, QStringLiteral("note"), {}),
                 QStringLiteral("A4 (69)"));

        // Generic control float formatting.
        QCOMPARE(WirePainter::formatLiveValue(false, 0.74f, 0.0f, 0.0f, QStringLiteral("output"), QStringLiteral("gain")),
                 QStringLiteral("0.74"));
        QCOMPARE(WirePainter::formatLiveValue(false, -0.32f, 0.0f, 0.0f, QStringLiteral("output"), {}),
                 QStringLiteral("-0.32"));
        QCOMPARE(WirePainter::formatLiveValue(false, -0.001f, 0.0f, 0.0f, QStringLiteral("output"), {}),
                 QStringLiteral("0.00"));

        // Classification & intensity range checks.
        QCOMPARE(WirePainter::classifyLiveWire(true, QStringLiteral("chunk"), QStringLiteral("audio")),
                 WireLiveKind::Audio);
        QCOMPARE(WirePainter::classifyLiveWire(false, QStringLiteral("gate"), QStringLiteral("gate")),
                 WireLiveKind::Gate);
        QCOMPARE(WirePainter::classifyLiveWire(false, QStringLiteral("frequency"), QStringLiteral("frequency")),
                 WireLiveKind::Control);
        QVERIFY(WirePainter::computeLiveIntensity(WireLiveKind::Audio, 0.0f, 0.6f, 0.3f, {}, {}) > 0.5f);
        QCOMPARE(WirePainter::computeLiveIntensity(WireLiveKind::Gate, 1.0f, 0.0f, 0.0f, {}, {}), 1.0f);
        QCOMPARE(WirePainter::computeLiveIntensity(WireLiveKind::Gate, 0.0f, 0.0f, 0.0f, {}, {}), 0.0f);
    }

    void liveWireLifecycleZoomLodSuspensionAndCapture() {
        auto tracker = std::make_shared<FakeWireTracker>();
        tracker->setValues({
            {"step_seq", "frequency", LiveWireValueKind::Control, 440.0f, 0.0f, 0.0f},
            {"step_seq", "gate", LiveWireValueKind::Control, 1.0f, 0.0f, 0.0f},
            {"mini_kbd", "gate", LiveWireValueKind::Control, 0.0f, 0.0f, 0.0f},
            {"seq_env", "output", LiveWireValueKind::Control, 0.74f, 0.0f, 0.0f},
            {"cutoff_damp", "output", LiveWireValueKind::Control, 1840.0f, 0.0f, 0.0f},
            {"osc_seq", "chunk", LiveWireValueKind::Audio, 0.42f, 0.68f, 0.42f},
            {"vca_seq", "chunk", LiveWireValueKind::Audio, 0.25f, 0.50f, 0.25f},
            {"vcf_lp", "chunk", LiveWireValueKind::Audio, 0.52f, 0.99f, 0.52f},
        });

        EditorWindow editor;
        editor.resize(1500, 860);
        editor.setCatalog(buildLiveCableCatalog());
        QVERIFY(editor.document()->load(buildLiveCableWorkflow()).ok);
        editor.setLiveSessionFactory([tracker](const std::shared_ptr<gr::GraphRunner> &,
                                               const LiveSessionOpenOptions &,
                                               std::string *) -> std::unique_ptr<LiveSessionHandle> {
            return std::make_unique<FakeWireLiveSession>(tracker);
        });
        editor.show();
        QCoreApplication::processEvents();

        auto *model = editor.findChild<WorkflowGraphModel *>();
        QVERIFY(model != nullptr);
        QVERIFY(!model->hasLiveWireValues());

        editor.action(QStringLiteral("Run"));
        QTRY_VERIFY(editor.liveSessionActive());
        auto *ctrl = editor.liveSessionController();
        QVERIFY(ctrl != nullptr);
        QCoreApplication::processEvents();
        QVERIFY(ctrl->isActive());
        QVERIFY(ctrl->isPollingActive());
        QVERIFY(model->hasLiveWireValues());

        // Updating live wire values must NEVER rebuild node layouts!
        const quint64 layoutsBefore = model->layoutBuildCount();
        tracker->setValues({
            {"step_seq", "frequency", LiveWireValueKind::Control, 523.25f, 0.0f, 0.0f},
            {"step_seq", "gate", LiveWireValueKind::Control, 1.0f, 0.0f, 0.0f},
            {"mini_kbd", "gate", LiveWireValueKind::Control, 0.0f, 0.0f, 0.0f},
            {"seq_env", "output", LiveWireValueKind::Control, 0.82f, 0.0f, 0.0f},
            {"cutoff_damp", "output", LiveWireValueKind::Control, 1840.0f, 0.0f, 0.0f},
            {"osc_seq", "chunk", LiveWireValueKind::Audio, 0.45f, 0.72f, 0.45f},
            {"vca_seq", "chunk", LiveWireValueKind::Audio, 0.28f, 0.55f, 0.28f},
            {"vcf_lp", "chunk", LiveWireValueKind::Audio, 0.52f, 0.99f, 0.52f},
        });
        ctrl->syncNow();
        QCoreApplication::processEvents();
        QCOMPARE(model->layoutBuildCount(), layoutsBefore);

        // Verify EditorCanvasScene emits LiveWireBadge foreground parts at zoom=1.0
        // and hides them cleanly below livePillMinZoom (0.55) while keeping wire glow.
        auto *scene = dynamic_cast<EditorCanvasScene *>(&editor.canvas().scene());
        QVERIFY(scene != nullptr);
        const QRectF hugeArea(-10000, -10000, 20000, 20000);
        auto countLiveBadges = [&](double zoom) {
            int count = 0;
            for (const auto &part : scene->foregroundParts(hugeArea, zoom)) {
                if (std::get<0>(part.key) == EditorCanvasScene::ForegroundPart::LiveWireBadge) {
                    ++count;
                }
            }
            return count;
        };
        QCOMPARE(countLiveBadges(1.0), 8);
        QCOMPARE(countLiveBadges(0.45), 0);

        // Verify optional offscreen screenshot capture of live glowing cables + pills.
        const QString screenshotPath = qEnvironmentVariable("NODETOOL_LIVE_CABLES_SCREENSHOT");
        if (!screenshotPath.isEmpty()) {
            editor.canvas().selection().clear();
            editor.canvas().setView(0.78, QPointF(780, 310));
            QCoreApplication::processEvents();
            QTest::qWait(100);
            const QImage frame = editor.canvas().capture(canvas_capture::Mode::Scene);
            QVERIFY(!frame.isNull());
            QDir().mkpath(QFileInfo(screenshotPath).absolutePath());
            QVERIFY(frame.save(screenshotPath));
        }

        // Hidden-panel suspension stops polling strictly (PERFORMANCE.md rule 43).
        ctrl->setPollingSuspended(true);
        QVERIFY(!ctrl->isPollingActive());
        ctrl->setPollingSuspended(false);
        QVERIFY(ctrl->isPollingActive());

        // Pause clears live wire values immediately so no stale pills linger.
        ctrl->pause();
        QCoreApplication::processEvents();
        QVERIFY(!model->hasLiveWireValues());
        QCOMPARE(countLiveBadges(1.0), 0);

        // Resume restores live wire values.
        ctrl->play();
        QCoreApplication::processEvents();
        QVERIFY(model->hasLiveWireValues());
        QCOMPARE(countLiveBadges(1.0), 8);

        // Close clears live wire values and stops polling.
        ctrl->close();
        QCoreApplication::processEvents();
        QVERIFY(!ctrl->isActive());
        QVERIFY(!ctrl->isPollingActive());
        QVERIFY(!model->hasLiveWireValues());
        QCOMPARE(countLiveBadges(1.0), 0);
    }
};

QTEST_MAIN(LiveWireValuesTest)
#include "LiveWireValuesTest.moc"
