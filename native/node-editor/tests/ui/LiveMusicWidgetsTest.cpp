// UI & live-session integration tests for interactive MiniKeyboard and StepSequencer cards.
// Verifies:
// - MiniKeyboard: black-over-white key hit-testing, mouse press/glissando/release setParam fast path
//   with zero update() recompiles, Hold/latch toggle, octave shift, no node drag, and QWERTY A/W/K
//   play + auto-repeat ignore + overlapping key release + negative unselected check.
// - StepSequencer: gate pad live toggle, pitch bar vertical drag + Escape cancel restore,
//   8/16 steps toggle, playhead highlight driven by LiveSessionState stream time (zero extra timers),
//   and no node drag.
// - Optional offscreen canvas screenshot capture via NODETOOL_MUSIC_SCREENSHOT env var.
#include "canvas/CanvasInteraction.h"
#include "canvas/GraphCanvas.h"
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
#include <QKeyEvent>
#include <QMouseEvent>
#include <QQuickWidget>
#include <QtTest>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

using namespace nodetool;
using namespace nodetool::node_editor;

namespace {

struct RecordedParamWrite {
    std::string nodeId;
    std::string field;
    std::string valueJson;
};

struct FakeMusicTracker {
    std::atomic<int> updateCalls{0};
    std::atomic<int> setParamCalls{0};
    std::atomic<std::uint64_t> streamFrame{0};
    std::atomic<bool> playing{true};
    std::mutex mutex;
    std::vector<RecordedParamWrite> paramWrites;

    void clearWrites() {
        std::lock_guard lock(mutex);
        paramWrites.clear();
        setParamCalls.store(0);
    }

    std::vector<RecordedParamWrite> writesSnapshot() {
        std::lock_guard lock(mutex);
        return paramWrites;
    }
};

class FakeMusicLiveSession final : public LiveSessionHandle {
public:
    FakeMusicLiveSession(std::shared_ptr<FakeMusicTracker> tracker, LiveSessionOpenOptions opts)
        : tracker_(std::move(tracker)), opts_(std::move(opts)) {}

    void update(std::string graphJson) override {
        tracker_->updateCalls.fetch_add(1);
        ++revision_;
        const auto doc = QJsonDocument::fromJson(QByteArray::fromStdString(graphJson));
        const auto nodes = doc.object().value(QStringLiteral("nodes")).toArray();

        LiveCompileReportSnapshot report;
        report.revision = revision_;
        report.ok = true;
        for (const auto &v : nodes) {
            const auto obj = v.toObject();
            const std::string id = obj.value(QStringLiteral("id")).toString().toStdString();
            const QString type = obj.value(QStringLiteral("type")).toString();
            report.liveNodeIds.push_back(id);
            if (type == QLatin1String(miniKeyboardType)) {
                for (const char *f : {"frequency", "gate", "velocity", "note"}) {
                    report.writableParams.push_back({id, f});
                }
            } else if (type == QLatin1String(stepSequencerType)) {
                for (const char *f : {"bpm", "steps", "subdivision", "gate_length", "root_note"}) {
                    report.writableParams.push_back({id, f});
                }
                for (int i = 0; i < 16; ++i) {
                    const std::string idx = std::to_string(i);
                    report.writableParams.push_back({id, "step_" + idx + "_gate"});
                    report.writableParams.push_back({id, "step_" + idx + "_offset"});
                    report.writableParams.push_back({id, "step_" + idx + "_velocity"});
                }
            }
        }
        lastReport_ = std::move(report);
    }

    void setParam(std::string nodeId, std::string field, std::string valueJson) override {
        tracker_->setParamCalls.fetch_add(1);
        std::lock_guard lock(tracker_->mutex);
        tracker_->paramWrites.push_back({std::move(nodeId), std::move(field), std::move(valueJson)});
    }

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
        s.streamFrame = tracker_->streamFrame.load();
        return s;
    }

    LiveCompileReportSnapshot lastCompileReport() const override { return lastReport_; }
    bool waitForRevision(std::uint64_t, int) const override { return true; }
    bool waitForSlotVersion(const std::string &, std::uint64_t, int) const override { return true; }
    bool readLastFrameRgba(std::vector<std::uint8_t> &, std::uint32_t &, std::uint32_t &, int) const override {
        return false;
    }

private:
    std::shared_ptr<FakeMusicTracker> tracker_;
    LiveSessionOpenOptions opts_;
    std::uint64_t revision_ = 0;
    LiveCompileReportSnapshot lastReport_;
};

QJsonObject makeProp(const QString &name, const QString &typeName, const QJsonValue &defaultVal) {
    return QJsonObject{
        {"name", name},
        {"title", name},
        {"type", QJsonObject{{"type", typeName}}},
        {"default", defaultVal},
    };
}

QJsonObject makeOutput(const QString &name, const QString &typeName) {
    return QJsonObject{
        {"name", name},
        {"type", QJsonObject{{"type", typeName}}},
    };
}

QJsonArray musicCatalog() {
    QJsonObject kbdMeta{
        {"node_type", QString::fromLatin1(miniKeyboardType)},
        {"title", QStringLiteral("Mini Keyboard")},
        {"namespace", QStringLiteral("nodetool.audio.live")},
        {"properties", QJsonArray{
            makeProp("frequency", "float", 261.6256),
            makeProp("gate", "float", 0.0),
            makeProp("velocity", "float", 0.85),
            makeProp("note", "float", 60.0),
            makeProp("octave", "int", 4),
            makeProp("latch", "bool", false),
        }},
        {"outputs", QJsonArray{
            makeOutput("frequency", "float"),
            makeOutput("gate", "float"),
            makeOutput("velocity", "float"),
            makeOutput("note", "float"),
        }},
    };

    QJsonArray seqProps{
        makeProp("bpm", "float", 120.0),
        makeProp("steps", "int", 8),
        makeProp("subdivision", "float", 4.0),
        makeProp("gate_length", "float", 0.65),
        makeProp("root_note", "int", 48),
    };
    for (int i = 0; i < 16; ++i) {
        seqProps.append(makeProp(QStringLiteral("step_%1_gate").arg(i), "float", 1.0));
        seqProps.append(makeProp(QStringLiteral("step_%1_offset").arg(i), "int",
                                 live_music::stepSequencerDefaultOffsets[std::size_t(i)]));
        seqProps.append(makeProp(QStringLiteral("step_%1_velocity").arg(i), "float",
                                 live_music::stepSequencerDefaultVelocities[std::size_t(i)]));
    }
    QJsonObject seqMeta{
        {"node_type", QString::fromLatin1(stepSequencerType)},
        {"title", QStringLiteral("Step Sequencer")},
        {"namespace", QStringLiteral("nodetool.audio.live")},
        {"properties", seqProps},
        {"outputs", QJsonArray{
            makeOutput("frequency", "float"),
            makeOutput("gate", "float"),
            makeOutput("velocity", "float"),
            makeOutput("step", "float"),
        }},
    };

    QJsonObject audioOutMeta{
        {"node_type", QStringLiteral("nodetool.audio.realtime.AudioOutput")},
        {"title", QStringLiteral("Audio Output")},
        {"namespace", QStringLiteral("nodetool.audio.realtime")},
        {"properties", QJsonArray{makeProp("chunk", "audio", QJsonValue{})}},
        {"outputs", QJsonArray{}},
    };

    return QJsonArray{kbdMeta, seqMeta, audioOutMeta};
}

QJsonObject musicWorkflow(bool includeAudioOut = true) {
    QJsonArray nodes{
        QJsonObject{
            {"id", "seq1"},
            {"type", QString::fromLatin1(stepSequencerType)},
            {"data", QJsonObject{
                {"bpm", 120.0},
                {"steps", 8},
                {"subdivision", 4.0},
                {"gate_length", 0.65},
                {"root_note", 48},
                {"step_0_gate", 1.0},
                {"step_0_offset", 0},
                {"step_1_gate", 1.0},
                {"step_1_offset", 3},
                {"step_2_gate", 1.0},
                {"step_2_offset", 7},
                {"step_3_gate", 1.0},
                {"step_3_offset", 12},
            }},
            {"ui_properties", QJsonObject{{"position", QJsonObject{{"x", 40}, {"y", 40}}}, {"zIndex", 0}}},
        },
        QJsonObject{
            {"id", "kbd1"},
            {"type", QString::fromLatin1(miniKeyboardType)},
            {"data", QJsonObject{
                {"frequency", 261.6256},
                {"gate", 0.0},
                {"velocity", 0.85},
                {"note", 60.0},
                {"octave", 4},
                {"latch", false},
            }},
            {"ui_properties", QJsonObject{{"position", QJsonObject{{"x", 540}, {"y", 40}}}, {"zIndex", 0}}},
        },
    };
    if (includeAudioOut) {
        nodes.append(QJsonObject{
            {"id", "out1"},
            {"type", QStringLiteral("nodetool.audio.realtime.AudioOutput")},
            {"data", QJsonObject{}},
            {"ui_properties", QJsonObject{{"position", QJsonObject{{"x", 980}, {"y", 100}}}, {"zIndex", 0}}},
        });
    }
    return QJsonObject{
        {"id", "music-test-wf"},
        {"name", "Music Widgets Test"},
        {"graph", QJsonObject{{"nodes", nodes}, {"edges", QJsonArray{}}}},
    };
}

QtNodes::NodeId findNodeId(const WorkflowGraphModel &model, const QString &resourceId) {
    for (const auto id : model.allNodeIds()) {
        if (model.resourceId(id) == resourceId) {
            return id;
        }
    }
    return QtNodes::InvalidNodeId;
}

NodeRow findRow(const NodeLayout &layout, NodeRowKind kind) {
    for (const auto &row : layout.rows) {
        if (row.kind == kind) {
            return row;
        }
    }
    return {};
}

void sendViewportMouse(EditorWindow &editor, QEvent::Type type, const QPointF &scenePos,
                       Qt::MouseButton button, Qt::MouseButtons buttons) {
    auto &surface = editor.canvas();
    auto &viewport = surface.viewportWidget();
    const QPoint vpPos = surface.mapFromScene(scenePos);
    const QPointF globalPos = viewport.mapToGlobal(vpPos);
    QMouseEvent ev(type, QPointF(vpPos), globalPos, button, buttons, Qt::NoModifier);
    QApplication::sendEvent(&viewport, &ev);
    QCoreApplication::processEvents();
}

void sendCanvasKey(EditorWindow &editor, QEvent::Type type, int key,
                   Qt::KeyboardModifiers mods = Qt::NoModifier, bool autoRepeat = false) {
    auto &surface = editor.canvas();
    editor.activateWindow();
    surface.setFocus();
    QCoreApplication::processEvents();
    QKeyEvent ev(type, key, mods, QString{}, autoRepeat);
    QApplication::sendEvent(&surface.hostWidget(), &ev);
    QCoreApplication::processEvents();
}

bool hasParamWrite(const std::vector<RecordedParamWrite> &writes, const std::string &nodeId,
                   const std::string &field, double expected, double tol = 0.05) {
    for (const auto &w : writes) {
        if (w.nodeId == nodeId && w.field == field) {
            bool ok = false;
            const double parsed = QString::fromStdString(w.valueJson).toDouble(&ok);
            if (ok && std::abs(parsed - expected) <= tol) {
                return true;
            }
        }
    }
    return false;
}

void setupMusicEditor(EditorWindow &window, const std::shared_ptr<FakeMusicTracker> &tracker) {
    window.resize(1360, 820);
    window.setCatalog(musicCatalog());
    QVERIFY(window.document()->load(musicWorkflow()).ok);
    window.setLiveSessionFactory([tracker](const std::shared_ptr<gr::GraphRunner> &,
                                           const LiveSessionOpenOptions &opts,
                                           std::string *) -> std::unique_ptr<LiveSessionHandle> {
        return std::make_unique<FakeMusicLiveSession>(tracker, opts);
    });
    window.show();
    window.activateWindow();
    window.canvas().setFocus();
    QCoreApplication::processEvents();
    window.action(QStringLiteral("Run"));
    QTRY_VERIFY(window.liveSessionActive());
    QCOMPARE(tracker->updateCalls.load(), 1);
    window.fit();
    window.activateWindow();
    window.canvas().setFocus();
    QCoreApplication::processEvents();
}

} // namespace

class LiveMusicWidgetsTest final : public QObject {
    Q_OBJECT
private slots:
    void miniKeyboardBlackKeyWinsOverWhiteOverlap() {
        const QRectF body(9, 39, 362, 118);
        const auto geom = miniKeyboardGeometry(body, 4);
        QCOMPARE(geom.whiteKeys.size(), 14);
        QCOMPARE(geom.blackKeys.size(), 10);

        // C#4 is blackKeys[0]; its center sits over the boundary between whiteKeys[0] (C4) and whiteKeys[1] (D4).
        const QPointF blackCenter = geom.blackKeys[0].rect.center();
        QVERIFY(geom.whiteKeys[0].rect.contains(blackCenter) || geom.whiteKeys[1].rect.contains(blackCenter));
        QCOMPARE(miniKeyboardKeyAt(geom, blackCenter), 61); // C#4, NOT C4 (60) or D4 (62)

        // Lower portion of whiteKeys[0] (below black key) resolves to C4 (60).
        const QPointF whiteLower(geom.whiteKeys[0].rect.center().x(), geom.whiteKeys[0].rect.bottom() - 8.0);
        QCOMPARE(miniKeyboardKeyAt(geom, whiteLower), 60);

        // A4 (MIDI 69) is whiteKeys[5], frequency is exact 440 Hz.
        QCOMPARE(geom.whiteKeys[5].midiNote, 69);
        QVERIFY(std::abs(midiNoteToFrequency(69) - 440.0) < 1e-6);
        QCOMPARE(midiNoteName(69), QStringLiteral("A4"));
    }

    void miniKeyboardMousePressGlissandoReleaseHoldAndOctave() {
        auto tracker = std::make_shared<FakeMusicTracker>();
        EditorWindow editor(nullptr, {.cloudAccount = false});
        setupMusicEditor(editor, tracker);
        tracker->clearWrites();

        auto *model = editor.findChild<WorkflowGraphModel *>();
        QVERIFY(model != nullptr);
        const auto kbdId = findNodeId(*model, QStringLiteral("kbd1"));
        QVERIFY(kbdId != QtNodes::InvalidNodeId);
        const QPointF origin = model->nodeData(kbdId, QtNodes::NodeRole::Position).toPointF();
        const auto row = findRow(model->layout(kbdId), NodeRowKind::MiniKeyboard);
        QVERIFY(!row.rect.isEmpty());
        const auto geom = miniKeyboardGeometry(row.rect, 4);

        // 1. Mouse press on A4 (whiteKeys[5], MIDI 69 = 440 Hz): immediate setParam for note/freq/vel/gate=1.
        const QPointF a4Scene = editor.canvas().mapFromNode(
            kbdId, QPointF(geom.whiteKeys[5].rect.center().x(), geom.whiteKeys[5].rect.bottom() - 8.0));
        sendViewportMouse(editor, QEvent::MouseButtonPress, a4Scene, Qt::LeftButton, Qt::LeftButton);
        {
            const auto writes = tracker->writesSnapshot();
            QVERIFY(hasParamWrite(writes, "kbd1", "note", 69.0));
            QVERIFY(hasParamWrite(writes, "kbd1", "frequency", 440.0, 0.01));
            QVERIFY(hasParamWrite(writes, "kbd1", "velocity", 0.85, 0.01));
            QVERIFY(hasParamWrite(writes, "kbd1", "gate", 1.0));
            QCOMPARE(tracker->updateCalls.load(), 1); // zero recompile
        }

        // 2. Mouse drag (glissando) to C#4 (blackKeys[0], MIDI 61): updates note & freq while gate stays 1, no node drag!
        tracker->clearWrites();
        const QPointF cs4Scene = editor.canvas().mapFromNode(kbdId, geom.blackKeys[0].rect.center());
        sendViewportMouse(editor, QEvent::MouseMove, cs4Scene, Qt::NoButton, Qt::LeftButton);
        {
            const auto writes = tracker->writesSnapshot();
            QVERIFY(hasParamWrite(writes, "kbd1", "note", 61.0));
            QVERIFY(hasParamWrite(writes, "kbd1", "frequency", midiNoteToFrequency(61), 0.05));
            QVERIFY(hasParamWrite(writes, "kbd1", "gate", 1.0));
            QCOMPARE(model->nodeData(kbdId, QtNodes::NodeRole::Position).toPointF(), origin);
            QCOMPARE(tracker->updateCalls.load(), 1);
        }

        // 3. Mouse release: sets gate = 0.0, zero recompile.
        tracker->clearWrites();
        sendViewportMouse(editor, QEvent::MouseButtonRelease, cs4Scene, Qt::LeftButton, Qt::NoButton);
        QCoreApplication::processEvents();
        {
            const auto writes = tracker->writesSnapshot();
            QVERIFY(hasParamWrite(writes, "kbd1", "gate", 0.0));
            QCOMPARE(tracker->updateCalls.load(), 1);
            QCOMPARE(model->nodeData(kbdId, QtNodes::NodeRole::Position).toPointF(), origin);
        }

        // 4. Click Hold toggle -> latch ON (UI-only property, zero recompile!).
        tracker->clearWrites();
        const QPointF holdScene = editor.canvas().mapFromNode(kbdId, geom.holdButtonRect.center());
        sendViewportMouse(editor, QEvent::MouseButtonPress, holdScene, Qt::LeftButton, Qt::LeftButton);
        sendViewportMouse(editor, QEvent::MouseButtonRelease, holdScene, Qt::LeftButton, Qt::NoButton);
        QCoreApplication::processEvents();
        QCOMPARE(editor.document()->node(QStringLiteral("kbd1"))["data"].toObject()["latch"].toBool(), true);
        QCOMPARE(tracker->updateCalls.load(), 1);

        // Press & release A4 with Hold ON -> gate stays 1.0 after release!
        tracker->clearWrites();
        sendViewportMouse(editor, QEvent::MouseButtonPress, a4Scene, Qt::LeftButton, Qt::LeftButton);
        sendViewportMouse(editor, QEvent::MouseButtonRelease, a4Scene, Qt::LeftButton, Qt::NoButton);
        QCoreApplication::processEvents();
        QCOMPARE(editor.document()->node(QStringLiteral("kbd1"))["data"].toObject()["gate"].toDouble(), 1.0);
        QCOMPARE(editor.document()->node(QStringLiteral("kbd1"))["data"].toObject()["note"].toDouble(), 69.0);
        QCOMPARE(tracker->updateCalls.load(), 1);

        // Clicking the same held key A4 toggles gate OFF -> gate = 0.0!
        tracker->clearWrites();
        sendViewportMouse(editor, QEvent::MouseButtonPress, a4Scene, Qt::LeftButton, Qt::LeftButton);
        sendViewportMouse(editor, QEvent::MouseButtonRelease, a4Scene, Qt::LeftButton, Qt::NoButton);
        QCoreApplication::processEvents();
        QVERIFY(hasParamWrite(tracker->writesSnapshot(), "kbd1", "gate", 0.0));
        QCOMPARE(editor.document()->node(QStringLiteral("kbd1"))["data"].toObject()["gate"].toDouble(), 0.0);
        QCOMPARE(tracker->updateCalls.load(), 1);

        // 5. Click Octave Down -> octave 4 -> 3 (zero recompile!).
        const QPointF octDownScene = editor.canvas().mapFromNode(kbdId, geom.octaveDownRect.center());
        sendViewportMouse(editor, QEvent::MouseButtonPress, octDownScene, Qt::LeftButton, Qt::LeftButton);
        sendViewportMouse(editor, QEvent::MouseButtonRelease, octDownScene, Qt::LeftButton, Qt::NoButton);
        QCoreApplication::processEvents();
        QCOMPARE(editor.document()->node(QStringLiteral("kbd1"))["data"].toObject()["octave"].toInt(), 3);
        QCOMPARE(tracker->updateCalls.load(), 1);

        editor.liveSessionController()->close();
    }

    void miniKeyboardQwertyPlayAutoRepeatAndOverlap() {
        auto tracker = std::make_shared<FakeMusicTracker>();
        EditorWindow editor(nullptr, {.cloudAccount = false});
        setupMusicEditor(editor, tracker);
        tracker->clearWrites();

        // Negative check: when kbd1 is NOT selected, pressing A must NOT trigger MiniKeyboard setParam.
        QVERIFY(editor.selectNode(QStringLiteral("seq1")));
        QCoreApplication::processEvents();
        sendCanvasKey(editor, QEvent::KeyPress, Qt::Key_A);
        sendCanvasKey(editor, QEvent::KeyRelease, Qt::Key_A);
        QCOMPARE(tracker->setParamCalls.load(), 0);

        // Select kbd1 -> QWERTY A = C4 (MIDI 60), W = C#4 (61), K = C5 (72).
        QVERIFY(editor.selectNode(QStringLiteral("kbd1")));
        QCoreApplication::processEvents();

        // Press A -> MIDI 60, gate = 1.
        sendCanvasKey(editor, QEvent::KeyPress, Qt::Key_A);
        {
            const auto writes = tracker->writesSnapshot();
            QVERIFY(hasParamWrite(writes, "kbd1", "note", 60.0));
            QVERIFY(hasParamWrite(writes, "kbd1", "gate", 1.0));
        }

        // Auto-repeat Key_A must be ignored (zero extra setParam calls).
        const int callsBeforeRepeat = tracker->setParamCalls.load();
        sendCanvasKey(editor, QEvent::KeyPress, Qt::Key_A, Qt::NoModifier, true);
        QCOMPARE(tracker->setParamCalls.load(), callsBeforeRepeat);

        // Overlap: hold W (C#4, MIDI 61) while A is still held -> active note becomes 61.
        tracker->clearWrites();
        sendCanvasKey(editor, QEvent::KeyPress, Qt::Key_W);
        QVERIFY(hasParamWrite(tracker->writesSnapshot(), "kbd1", "note", 61.0));
        QVERIFY(hasParamWrite(tracker->writesSnapshot(), "kbd1", "gate", 1.0));

        // Release older key A while W is still held -> MUST NOT send gate=0 or cut off W!
        tracker->clearWrites();
        sendCanvasKey(editor, QEvent::KeyRelease, Qt::Key_A);
        QCOMPARE(tracker->setParamCalls.load(), 0);

        // Release W -> now all keys are up -> sends gate = 0!
        sendCanvasKey(editor, QEvent::KeyRelease, Qt::Key_W);
        QVERIFY(hasParamWrite(tracker->writesSnapshot(), "kbd1", "gate", 0.0));

        // Press K -> C5 (MIDI 72 = 523.25 Hz).
        tracker->clearWrites();
        sendCanvasKey(editor, QEvent::KeyPress, Qt::Key_K);
        QVERIFY(hasParamWrite(tracker->writesSnapshot(), "kbd1", "note", 72.0));
        QVERIFY(hasParamWrite(tracker->writesSnapshot(), "kbd1", "frequency", midiNoteToFrequency(72), 0.1));
        sendCanvasKey(editor, QEvent::KeyRelease, Qt::Key_K);

        // Z / X shift octave down/up cleanly with zero recompile.
        sendCanvasKey(editor, QEvent::KeyPress, Qt::Key_Z);
        QCOMPARE(editor.document()->node(QStringLiteral("kbd1"))["data"].toObject()["octave"].toInt(), 3);
        sendCanvasKey(editor, QEvent::KeyPress, Qt::Key_X);
        QCOMPARE(editor.document()->node(QStringLiteral("kbd1"))["data"].toObject()["octave"].toInt(), 4);
        QCOMPARE(tracker->updateCalls.load(), 1);

        editor.liveSessionController()->close();
    }

    void stepSequencerPadTogglePitchDragStepsToggleAndPlayhead() {
        auto tracker = std::make_shared<FakeMusicTracker>();
        EditorWindow editor(nullptr, {.cloudAccount = false});
        setupMusicEditor(editor, tracker);
        tracker->clearWrites();

        auto *model = editor.findChild<WorkflowGraphModel *>();
        QVERIFY(model != nullptr);
        const auto seqId = findNodeId(*model, QStringLiteral("seq1"));
        QVERIFY(seqId != QtNodes::InvalidNodeId);
        const QPointF origin = model->nodeData(seqId, QtNodes::NodeRole::Position).toPointF();
        const auto row = findRow(model->layout(seqId), NodeRowKind::StepSequencer);
        QVERIFY(!row.rect.isEmpty());
        const auto geom = stepSequencerGeometry(row.rect, 8);
        QCOMPARE(geom.columns.size(), 8);

        // 1. Click step 2 gate pad -> toggles step_2_gate 1 -> 0 live via setParam, zero recompile, no node drag!
        const QPointF pad2Scene = editor.canvas().mapFromNode(seqId, geom.columns[2].gatePadRect.center());
        sendViewportMouse(editor, QEvent::MouseButtonPress, pad2Scene, Qt::LeftButton, Qt::LeftButton);
        sendViewportMouse(editor, QEvent::MouseButtonRelease, pad2Scene, Qt::LeftButton, Qt::NoButton);
        QCoreApplication::processEvents();
        QVERIFY(hasParamWrite(tracker->writesSnapshot(), "seq1", "step_2_gate", 0.0));
        QCOMPARE(editor.document()->node(QStringLiteral("seq1"))["data"].toObject()["step_2_gate"].toDouble(), 0.0);
        QCOMPARE(model->nodeData(seqId, QtNodes::NodeRole::Position).toPointF(), origin);
        QCOMPARE(tracker->updateCalls.load(), 1);

        // 2. Vertical drag on step 0 pitch bar -> adjusts step_0_offset live via setParam!
        tracker->clearWrites();
        const QPointF pitch0Start = editor.canvas().mapFromNode(seqId, geom.columns[0].pitchBarRect.center());
        const QPointF pitch0Up = pitch0Start + QPointF(0, -28.0); // +7 semitones (at 4 px/semitone)
        sendViewportMouse(editor, QEvent::MouseButtonPress, pitch0Start, Qt::LeftButton, Qt::LeftButton);
        sendViewportMouse(editor, QEvent::MouseMove, pitch0Up, Qt::NoButton, Qt::LeftButton);
        QVERIFY(hasParamWrite(tracker->writesSnapshot(), "seq1", "step_0_offset", 7.0));
        sendViewportMouse(editor, QEvent::MouseButtonRelease, pitch0Up, Qt::LeftButton, Qt::NoButton);
        QCoreApplication::processEvents();
        QCOMPARE(editor.document()->node(QStringLiteral("seq1"))["data"].toObject()["step_0_offset"].toInt(), 7);
        QCOMPARE(model->nodeData(seqId, QtNodes::NodeRole::Position).toPointF(), origin);
        QCOMPARE(tracker->updateCalls.load(), 1);

        // 3. Vertical drag on step 1 pitch bar cancelled with Escape -> restores original step_1_offset (3) via setParam!
        tracker->clearWrites();
        const QPointF pitch1Start = editor.canvas().mapFromNode(seqId, geom.columns[1].pitchBarRect.center());
        const QPointF pitch1Up = pitch1Start + QPointF(0, -20.0);
        sendViewportMouse(editor, QEvent::MouseButtonPress, pitch1Start, Qt::LeftButton, Qt::LeftButton);
        sendViewportMouse(editor, QEvent::MouseMove, pitch1Up, Qt::NoButton, Qt::LeftButton);
        QVERIFY(hasParamWrite(tracker->writesSnapshot(), "seq1", "step_1_offset", 8.0));
        tracker->clearWrites();
        sendCanvasKey(editor, QEvent::KeyPress, Qt::Key_Escape);
        sendViewportMouse(editor, QEvent::MouseButtonRelease, pitch1Up, Qt::LeftButton, Qt::NoButton);
        QCoreApplication::processEvents();
        QVERIFY(hasParamWrite(tracker->writesSnapshot(), "seq1", "step_1_offset", 3.0));
        QCOMPARE(editor.document()->node(QStringLiteral("seq1"))["data"].toObject()["step_1_offset"].toInt(), 3);
        QCOMPARE(tracker->updateCalls.load(), 1);

        // 4. Click "16" toggle -> updates steps 8 -> 16 live via setParam, zero recompile!
        tracker->clearWrites();
        const QPointF steps16Scene = editor.canvas().mapFromNode(seqId, geom.steps16Rect.center());
        sendViewportMouse(editor, QEvent::MouseButtonPress, steps16Scene, Qt::LeftButton, Qt::LeftButton);
        sendViewportMouse(editor, QEvent::MouseButtonRelease, steps16Scene, Qt::LeftButton, Qt::NoButton);
        QCoreApplication::processEvents();
        QVERIFY(hasParamWrite(tracker->writesSnapshot(), "seq1", "steps", 16.0));
        QCOMPARE(editor.document()->node(QStringLiteral("seq1"))["data"].toObject()["steps"].toInt(), 16);
        QCOMPARE(tracker->updateCalls.load(), 1);

        // Click "8" toggle back to 8 steps.
        const QPointF steps8Scene = editor.canvas().mapFromNode(seqId, geom.steps8Rect.center());
        sendViewportMouse(editor, QEvent::MouseButtonPress, steps8Scene, Qt::LeftButton, Qt::LeftButton);
        sendViewportMouse(editor, QEvent::MouseButtonRelease, steps8Scene, Qt::LeftButton, Qt::NoButton);
        QCoreApplication::processEvents();
        QCOMPARE(editor.document()->node(QStringLiteral("seq1"))["data"].toObject()["steps"].toInt(), 8);

        // 5. Playhead calculation and live stream-time progression via LiveSessionState (zero extra timers).
        // At 120 BPM, subdivision=4 (1/16th), 1 step = 0.125 s = 5512.5 frames at 44100 Hz.
        QCOMPARE(stepSequencerPlayheadStep(0.0, 120.0, 4.0, 8), 0);
        QCOMPARE(stepSequencerPlayheadStep(0.13, 120.0, 4.0, 8), 1);
        QCOMPARE(stepSequencerPlayheadStep(0.38, 120.0, 4.0, 8), 3);
        QCOMPARE(stepSequencerPlayheadStep(1.01, 120.0, 4.0, 8), 0); // wraps modulo 8
        QCOMPARE(stepSequencerPlayheadStep(-1.0, 120.0, 4.0, 8), -1);
        QCOMPARE(stepSequencerPlayheadStep(1e20, 120.0, 4.0, 8), -1);
        QCOMPARE(stepSequencerPlayheadStep(0.0, 0.0, 4.0, 8), -1);

        auto *ctrl = editor.liveSessionController();
        tracker->streamFrame.store(0);
        ctrl->syncNow();
        QCoreApplication::processEvents();
        QVERIFY(model->livePlaying());
        QCOMPARE(stepSequencerPlayheadStep(model->liveStreamSeconds(), 120.0, 4.0, 8), 0);

        // Advance stream time to ~0.38s (step 3) and sync via existing live stats path.
        tracker->streamFrame.store(static_cast<std::uint64_t>(44100.0 * 0.38));
        ctrl->syncNow();
        QCoreApplication::processEvents();
        QCOMPARE(stepSequencerPlayheadStep(model->liveStreamSeconds(), 120.0, 4.0, 8), 3);

        // Optional visual screenshot capture when NODETOOL_MUSIC_SCREENSHOT is set.
        const QString screenshotPath = qEnvironmentVariable("NODETOOL_MUSIC_SCREENSHOT");
        if (!screenshotPath.isEmpty()) {
            // Re-enable step 2, mute step 5 for visual contrast, highlight A4 latched on MiniKeyboard.
            QVERIFY(editor.selectNode(QStringLiteral("seq1")));
            QVERIFY(editor.commitProperty(QStringLiteral("seq1"), QStringLiteral("step_0_offset"), 0));
            QVERIFY(editor.commitProperty(QStringLiteral("seq1"), QStringLiteral("step_2_gate"), 1.0));
            QVERIFY(editor.commitProperty(QStringLiteral("seq1"), QStringLiteral("step_5_gate"), 0.0));
            QVERIFY(editor.selectNode(QStringLiteral("kbd1")));
            QVERIFY(editor.commitProperty(QStringLiteral("kbd1"), QStringLiteral("note"), 69.0));
            QVERIFY(editor.commitProperty(QStringLiteral("kbd1"), QStringLiteral("frequency"), 440.0));
            QVERIFY(editor.commitProperty(QStringLiteral("kbd1"), QStringLiteral("gate"), 1.0));
            QVERIFY(editor.commitProperty(QStringLiteral("kbd1"), QStringLiteral("latch"), true));
            tracker->streamFrame.store(static_cast<std::uint64_t>(44100.0 * 0.38));
            ctrl->syncNow();
            editor.canvas().selection().clear();
            editor.fit();
            QCoreApplication::processEvents();
            QTest::qWait(100);
            const QImage frame = editor.canvas().capture(canvas_capture::Mode::Scene);
            QVERIFY(!frame.isNull());
            QDir().mkpath(QFileInfo(screenshotPath).absolutePath());
            QVERIFY(frame.save(screenshotPath));
        }

        ctrl->close();
    }
};

QTEST_MAIN(LiveMusicWidgetsTest)
#include "LiveMusicWidgetsTest.moc"
