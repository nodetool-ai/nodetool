// The markers feature through the production editor: atomic edits, the key
// actions, the Edit Marker dialog opened from the ruler, the marker context menu,
// the Markers panel, the CSV export and the document audit.
#include "../../tests/RequireValue.h"
#include "app/MenuRegistry.h"
#include "markers/MarkerSession.h"
#include "markers/MarkerWindowModel.h"
#include <QPersistentModelIndex>
#include "server/FieldAudit.h"
#include "wiring/WiringFixture.h"
#include <QQmlEngine>
#include <functional>
#include <QTemporaryDir>

class TestMarkers : public WiringFixture {
    Q_OBJECT
    static QJsonObject marker(const QString& id, double timeMs, const QString& label, const QJsonObject& extra = {}) {
        QJsonObject m{{"id", id}, {"timeMs", timeMs}, {"label", label}};
        for (auto it = extra.begin(); it != extra.end(); ++it) { m.insert(it.key(), it.value()); }
        return m;
    }
    void seed() {
        model.replaceMarkers({marker("a", 1000, "Intro", {{"note", "Trim the first second"}, {"author", "Ana"}}),
                              marker("b", 4000, "Hands", {{"color", "#E5484D"}, {"durationMs", 1500}}),
                              marker("c", 7000, "Outro")});
        settle();
    }
    void settle() {
        QCoreApplication::processEvents();
        QTest::qWait(60);
    }
    // A popup is not an item, so it is found through the overlay panel that owns it.
    QObject* popup(const QString& name) const {
        auto* host = item("markerEditHost");
        return host ? host->findChild<QObject*>(name) : nullptr;
    }
    MarkerSession* session() const {
        return qmlEngine(view->rootObject())->singletonInstance<MarkerSession*>("NodeTool.Timeline", "MarkerSession");
    }
    QJsonObject markerById(const QString& id) const {
        for (const auto& m : model.markersJson()) {
            if (m.toObject().value("id").toString() == id) { return m.toObject(); }
        }
        return {};
    }
    QQuickItem* flag(const QString& label) const {
        QList<QQuickItem*> found;
        std::function<void(QQuickItem*)> walk = [&](QQuickItem* parent) {
            for (auto* child : parent->childItems()) {
                if (child->objectName() == "timelineMarker" && child->property("label").toString() == label) { found << child; }
                walk(child);
            }
        };
        walk(view->contentItem());
        return found.isEmpty() ? nullptr : found.first();
    }
    QPoint flagPoint(const QString& label) const {
        auto* f = flag(label);
        auto* seek = f ? f->findChild<QQuickItem*>("markerSeek") : nullptr;
        return seek ? seek->mapToScene(QPointF(seek->width() / 2, seek->height() / 2)).toPoint() : QPoint();
    }
    // NT_SHOT_DIR=<dir> saves what the tests show, for a look at the layout.
    void shot(const QString& name) {
        if (qEnvironmentVariableIsSet("NT_SHOT_DIR")) { view->grabWindow().save(qEnvironmentVariable("NT_SHOT_DIR") + "/" + name + ".png"); }
    }

    // ── The Marker lane of the Music layout ──
    static QJsonObject musicDocument(const QJsonArray& markers) {
        return {{"id", "timeline"}, {"name", "Night Drive"}, {"fps", 30}, {"width", 640}, {"height", 360},
                {"tempo", QJsonObject{{"bpm", 120}, {"offsetMs", 0},
                                      {"timeSignature", QJsonObject{{"beatsPerBar", 4}, {"beatUnit", 4}}}}},
                {"music", QJsonObject{{"promptHistory", QJsonArray{}}}},
                {"tracks", QJsonArray{QJsonObject{{"id", "a"}, {"name", "Drums"}, {"type", "audio"}, {"index", 0}, {"visible", true},
                                                  {"locked", false}, {"muted", false}, {"solo", false}, {"heightPx", 64}}}},
                {"markers", markers},
                {"clips", QJsonArray{QJsonObject{{"id", "c1"}, {"trackId", "a"}, {"name", "c1"}, {"mediaType", "audio"}, {"startMs", 0},
                                                 {"durationMs", 12000}, {"currentAssetId", "asset-c1"}}}}};
    }
    DockLayoutStore* dockStore() const {
        return qobject_cast<DockLayoutStore*>(view->rootObject()->property("dockStore").value<QObject*>());
    }
    void openMusic(const QJsonArray& markers) {
        view.reset();
        auto parsed = nt::parseTimeline(musicDocument(markers));
        QVERIFY(parsed.timeline);
        model.setTimeline(requireValue(std::move(parsed.timeline)));
        clock.pause();
        clock.seek(0);
        view = std::make_unique<QQuickView>();
        m_testCache.install(*view->engine());
        view->setInitialProperties({{"timeline", QVariant::fromValue(&model)}, {"clock", QVariant::fromValue(&clock)}});
        view->loadFromModule("NodeTool.Timeline", "TimelineEditor");
        QVERIFY2(view->status() == QQuickView::Ready, qPrintable(view->errors().isEmpty() ? QString() : view->errors().first().toString()));
        view->setResizeMode(QQuickView::SizeRootObjectToView);
        view->resize(1800, 1000);
        view->show();
        QVERIFY(QTest::qWaitForWindowExposed(view.get()));
        QTRY_VERIFY(gestures());
        QTRY_COMPARE(dockStore()->workspace(), QStringLiteral("Music"));
        gestures()->viewState()->zoomTo(10, 0);
        gestures()->viewState()->setScrollLeftPx(0);
        gestures()->viewState()->flush();
        settle();
    }
    QList<QQuickItem*> blocks() const {
        QList<QQuickItem*> found;
        std::function<void(QQuickItem*)> walk = [&](QQuickItem* parent) {
            for (auto* child : parent->childItems()) {
                if (child->objectName() == "markerBlock" && child->isVisible()) { found << child; }
                walk(child);
            }
        };
        walk(view->contentItem());
        std::sort(found.begin(), found.end(), [](QQuickItem* a, QQuickItem* b) {
            return a->property("startMs").toDouble() < b->property("startMs").toDouble();
        });
        return found;
    }
    QQuickItem* block(const QString& id) const {
        for (auto* b : blocks()) { if (b->property("markerId").toString() == id) { return b; } }
        return nullptr;
    }

    QPoint blockCenter(const QString& id) const {
        auto* target=block(id);
        auto* viewport=item("markerLaneViewport");
        const auto visible=target->mapRectToScene(QRectF(QPointF(),target->size()))
            .intersected(viewport->mapRectToScene(QRectF(QPointF(),viewport->size())));
        return visible.center().toPoint();
    }

private slots:
    void init() { open(); gestures()->setKeyboardPreset("premiere"); }
    void cleanup() { view.reset(); }

    // The ruler menu offers Clear all markers only while the timeline has markers.
    void theRulerMenuClearsAllMarkersWhenThereAreMarkers() {
        const auto actions = [](bool hasMarkers) {
            QStringList ids;
            for (const QVariant& item : MenuRegistry().query("ruler", {{"hasMarkers", hasMarkers}}))
                ids << item.toMap().value("action").toString();
            return ids;
        };
        QVERIFY(actions(true).contains("clearAllMarkers"));
        QVERIFY(!actions(false).contains("clearAllMarkers"));
    }

    void aBulkEditIsOneUndoEntry() {
        model.replaceMarkers({marker("a", 1000, "A"), marker("b", 2000, "B"), marker("c", 3000, "C")});
        const int base = model.undoStack()->count();
        QVERIFY(model.applyEdit("markers.update", {{"ids", QJsonArray{"a", "b", "c"}}, {"patch", QJsonObject{{"color", "#3E63DD"}, {"author", "Ana"}}}}));
        QCOMPARE(model.undoStack()->count(), base + 1);
        for (const auto* id : {"a", "b", "c"}) {
            QCOMPARE(markerById(id).value("color").toString(), QString("#3E63DD"));
            QCOMPARE(markerById(id).value("author").toString(), QString("Ana"));
        }
        model.undoStack()->undo();
        QVERIFY(!markerById("a").contains("color"));
        QVERIFY(!markerById("c").contains("author"));
        model.undoStack()->redo();
        QCOMPARE(markerById("b").value("color").toString(), QString("#3E63DD"));
        // Removing three markers is one entry too.
        const int before = model.undoStack()->count();
        QVERIFY(model.applyEdit("markers.remove", {{"ids", QJsonArray{"a", "b", "c"}}}));
        QCOMPARE(model.undoStack()->count(), before + 1);
        QCOMPARE(model.markersJson().size(), 0);
        model.undoStack()->undo();
        QCOMPARE(model.markersJson().size(), 3);
    }
    void aRefusedEditLeavesNoUndoEntry() {
        model.replaceMarkers({marker("a", 1000, "A"), marker("b", 2000, "B")});
        const int base = model.undoStack()->count();
        QCOMPARE(model.applyEdit("markers.update", {{"ids", QJsonArray{"a", "b"}}, {"patch", QJsonObject{{"timeMs", 5}}}}), quint64(0));
        QCOMPARE(model.applyEdit("markers.update", {{"ids", QJsonArray{"a", "missing"}}, {"patch", QJsonObject{{"label", "x"}}}}), quint64(0));
        QCOMPARE(model.applyEdit("markers.remove", {{"ids", QJsonArray{"missing"}}}), quint64(0));
        QCOMPARE(model.undoStack()->count(), base);
    }
    void rangeMarkerKeysAddOneUndoEntryEach() {
        gestures()->setKeyboardPreset("premiere");
        clock.seek(2000);
        const int base = model.undoStack()->count();
        QVERIFY(gestures()->handleKey(Qt::Key_M, "M", Qt::AltModifier | Qt::ShiftModifier, false));
        QCOMPARE(model.markersJson().size(), 1);
        const auto range = model.markersJson().at(0).toObject();
        QCOMPARE(range.value("timeMs").toDouble(), 2000.0);
        QCOMPARE(range.value("durationMs").toDouble(), 1000.0);
        QCOMPARE(model.undoStack()->count(), base + 1);
        QCOMPARE(session()->selectedIds(), QStringList{range.value("id").toString()});
        // A held key adds no second marker.
        QVERIFY(gestures()->handleKey(Qt::Key_M, "M", Qt::AltModifier | Qt::ShiftModifier, true));
        QCOMPARE(model.markersJson().size(), 1);
        model.undoStack()->undo();
        QCOMPARE(model.markersJson().size(), 0);
    }
    void inToOutMarkerFollowsTheRange() {
        gestures()->setKeyboardPreset("premiere");
        // Without both points there is nothing to span.
        QVERIFY(!gestures()->handleKey(Qt::Key_M, "m", Qt::ControlModifier, false));
        QCOMPARE(model.markersJson().size(), 0);
        gestures()->viewState()->setRangeIn(1000);
        QVERIFY(!gestures()->handleKey(Qt::Key_M, "m", Qt::ControlModifier, false));
        gestures()->viewState()->setRangeOut(4500);
        QVERIFY(gestures()->handleKey(Qt::Key_M, "m", Qt::ControlModifier, false));
        QCOMPARE(model.markersJson().size(), 1);
        const auto m = model.markersJson().at(0).toObject();
        QCOMPARE(m.value("timeMs").toDouble(), 1000.0);
        QCOMPARE(m.value("durationMs").toDouble(), 3500.0);
    }
    void doubleClickingAFlagEditsTheMarker() {
        seed();
        auto* dialog = popup("markerEditDialog");
        QVERIFY(dialog);
        QVERIFY(!dialog->property("visible").toBool());
        QTest::mouseDClick(view.get(), Qt::LeftButton, Qt::NoModifier, flagPoint("Intro"));
        QTRY_VERIFY(dialog->property("visible").toBool());
        QCOMPARE(item("markerNameField")->property("text").toString(), QString("Intro"));
        QCOMPARE(item("markerNotesField")->property("text").toString(), QString("Trim the first second"));
        QCOMPARE(item("markerAuthorField")->property("text").toString(), QString("Ana"));
        QTRY_VERIFY(item("markerNameField")->hasActiveFocus());
        settle();
        shot("markers-dialog");
        // Typing replaces the selected name.
        for (const char letter : QByteArray("Opening")) { QTest::keyClick(view.get(), letter); }
        item("markerNotesField")->setProperty("text", "Trim the first second and add a fade");
        item("markerDurationField")->setProperty("text", "2.5");
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::NoModifier, center(item("markerColor_blue")));
        const int base = model.undoStack()->count();
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::NoModifier, center(item("markerSave")));
        QTRY_VERIFY(!dialog->property("visible").toBool());
        const auto m = markerById("a");
        QCOMPARE(m.value("label").toString(), QString("Opening"));
        QCOMPARE(m.value("note").toString(), QString("Trim the first second and add a fade"));
        QCOMPARE(m.value("durationMs").toDouble(), 2500.0);
        QCOMPARE(m.value("color").toString(), QString("#3E63DD"));
        QCOMPARE(m.value("author").toString(), QString("Ana"));
        QCOMPARE(m.value("timeMs").toDouble(), 1000.0);
        QCOMPARE(model.undoStack()->count(), base + 1);
        model.undoStack()->undo();
        QCOMPARE(markerById("a").value("label").toString(), QString("Intro"));
        QVERIFY(!markerById("a").contains("durationMs"));
    }
    void anInvalidDurationCannotBeSaved() {
        seed();
        session()->requestEdit("c");
        auto* dialog = popup("markerEditDialog");
        QTRY_VERIFY(dialog->property("visible").toBool());
        item("markerDurationField")->setProperty("text", "soon");
        QVERIFY(!item("markerSave")->property("enabled").toBool());
        item("markerDurationField")->setProperty("text", "3");
        QTRY_VERIFY(item("markerSave")->property("enabled").toBool());
        const int base = model.undoStack()->count();
        // An unchanged form saves nothing.
        item("markerDurationField")->setProperty("text", "");
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::NoModifier, center(item("markerSave")));
        QTRY_VERIFY(!dialog->property("visible").toBool());
        QCOMPARE(model.undoStack()->count(), base);
    }
    void theDialogDeletesTheMarkerAndClosesWhenItIsUndone() {
        seed();
        session()->requestEdit("c");
        auto* dialog = popup("markerEditDialog");
        QTRY_VERIFY(dialog->property("visible").toBool());
        settle();
        const int base = model.undoStack()->count();
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::NoModifier, center(item("markerEditDelete")));
        QTRY_VERIFY(!dialog->property("visible").toBool());
        QCOMPARE(markerById("c"), QJsonObject());
        QCOMPARE(model.undoStack()->count(), base + 1);
        model.undoStack()->undo();
        QCOMPARE(markerById("c").value("label").toString(), QString("Outro"));
        // Undoing the creation of an open marker closes the dialog.
        QVERIFY(model.applyEdit("markers.add", {{"id", "d"}, {"timeMs", 8000}, {"label", "New"}}));
        session()->requestEdit("d");
        QTRY_VERIFY(dialog->property("visible").toBool());
        model.undoStack()->undo();
        QTRY_VERIFY(!dialog->property("visible").toBool());
    }
    void theMarkerMenuEditsAndColoursTheMarker() {
        seed();
        const auto point = flagPoint("Outro");
        QTest::mouseClick(view.get(), Qt::RightButton, Qt::NoModifier, point);
        auto* menu = item("timeRuler")->findChild<QObject*>("registryContextMenu-marker");
        QVERIFY(menu);
        QTRY_VERIFY(menu->property("opened").toBool());
        for (const auto* action : {"editMarker", "markerColor.none", "markerColor.red", "markerColor.cyan", "clearSelectedMarkers", "clearAllMarkers"}) {
            QVERIFY2(item(QString("registryMenu-marker-") + action), action);
        }
        QCOMPARE(session()->selectedIds(), QStringList{"c"});
        settle();
        const int base = model.undoStack()->count();
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::NoModifier, center(item("registryMenu-marker-markerColor.red")));
        QTRY_COMPARE(markerById("c").value("color").toString(), QString("#E5484D"));
        QCOMPARE(model.undoStack()->count(), base + 1);
        // Edit marker opens the dialog on the marker the menu was opened on.
        QTest::mouseClick(view.get(), Qt::RightButton, Qt::NoModifier, point);
        QTRY_VERIFY(menu->property("opened").toBool());
        settle();
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::NoModifier, center(item("registryMenu-marker-editMarker")));
        QTRY_VERIFY(popup("markerEditDialog")->property("visible").toBool());
        QCOMPARE(item("markerNameField")->property("text").toString(), QString("Outro"));
    }
    void clearSelectedRemovesTheSelectionInOneEntry() {
        seed();
        session()->selectMany({"a", "c", "gone"});
        const int base = model.undoStack()->count();
        QVERIFY(gestures()->runAction("clearSelectedMarkers", {}));
        QCOMPARE(model.undoStack()->count(), base + 1);
        QCOMPARE(model.markersJson().size(), 1);
        QCOMPARE(markerById("b").value("label").toString(), QString("Hands"));
        QVERIFY(session()->selectedIds().isEmpty());
        // With nothing selected and no marker at the playhead there is nothing to clear.
        clock.seek(500);
        QVERIFY(!gestures()->runAction("clearSelectedMarkers", {}));
        model.undoStack()->undo();
        QCOMPARE(model.markersJson().size(), 3);
    }
    void colourActionsWorkOnTheSelection() {
        seed();
        session()->selectMany({"a", "b"});
        const int base = model.undoStack()->count();
        QVERIFY(gestures()->runAction("markerColor.green", {}));
        QCOMPARE(model.undoStack()->count(), base + 1);
        QCOMPARE(markerById("a").value("color").toString(), QString("#34A853"));
        QCOMPARE(markerById("b").value("color").toString(), QString("#34A853"));
        QVERIFY(!markerById("c").contains("color"));
        QVERIFY(gestures()->runAction("markerColor.none", {}));
        QVERIFY(!markerById("a").contains("color"));
    }
    void sourceDestructionClearsRowsAndNotifies() {
        MarkerWindowModel rows;
        auto source=std::make_unique<TimelineModel>();
        source->replaceMarkers({marker("a",1000,"A")});
        rows.setTimeline(source.get());
        QSignalSpy changed(&rows,&MarkerWindowModel::timelineChanged);
        source.reset();
        QVERIFY(!rows.timeline());
        QCOMPARE(rows.rowCount(),0);
        QCOMPARE(changed.count(),1);
    }
    void invalidRetainedWindowStillClearsRemovedSource() {
        model.replaceMarkers({marker("a",1000,"A")});
        MarkerWindowModel rows;
        rows.setProperty("retainWindow",true);
        rows.setTimeline(&model);
        rows.setWindow(2000,1000);
        model.replaceMarkers({});
        QCOMPARE(rows.rowCount(),0);
    }
    void duplicateMarkerIdsReloadWithoutInvalidRows() {
        model.replaceMarkers({marker("same",1000,"A")});
        MarkerWindowModel rows;
        rows.setTimeline(&model);
        model.replaceMarkers({marker("same",1000,"A"),marker("same",2000,"B")});
        QCOMPARE(rows.rowCount(),2);
        QCOMPARE(rows.at(1).label,QString("B"));
        model.replaceMarkers({marker("same",1000,"A")});
        QCOMPARE(rows.rowCount(),1);
    }
    void retainedRangeHidesItsOffscreenFlagGlyph() {
        model.replaceMarkers({marker("range",0,"Long",{{"durationMs",100000}})});
        settle();
        gestures()->viewState()->setScrollLeftPx(1000);
        settle();
        auto* retained=flag("Long");
        QVERIFY(retained);
        auto* glyph=retained->findChild<QQuickItem*>("markerGlyph");
        QVERIFY(glyph);
        QVERIFY(!glyph->isVisible());
        auto* pointer=retained->findChild<QQuickItem*>("markerSeek");
        QVERIFY(pointer);
        QVERIFY(!pointer->property("enabled").toBool());
        gestures()->viewState()->setScrollLeftPx(0);
        QTRY_VERIFY(glyph->isVisible());
        QVERIFY(pointer->property("enabled").toBool());
    }
    void unwindowedRowsPreserveNegativeTimesAndClampNegativeDurations() {
        model.replaceMarkers({marker("early",-100,"Early"),marker("bad",100,"Bad",{{"durationMs",-50}})});
        MarkerWindowModel rows;
        rows.setTimeline(&model);
        QCOMPARE(rows.rowCount(),2);
        QCOMPARE(rows.at(0).timeMs,-100.);
        QCOMPARE(rows.at(1).durationMs,0.);
        QCOMPARE(rows.at(1).endMs,100.);
    }
    // The ruler reuses rows as delegate slots: a scroll moves markers between rows
    // and never removes a row, and a marker that stays in view keeps its row.
    void reusedRowsKeepTheirSlotsWhileTheWindowMoves() {
        QJsonArray markers;
        for (int i=0;i<10;++i) { markers.append(marker(QString::number(i),i*1000,QString::number(i))); }
        model.replaceMarkers(markers);
        MarkerWindowModel rows;
        rows.setProperty("reuseRows",true);
        rows.setTimeline(&model);
        rows.setWindow(0,3500);
        const int slotCount=rows.rowCount();
        QVERIFY(slotCount>=4);
        const auto slotOf=[&](const QString& id) {
            for (int row=0;row<rows.rowCount();++row) { if (rows.at(row).id==id) { return row; } }
            return -1;
        };
        const int kept=slotOf("3");
        QVERIFY(kept>=0);
        QSignalSpy removed(&rows,&QAbstractItemModel::rowsRemoved);
        QSignalSpy reset(&rows,&QAbstractItemModel::modelReset);
        QSignalSpy changed(&rows,&QAbstractItemModel::dataChanged);
        rows.setWindow(1000,3500);
        QCOMPARE(removed.count(),0);
        QCOMPARE(reset.count(),0);
        QCOMPARE(rows.rowCount(),slotCount);
        QCOMPARE(slotOf("3"),kept);
        QStringList shown;
        for (int row=0;row<rows.rowCount();++row) { if (!rows.at(row).id.isEmpty()) { shown << rows.at(row).id; } }
        shown.sort();
        QCOMPARE(shown,(QStringList{"1","2","3"}));
        // A row that no marker needs holds an empty marker.
        QCOMPARE(slotOf("0"),-1);
        QVERIFY(slotOf(QString())>=0);
        bool rebound=false;
        for (const auto& args:changed) {
            rebound=rebound || args.at(2).value<QList<int>>().contains(MarkerWindowModel::SlotRole);
        }
        QVERIFY(rebound);
        rows.setWindow(6000,9000);
        QCOMPARE(removed.count(),0);
        QVERIFY(rows.rowCount()>=slotCount);
        QCOMPARE(slotOf("3"),-1);
        QVERIFY(slotOf("8")>=0);
    }
    void flagRowsIgnoreContentExtentChanges() {
        model.replaceMarkers({marker("a",1000,"A")});
        MarkerWindowModel rows;
        rows.setTimeline(&model);
        QSignalSpy reloaded(&rows,&MarkerWindowModel::sourceChanged);
        emit model.contentEndMsChanged();
        QCOMPARE(reloaded.count(),0);
        rows.setProperty("blocks",true);
        reloaded.clear();
        emit model.contentEndMsChanged();
        QCOMPARE(reloaded.count(),1);
    }
    void longRangeDoesNotMakeWindowQueriesScanTheDocument() {
        TimelineModel source;
        QJsonArray markers;
        for (int i=0;i<200000;++i) { markers.append(marker(QString::number(i),i*1000,QString::number(i))); }
        source.replaceMarkers(markers);
        MarkerWindowModel rows;
        rows.setWindow(190000000,190000100);
        rows.setTimeline(&source);
        const auto measure=[&rows] {
            QElapsedTimer timer; timer.start();
            for (int i=0;i<160;++i) { rows.setWindow(190000000+i,190000100+i); }
            return timer.nsecsElapsed();
        };
        const auto pointsOnly=measure();
        markers.append(marker("range",0,"Long",{{"durationMs",1e9}}));
        source.replaceMarkers(markers);
        const auto withRange=measure();
        QCOMPARE(rows.rowCount(),1);
        QCOMPARE(rows.at(0).id,QString("range"));
        qInfo()<<"marker query timings (ns), points / range"<<pointsOnly<<withRange;
        QVERIFY2(rows.queryNodeVisits()<128,qPrintable(QString::number(rows.queryNodeVisits())));
    }
    void denseMarkersAreWindowedAndSurvivingRowsStayAlive() {
        QJsonArray markers;
        for (int i=0;i<500;++i) {
            markers.append(marker(QString::number(i),i*1000,QString("Cue %1").arg(i)));
        }
        // A range beginning well before the viewport must remain queryable.
        markers.append(marker("range",0,"Long range",{{"durationMs",400000}}));
        model.replaceMarkers(markers);
        MarkerWindowModel window;
        window.setTimeline(&model);
        window.setWindow(100000,105000);
        QCOMPARE(window.rowCount(),7);
        QCOMPARE(window.at(0).id,QString("range"));
        QCOMPARE(window.at(1).timeMs,100000.0);
        const QPersistentModelIndex retained(window.index(3));
        const auto retainedId=window.at(3).id;
        QSignalSpy reset(&window,&QAbstractItemModel::modelReset);
        window.setWindow(101000,106000);
        QVERIFY(retained.isValid());
        QCOMPARE(window.at(retained.row()).id,retainedId);
        QCOMPARE(reset.count(),0);
        QCOMPARE(window.rowCount(),7);
        // Selection/filter roles cross QML as a gadget, preserving full IDs.
        QCOMPARE(window.data(retained,Qt::UserRole).value<MarkerRow>().id,retainedId);
        window.setWindow(600000,601000);
        QCOMPARE(window.rowCount(),0);
        window.setWindow(0,500000);
        QCOMPARE(window.rowCount(),501);
        QVERIFY(!retained.isValid());
    }
    void addingANeighbourDoesNotChangeFlagOrPanelRoles() {
        model.replaceMarkers({marker("a",0,"A"),marker("c",2000,"C")});
        MarkerWindowModel rows;
        rows.setTimeline(&model);
        QSignalSpy changed(&rows,&QAbstractItemModel::dataChanged);
        model.replaceMarkers({marker("a",0,"A"),marker("b",1000,"B"),marker("c",2000,"C")});
        QCOMPARE(rows.rowCount(),3);
        QCOMPARE(changed.count(),0);
    }
    void retainedMarkerWindowAvoidsZoomChurn() {
        QJsonArray markers;
        for (int i=0;i<500;++i) { markers.append(marker(QString::number(i),i*360,QString::number(i))); }
        model.replaceMarkers(markers);
        MarkerWindowModel window;
        window.setProperty("retainWindow",true);
        window.setTimeline(&model);
        window.setWindow(-2000,12000);
        const auto ids=window.ids(0,window.rowCount()-1);
        QSignalSpy added(&window,&QAbstractItemModel::rowsInserted);
        QSignalSpy removed(&window,&QAbstractItemModel::rowsRemoved);
        for (int i=0;i<120;++i) { window.setWindow(-1900+i,11000-i); }
        QCOMPARE(window.ids(0,window.rowCount()-1),ids);
        QCOMPARE(added.count(),0);
        QCOMPARE(removed.count(),0);
    }
    void largeMarkerWindowsInsertAndRemoveContiguousRanges() {
        TimelineModel source;
        QJsonArray markers;
        for (int i=0;i<20000;++i) { markers.append(marker(QString::number(i),i*100,QString::number(i))); }
        source.replaceMarkers(markers);
        MarkerWindowModel window;
        window.setWindow(0,999900);
        window.setTimeline(&source);
        QCOMPARE(window.rowCount(),10000);
        QSignalSpy added(&window,&QAbstractItemModel::rowsInserted);
        QSignalSpy removed(&window,&QAbstractItemModel::rowsRemoved);
        window.setWindow(1000000,1999900);
        QCOMPARE(window.rowCount(),10000);
        QCOMPARE(window.at(0).timeMs,1000000.0);
        QCOMPARE(added.count(),1);
        QCOMPARE(removed.count(),1);
    }
    void fiveHundredMarkersBuildOnlyVisibleFlags() {
        QJsonArray markers;
        for (int i=0;i<500;++i) { markers.append(marker(QString::number(i),i*10000,QString::number(i))); }
        model.replaceMarkers(markers);
        settle();
        int flags=0;
        const auto visit=[&](auto&& self,QQuickItem* parent)->void {
            if (parent->objectName()=="timelineMarker") { ++flags; }
            for (auto* child:parent->childItems()) { self(self,child); }
        };
        visit(visit,item("timeRuler"));
        QVERIFY(flags>0);
        QVERIFY2(flags<10,qPrintable(QString::number(flags)));
    }
    void aRangeMarkerShadesItsDurationOnTheRuler() {
        seed();
        auto* ruler = item("rulerCanvas");
        QVERIFY(ruler);
        settle();
        // 10 ms per px: "Hands" starts at 400 px and its 1500 ms run is 150 px wide.
        const QImage image = view->grabWindow();
        const auto origin = ruler->mapToScene(QPointF(0, 0)).toPoint();
        const auto inside = QColor(image.pixel(origin.x() + 545, origin.y() + 6));
        const auto outside = QColor(image.pixel(origin.x() + 650, origin.y() + 6));
        // The band is the marker's colour at 45% alpha in the marker row over the ruler. The ruler is dark
        // or light with the platform's colour scheme, so the check follows its colour.
        const QColor marker("#E5484D");
        const auto blended = [](int under, int over) { return under + (over - under) * 0.45; };
        const auto close = [&](int actual, int under, int over) { return qAbs(actual - blended(under, over)) < 3; };
        QVERIFY2(close(inside.red(), outside.red(), marker.red()) && close(inside.green(), outside.green(), marker.green())
                     && close(inside.blue(), outside.blue(), marker.blue()),
                 qPrintable(QString("%1 over %2").arg(inside.name(), outside.name())));
        QVERIFY(inside.red() > inside.green());
        // The point markers beside it shade nothing.
        const auto pointMarkerSpan = QColor(image.pixel(origin.x() + 270, origin.y() + 6));
        QVERIFY(qAbs(pointMarkerSpan.red() - outside.red()) < 8);
        shot("markers-ruler");
    }
    void draggingTheRangeGripResizesTheMarkerInOneEntry() {
        seed();
        settle();
        // Only the range marker has a grip.
        QList<QQuickItem*> grips;
        std::function<void(QQuickItem*)> walk = [&](QQuickItem* parent) {
            for (auto* child : parent->childItems()) {
                if (child->objectName() == "markerRangeGrip") { grips << child; }
                walk(child);
            }
        };
        walk(view->contentItem());
        QCOMPARE(grips.size(), 1);
        auto* grip = grips.first();
        const auto from = center(grip);
        const int base = model.undoStack()->count();
        QTest::mousePress(view.get(), Qt::LeftButton, Qt::NoModifier, from);
        QTest::mouseMove(view.get(), from + QPoint(20, 0), 20);
        QTest::mouseMove(view.get(), from + QPoint(50, 0), 20);
        // The model changes on release only.
        QCOMPARE(markerById("b").value("durationMs").toDouble(), 1500.0);
        QCOMPARE(model.undoStack()->count(), base);
        QVERIFY(grip->findChild<QQuickItem*>("markerRangeDraft")->isVisible());
        QTest::mouseRelease(view.get(), Qt::LeftButton, Qt::NoModifier, from + QPoint(50, 0));
        settle();
        QCOMPARE(markerById("b").value("durationMs").toDouble(), 2000.0);
        QCOMPARE(markerById("b").value("timeMs").toDouble(), 4000.0);
        QCOMPARE(model.undoStack()->count(), base + 1);
        model.undoStack()->undo();
        QCOMPARE(markerById("b").value("durationMs").toDouble(), 1500.0);
    }
    void panelPrunesSelectionAfterReconnectingItsRows() {
        seed();
        auto* dock=qobject_cast<DockLayoutStore*>(view->rootObject()->property("dockStore").value<QObject*>());
        QVERIFY(dock);
        dock->dispatch({{"type","reveal"},{"panelId","markers"}});
        settle();
        auto* panel=item("timelineMarkersPanel");
        QVERIFY(panel);
        auto* rows=qobject_cast<MarkerWindowModel*>(panel->property("rows").value<QObject*>());
        QVERIFY(rows);
        // Reconnect after the panel's own Connections object to exercise either order.
        rows->setTimeline(nullptr);
        rows->setTimeline(&model);
        session()->selectMany({"a","b"});
        model.replaceMarkers({marker("b",4000,"Hands")});
        QCOMPARE(session()->selectedIds(),QStringList{"b"});
    }
    void theMarkersPanelFiltersSeeksAndDeletes() {
        seed();
        auto* dock = qobject_cast<DockLayoutStore*>(view->rootObject()->property("dockStore").value<QObject*>());
        QVERIFY(dock);
        dock->dispatch({{"type", "reveal"}, {"panelId", "markers"}});  // false when the layout already shows it
        settle();
        auto* panel = item("timelineMarkersPanel");
        QVERIFY(panel);
        QTRY_VERIFY(panel->isVisible());
        auto* rows = item("markerRows");
        QVERIFY(rows);
        QCOMPARE(rows->property("count").toInt(), 3);
        QCOMPARE(item("markerCount")->property("text").toString(), QString("3 markers"));
        shot("markers-panel");
        // Search reaches the note and the author.
        item("markerSearch")->setProperty("text", "first second");
        QTRY_COMPARE(rows->property("count").toInt(), 1);
        item("markerSearch")->setProperty("text", "ana");
        QTRY_COMPARE(rows->property("count").toInt(), 1);
        item("markerSearch")->setProperty("text", "");
        QTRY_COMPARE(rows->property("count").toInt(), 3);
        // The colour filter keeps one colour.
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::NoModifier, center(item("markerFilter_red")));
        QTRY_COMPARE(rows->property("count").toInt(), 1);
        QVERIFY(item("markerRow_b"));
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::NoModifier, center(item("markerFilter_none")));
        QTRY_COMPARE(rows->property("count").toInt(), 2);
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::NoModifier, center(item("markerFilter_none")));
        QTRY_COMPARE(rows->property("count").toInt(), 3);
        // Filtering reuses rows. Flush their pending ListView layout before clicking.
        QVERIFY(QMetaObject::invokeMethod(rows,"forceLayout"));
        // A click selects and seeks.
        click("markerRow_b");
        QCOMPARE(clock.currentTimeMs(), 4000.0);
        QCOMPARE(session()->selectedIds(), QStringList{"b"});
        // Ctrl adds a row without moving the playhead, and Delete removes both in one entry.
        click("markerRow_c", Qt::ControlModifier);
        QCOMPARE(clock.currentTimeMs(), 4000.0);
        QCOMPARE(session()->selectedIds().size(), 2);
        QTRY_COMPARE(item("markerCount")->property("text").toString(), QString("2 of 3 selected"));
        const int base = model.undoStack()->count();
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::NoModifier, center(item("markerDeleteSelected")));
        QTRY_COMPARE(model.markersJson().size(), 1);
        QCOMPARE(model.undoStack()->count(), base + 1);
        QVERIFY(session()->selectedIds().isEmpty());
        // Double-clicking a row opens the editor.
        QTest::mouseDClick(view.get(), Qt::LeftButton, Qt::NoModifier, center(item("markerRow_a")));
        QTRY_VERIFY(popup("markerEditDialog")->property("visible").toBool());
    }
    void anEmptyPanelSaysHowToStart() {
        settle();
        auto* dock = qobject_cast<DockLayoutStore*>(view->rootObject()->property("dockStore").value<QObject*>());
        dock->dispatch({{"type", "reveal"}, {"panelId", "markers"}});  // false when the layout already shows it
        settle();
        auto* rows = item("markerRows");
        QVERIFY(rows);
        QVERIFY(!rows->isVisible());
        QVERIFY(!item("markerExport")->property("enabled").toBool());
    }
    void csvExportWritesTheReviewNotes() {
        model.replaceMarkers({marker("a", 2000, "Hero, \"close-up\"", {{"note", "Line one\nLine two"}, {"author", "Ana"}, {"durationMs", 1000}, {"color", "#E5484D"}})});
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const auto path = dir.filePath("markers.csv");
        QCOMPARE(session()->saveCsv(model.markers(), model.fps(), QUrl::fromLocalFile(path)), QString());
        QFile file(path);
        QVERIFY(file.open(QIODevice::ReadOnly));
        QCOMPARE(QString::fromUtf8(file.readAll()),
                 QString("\"Time\",\"Duration\",\"Name\",\"Notes\",\"Author\",\"Colour\"\r\n"
                         "\"00:00:02:00\",\"00:00:01:00\",\"Hero, \"\"close-up\"\"\",\"Line one\nLine two\",\"Ana\",\"Red\"\r\n"));
        QVERIFY(!session()->saveCsv(model.markers(), model.fps(), QUrl("https://example.com/markers.csv")).isEmpty());
        QVERIFY(!session()->saveCsv(model.markers(), model.fps(), QUrl::fromLocalFile(dir.filePath("missing/markers.csv"))).isEmpty());
    }
    void thePremierePresetBindsTheKeysAndOthersLeaveThemFree() {
        gestures()->setKeyboardPreset("premiere");
        QCOMPARE(gestures()->shortcutFor("addMarkerInOut"), QString("Ctrl+M"));
        QVERIFY(gestures()->shortcutFor("addRangeMarker").contains("M"));
        // Ctrl+Shift+M stays Previous Marker, as in Premiere.
        QCOMPARE(gestures()->shortcutFor("prevMarker"), QString("Ctrl+Shift+M"));
        gestures()->setKeyboardPreset("fcp");
        QVERIFY(gestures()->shortcutFor("addMarkerInOut").isEmpty());
        QVERIFY(gestures()->shortcutFor("addRangeMarker").isEmpty());
    }
    void theNewFieldsAreInTheDocumentAudit() {
        seed();
        const auto doc = QJsonDocument::fromJson(model.documentJson()).object();
        QCOMPARE(doc.value("markers").toArray().size(), 3);
        const auto audit = nt::server::auditTimelineFields(doc);
        const auto bytes = QJsonDocument(audit).toJson(QJsonDocument::Compact);
        QVERIFY2(!bytes.contains("\"unknown\""), bytes.constData());
        // The audit does flag a field the server schema does not know.
        auto bad = doc;
        auto markers = bad.value("markers").toArray();
        auto first = markers[0].toObject();
        first.insert("chapter", true);
        markers[0] = first;
        bad.insert("markers", markers);
        QVERIFY(QJsonDocument(nt::server::auditTimelineFields(bad)).toJson(QJsonDocument::Compact).contains("\"unknown\""));
    }

    // A block runs from its marker to its duration, else to the next marker, else to the sequence end.
    void markerBlocksFollowTheExtentRule() {
        openMusic({marker("a", 1000, "Intro"), marker("b", 4000, "Verse", {{"durationMs", 1500}, {"color", "#E5484D"}}),
                   marker("c", 7000, "")});
        QCOMPARE(blocks().size(), 3);
        const double msPerPx = gestures()->viewState()->msPerPx();
        const auto extent = [&](const char* id) { return std::pair{block(id)->property("startMs").toDouble(), block(id)->property("endMs").toDouble()}; };
        QCOMPARE(extent("a"), (std::pair{1000.0, 4000.0}));
        QCOMPARE(extent("b"), (std::pair{4000.0, 5500.0}));
        QCOMPARE(extent("c"), (std::pair{7000.0, 12000.0}));
        QCOMPARE(block("a")->x(), 1000 / msPerPx);
        QCOMPARE(block("a")->width(), 3000 / msPerPx - 1);  // one border of gap before the next block
        QCOMPARE(block("a")->property("label").toString(), QStringLiteral("Intro"));
        QCOMPARE(block("c")->property("label").toString(), QStringLiteral("Marker"));
        QCOMPARE(block("b")->property("blockColor").value<QColor>(), QColor("#E5484D"));
        // The lane scrolls with the track lanes.
        const double before = block("a")->mapToScene(QPointF(0, 0)).x();
        gestures()->viewState()->setScrollLeftPx(50);
        gestures()->viewState()->flush();
        settle();
        QCOMPARE(block("a")->mapToScene(QPointF(0, 0)).x(), before - 50);
    }
    void thePlusButtonAddsAMarkerAtThePlayhead() {
        openMusic({});
        clock.seek(2500);
        const int base = model.undoStack()->count();
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::NoModifier, center(item("markerAddButton")));
        QCOMPARE(model.markersJson().size(), 1);
        QCOMPARE(model.markersJson().at(0).toObject().value("timeMs").toDouble(), 2500.0);
        QCOMPARE(model.undoStack()->count(), base + 1);
        QTRY_COMPARE(blocks().size(), 1);
    }
    void theMarkerRowIsHiddenOutsideTheMusicWorkspace() {
        // The video fixture shows the Editing layout.
        QCOMPARE(dockStore()->workspace(), QStringLiteral("Editing"));
        QVERIFY(!item("markerLane")->isVisible());
        QCOMPARE(item("markerLane")->implicitHeight(), 0.0);
        QCOMPARE(blocks().size(), 0);
        // The Music layout shows it, and the Editing layout takes it back.
        openMusic({marker("a", 1000, "Intro")});
        QVERIFY(item("markerLane")->isVisible());
        dockStore()->switchWorkspace(int(dockStore()->workspaces().indexOf("Editing")));
        QTRY_VERIFY(!item("markerLane")->isVisible());
        QCOMPARE(item("markerLane")->implicitHeight(), 0.0);
    }
    void theTrackRowsMoveDownByTheRowHeight() {
        openMusic({marker("a", 1000, "Intro")});
        const double rowHeight = item("markerLane")->implicitHeight();
        QVERIFY(rowHeight > 0);
        const auto rowsY = [&] { return item("headerColumn")->mapToScene(QPointF(0, 0)).y(); };
        const auto lanesY = [&] { return item("lanesViewport")->mapToScene(QPointF(0, 0)).y(); };
        const double rulerBottom = item("tracksSectionHeader")->mapToScene(QPointF(0, item("tracksSectionHeader")->height())).y();
        QCOMPARE(rowsY(), rulerBottom + rowHeight);
        QCOMPARE(lanesY(), rulerBottom + rowHeight);
        QCOMPARE(item("markerLane")->mapToScene(QPointF(0, 0)).y(), rulerBottom);
        // The Music toolbar has its own zoom and height sliders, so the region's copies hide.
        QVERIFY(!item("timelineZoomControls")->isVisible());
        QVERIFY(!item("trackHeightSlider")->isVisible());
        dockStore()->switchWorkspace(int(dockStore()->workspaces().indexOf("Editing")));
        QTRY_VERIFY(item("timelineZoomControls")->isVisible());
        QVERIFY(item("trackHeightSlider")->isVisible());
        QTRY_COMPARE(item("tracksRegion")->property("markerRowHeight").toDouble(), 0.0);
        // The Editing layout docks the timeline elsewhere, so measure from its own ruler.
        const double editingRulerBottom = item("tracksSectionHeader")->mapToScene(QPointF(0, item("tracksSectionHeader")->height())).y();
        QCOMPARE(rowsY(), editingRulerBottom);
        QCOMPARE(lanesY(), editingRulerBottom);
    }
    void clickSeeksDoubleClickEditsAndDragMovesInOneUndoStep() {
        openMusic({marker("a", 1000, "Intro"), marker("b", 4000, "Verse")});
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::NoModifier, blockCenter("b"));
        QCOMPARE(session()->selectedIds(), QStringList{"b"});
        QCOMPARE(clock.time(), 4000.0);
        QTest::mouseDClick(view.get(), Qt::LeftButton, Qt::NoModifier, blockCenter("a"));
        QVERIFY(item("markerEditHost")->property("editDialog").value<QObject*>()->property("visible").toBool());
        item("markerEditHost")->property("editDialog").value<QObject*>()->setProperty("visible", false);
        settle();
        // Alt bypasses the snap, so the move lands where the pointer lands (1000 ms = 100 px).
        const int base = model.undoStack()->count();
        const QPoint from = blockCenter("b");
        QTest::mousePress(view.get(), Qt::LeftButton, Qt::AltModifier, from);
        QTest::mouseMove(view.get(), from + QPoint(50, 0), 20);
        QTest::mouseMove(view.get(), from + QPoint(100, 0), 20);
        QTest::mouseRelease(view.get(), Qt::LeftButton, Qt::AltModifier, from + QPoint(100, 0));
        settle();
        QCOMPARE(markerById("b").value("timeMs").toDouble(), 5000.0);
        QCOMPARE(model.undoStack()->count(), base + 1);
        model.undoStack()->undo();
        QCOMPARE(markerById("b").value("timeMs").toDouble(), 4000.0);
        // A drag that snaps lands on a beat line (500 ms at 120 BPM).
        const QPoint start = blockCenter("b");
        QTest::mousePress(view.get(), Qt::LeftButton, Qt::NoModifier, start);
        QTest::mouseMove(view.get(), start + QPoint(30, 0), 20);
        QTest::mouseMove(view.get(), start + QPoint(37, 0), 20);
        QTest::mouseRelease(view.get(), Qt::LeftButton, Qt::NoModifier, start + QPoint(37, 0));
        settle();
        QCOMPARE(markerById("b").value("timeMs").toDouble(), 4500.0);
    }
};
QTEST_MAIN(TestMarkers)
#include "tst_markers.moc"
