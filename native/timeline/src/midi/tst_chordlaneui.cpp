// The chord lane on a chord track and the Harmony panel, loaded from their QML files.
// UI thread only. The fixture owns its engine, root and window.
#include "../../tests/RequireValue.h"
#include "../../tests/TestAssetCacheRoot.h"
#include "edit/ClipGestureController.h"
#include "midi/HarmonyEditor.h"
#include "model/TimelineJson.h"
#include "model/TimelineModel.h"

#include <QDir>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickWindow>
#include <QUndoStack>
#include <QtTest>

#include <memory>

using nt::midi::ChordLaneModel;
using nt::midi::HarmonyEditor;

class TestChordLaneUi : public QObject {
    Q_OBJECT
    TestAssetCacheRoot m_testCache;
    TimelineModel model;
    std::unique_ptr<QQmlEngine> engine;
    std::unique_ptr<QObject> root;
    std::unique_ptr<QQuickWindow> window;

    QQuickItem* item(const QString& name) const {
        const auto find = [&](auto&& self, QQuickItem* at) -> QQuickItem* {
            if (at->objectName() == name) { return at; }
            for (auto* child : at->childItems()) {
                if (auto* hit = self(self, child)) { return hit; }
            }
            return nullptr;
        };
        return find(find, qobject_cast<QQuickItem*>(root.get()));
    }
    QJsonObject doc() const { return QJsonDocument::fromJson(model.documentJson()).object(); }
    QJsonArray chords() const {
        for (const auto& t : doc().value("tracks").toArray()) {
            if (t.toObject().value("id") == "ch") { return t.toObject().value("chords").toArray(); }
        }
        return {};
    }
    QJsonObject harmony() const {
        for (const auto& c : doc().value("clips").toArray()) {
            if (c.toObject().value("id") == "m") { return c.toObject().value("harmony").toObject(); }
        }
        return {};
    }
    ChordLaneModel* lane() const {
        auto* body = item("chordLane");
        return body ? body->findChild<ChordLaneModel*>() : nullptr;
    }
    HarmonyEditor* editor() const {
        auto* panel = item("timelineHarmonyPanel");
        return panel ? panel->findChild<HarmonyEditor*>("harmonyEditor") : nullptr;
    }

private slots:
    void init() {
        model.setReadOnly(false);
        const QJsonObject raw{
            {"id", "tl"}, {"name", "Song"}, {"fps", 30}, {"width", 1920}, {"height", 1080}, {"durationMs", 8000},
            {"tempo", QJsonObject{{"bpm", 120}, {"offsetMs", 0}, {"timeSignature", QJsonObject{{"beatsPerBar", 4}, {"beatUnit", 4}}}}},
            {"tracks", QJsonArray{QJsonObject{{"id", "ch"}, {"name", "Chords"}, {"type", "chord"}, {"chords", QJsonArray{}}},
                                  QJsonObject{{"id", "keys"}, {"name", "Keys"}, {"type", "midi"}}}},
            {"clips", QJsonArray{QJsonObject{{"id", "m"}, {"trackId", "keys"}, {"name", "Keys"}, {"mediaType", "midi"},
                                             {"sourceType", "generated"}, {"status", "ready"}, {"startMs", 0},
                                             {"durationMs", 4000}, {"inPointMs", 0}, {"outPointMs", 4000},
                                             {"notes", QJsonArray{}}}}}};
        const auto parsed = nt::parseTimelineJson(QJsonDocument(raw).toJson());
        QVERIFY(parsed.timeline);
        model.setTimeline(requireValue(parsed.timeline));
        engine = std::make_unique<QQmlEngine>();
        m_testCache.install(*engine);
        QQmlComponent component(engine.get());
        component.setData(R"(import QtQuick
import NodeTool.Timeline
import "../Tracks" as Tracks
import "." as Local
Item {
    width: 900; height: 700
    required property TimelineModel timeline
    ClipGestureController { objectName: "clipGestures"; timeline: parent.timeline }
    Tracks.ChordLaneBody { objectName: "chordLane"; width: 900; height: 48; timeline: parent.timeline; trackId: "ch"; msPerPx: 10 }
    Local.HarmonyPanel { y: 60; width: 900; height: 640 }
})", QUrl::fromLocalFile(QDir(QFileInfo(QStringLiteral(__FILE__)).absolutePath()).filePath(QStringLiteral("../../qml/harmony/TestFixture.qml"))));
        root.reset(component.createWithInitialProperties({{"timeline", QVariant::fromValue(&model)}}));
        QVERIFY2(root, qPrintable(component.errorString()));
        window = std::make_unique<QQuickWindow>();
        window->resize(900, 700);
        qobject_cast<QQuickItem*>(root.get())->setParentItem(window->contentItem());
        window->show();
        QVERIFY(QTest::qWaitForWindowExposed(window.get()));
        QVERIFY(lane());
        QTRY_VERIFY(editor() && editor()->property("gestures").value<QObject*>());
    }
    void cleanup() {
        root.reset();
        window.reset();
        engine.reset();
    }

    // Click, drag and delete on the lane: each one is one undo step on the track's chords.
    void laneAddsPlacesAndRemoves() {
        auto* l = lane();
        const int before = model.undoStack()->count();
        l->addAt(2100);  // the bar under the point: 2000 ms at 120 bpm in 4/4
        QCOMPARE(chords().size(), 1);
        const auto first = chords().at(0).toObject();
        QCOMPARE(first.value("startTick").toInt(), 3840);
        QCOMPARE(first.value("durationTick").toInt(), 3840);
        QCOMPARE(l->rowCount(), 1);
        QCOMPARE(model.undoStack()->count(), before + 1);

        // Moves snap to beats (500 ms).
        l->place(first.value("id").toString(), 620, 1000);
        QCOMPARE(chords().at(0).toObject().value("startTick").toInt(), 960);
        QCOMPARE(chords().at(0).toObject().value("durationTick").toInt(), 1920);

        l->draw(3000, 3900);
        QCOMPARE(chords().size(), 2);
        l->remove(first.value("id").toString());
        QCOMPARE(chords().size(), 1);
        QCOMPARE(model.undoStack()->count(), before + 4);
        QVERIFY(item("chordRegion-" + chords().at(0).toObject().value("id").toString()));
    }

    // The panel edits the selected midi clip's harmony and the selected chord.
    void panelEditsClipHarmonyAndChord() {
        auto* gestures = qobject_cast<ClipGestureController*>(item("clipGestures"));
        QVERIFY(gestures);
        gestures->setSelection({"m"});
        auto* e = editor();
        QTRY_COMPARE(e->property("clipId").toString(), QStringLiteral("m"));

        e->setText("style", "comp");
        QCOMPARE(harmony().value("style").toString(), QStringLiteral("comp"));
        e->loadComp(0);
        QVERIFY(!harmony().value("comp").toArray().isEmpty());
        QVERIFY(!e->property("compName").toString().isEmpty());

        e->addChordTrack();
        QVERIFY(!harmony().value("chordTrackId").toString().isEmpty());
        QCOMPARE(harmony().value("input").toString(), QStringLiteral("chords"));

        lane()->addAt(0);
        const auto id = chords().at(0).toObject().value("id").toString();
        e->selectChord("ch", id);
        QVERIFY(e->property("hasChord").toBool());
        e->setChordRoot(9);
        e->setChordQuality("min");
        QCOMPARE(chords().at(0).toObject().value("root").toInt(), 9);
        QCOMPARE(chords().at(0).toObject().value("quality").toString(), QStringLiteral("min"));
        QCOMPARE(e->property("chordQuality").toString(), QStringLiteral("min"));
        e->deleteChord();
        QVERIFY(chords().isEmpty());
        QVERIFY(!e->property("hasChord").toBool());
    }
};

QTEST_MAIN(TestChordLaneUi)
#include "tst_chordlaneui.moc"
