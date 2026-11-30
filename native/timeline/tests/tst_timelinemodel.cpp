// TimelineModel change notification costs: which edits reset the track rows,
// bump the takes revision or mark every clip changed.
#include "model/TimelineJson.h"
#include "model/DocumentFields.h"
#include "app/EditRegistry.h"
#include "model/DocumentDiff.h"
#include "model/TimelineModel.h"
#include "midi/MidiNotes.h"
#include "midi/PianoRollController.h"
#include "music/MusicPanelModel.h"
#include "motion/gesture/ClipDelta.h"
#include "model/SnapshotJsonCache.h"
#include "model/DocumentJsonView.h"
#include "model/DocumentEdit.h"
#include "HeapProbe.h"
#include <QAbstractItemModelTester>

#include <QJsonArray>
#include <QJsonDocument>
#include <QFile>
#include <QDir>
#include <QFileInfo>
#include <QJSEngine>
#include <QJsonObject>
#include <QSignalSpy>
#include <QtTest>

#include <future>
#include <stop_token>
#include <thread>

namespace {

// The clip's notes as the JSON array that the range helper compares.
QJsonArray notesJson(const nt::Clip& clip) {  // json-boundary: the expected-range helper takes JSON notes
    QJsonArray out;
    if (const auto& notes = clip.node.get().notes) {
        for (const auto& note : *notes) { out.append(note.toJson()); }
    }
    return out;
}

QJsonObject document() {
    QJsonArray tracks;
    QJsonArray clips;
    for (int t = 0; t < 2; ++t) {
        const QString track = QStringLiteral("track-%1").arg(t);
        tracks.append(QJsonObject{{"id", track}, {"name", track}, {"type", "video"}, {"index", t}});
        for (int c = 0; c < 3; ++c) {
            clips.append(QJsonObject{{"id", QStringLiteral("clip-%1-%2").arg(t).arg(c)}, {"trackId", track},
                                     {"mediaType", "video"}, {"sourceType", "imported"}, {"status", "generated"}, {"versions", QJsonArray{}},
                                     {"startMs", c * 1000}, {"durationMs", 1000},
                                     {"currentAssetId", QStringLiteral("asset-%1-%2").arg(t).arg(c)}});
        }
    }
    return QJsonObject{{"id", "seq"}, {"name", "seq"}, {"fps", 30}, {"width", 1920}, {"height", 1080},
                       {"tracks", tracks}, {"clips", clips}, {"markers", QJsonArray{}}};
}

QHash<QString, QJsonObject> noteFixtures() {
    return {
            {"midi.moveNotes", {{"notes", QJsonArray{QJsonObject{{"id", "n"}, {"startTick", 120}, {"pitch", 64}}}}}},
            {"midi.resizeNotes", {{"notes", QJsonArray{QJsonObject{{"id", "n"}, {"durationTick", 120}}}}}},
            {"midi.setNoteVelocities", {{"notes", QJsonArray{QJsonObject{{"id", "n"}, {"velocity", 42}}}}}},
            {"midi.addNotes", {{"notes", QJsonArray{QJsonObject{{"id", "new"}, {"pitch", 62}, {"velocity", 80}, {"startTick", 960}, {"durationTick", 240}}}}}},
            {"midi.patchNotes", {{"notes", QJsonArray{QJsonObject{{"id", "n"}, {"pitch", 61}, {"startTick", 60}, {"durationTick", 480}, {"velocity", 90}}}},
                {"addedNotes", QJsonArray{QJsonObject{{"id", "right"}, {"pitch", 61}, {"startTick", 540}, {"durationTick", 240}, {"velocity", 90}}}}}},
            {"midi.removeNotes", {{"noteIds", QJsonArray{"n"}}}}
    };
}

void load(TimelineModel& model) {
    auto parsed = nt::parseTimeline(document());
    if (!parsed.timeline) { QFAIL("Fixture must parse"); }
    model.setTimeline(std::move(*parsed.timeline));
}

}  // namespace

class TestTimelineModel : public QObject {
    Q_OBJECT
private slots:
    // Threads (typed-document.md test plan, D8, R10): a worker encodes a
    // captured root in a loop while this thread edits, undoes and redoes.
    // The ThreadSanitizer build runs this test with no report.
    void workerEncodesACapturedRootDuringEdits() {
        TimelineModel model;
        load(model);
        const auto captured = model.documentSnapshot();
        const QJsonObject expected = captured->toJson();
        // The worker owns its root pointer and a stop token: no reference to
        // this frame crosses the thread.
        std::jthread worker([root = captured](std::stop_token stop) {
            SnapshotJsonCache cache;
            while (!stop.stop_requested()) {
                const QJsonObject json = root->toJson();
                const QByteArray bytes = cache.serialize(root);
                if (json.isEmpty() || bytes.isEmpty()) { return; }
            }
        });
        for (int i = 0; i < 200; ++i) {
            // A move to the current start is no edit, so its result is not checked.
            model.moveClip(QStringLiteral("clip-0-2"), 2000 + (i % 7) * 10 + 10);
            if (i % 3 == 0) { model.undoStack()->undo(); }
            if (i % 5 == 0) { model.undoStack()->redo(); }
        }
        worker.request_stop();
        worker.join();
        QCOMPARE(captured->toJson(), expected);
    }

    // The same, with a root that the model and the history dropped while the
    // worker holds it. The worker completes, and the last owner frees it.
    void workerKeepsARootTheHistoryDropped() {
        TimelineModel model;
        load(model);
        QVERIFY(model.moveClip(QStringLiteral("clip-0-2"), 2500));
        std::weak_ptr<const nt::schema::Document> watch = model.documentSnapshot();
        const QJsonObject expected = model.documentSnapshot()->toJson();
        std::promise<void> started;
        auto ready = started.get_future();
        std::promise<QJsonObject> encoded;
        auto result = encoded.get_future();
        std::jthread worker([root = model.documentSnapshot(), started = std::move(started),
                             encoded = std::move(encoded)](std::stop_token stop) mutable {
            started.set_value();
            QJsonObject json;
            for (int i = 0; i < 50 && !stop.stop_requested(); ++i) { json = root->toJson(); }
            encoded.set_value(json);
        });
        ready.wait();
        model.undoStack()->clear();
        load(model);  // a new document: the model no longer holds the root
        QCOMPARE(result.get(), expected);
        worker.join();
        QVERIFY(watch.expired());
    }

    void savedClipsHaveRequiredFields_data() {
        QTest::addColumn<QString>("status");
        QTest::newRow("legacy-missing") << QString();
        QTest::newRow("legacy-ready") << QStringLiteral("ready");
        QTest::newRow("preserve-queued") << QStringLiteral("queued");
    }
    void savedClipsHaveRequiredFields() {
        QFETCH(QString, status);
        auto raw = document();
        auto clips = raw.value("clips").toArray();
        auto clip = clips.first().toObject();
        clip.insert("mediaType", "midi");
        clip.remove("sourceType");
        clip.remove("status");
        clip.remove("versions");
        if (!status.isEmpty()) { clip.insert("status", status); }
        clips[0] = clip;
        raw.insert("clips", clips);
        auto parsed = nt::parseTimeline(raw);
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(std::move(*parsed.timeline));
        const auto verify = [&] {
            const auto saved = QJsonDocument::fromJson(model.documentJson()).object();
            for (const auto& value : saved.value("clips").toArray()) {
                const auto c = value.toObject();
                QVERIFY(c.value("sourceType") == "imported" || c.value("sourceType") == "generated");
                QVERIFY(QStringList({"draft", "queued", "generating", "generated", "stale", "failed", "locked", "missing"})
                            .contains(c.value("status").toString()));
                QVERIFY(c.value("versions").isArray());
            }
            const auto first = saved.value("clips").toArray().first().toObject();
            QCOMPARE(first.value("status").toString(), status == "queued" ? status : QStringLiteral("generated"));
        };
        verify();
        clip.insert("name", "Edited legacy clip");
        clips[0] = clip;
        QVERIFY(model.replaceClips(clips));
        verify();
    }
    void createdMidiClipHasRequiredFields() {
        auto raw = document();
        auto tracks = raw.value("tracks").toArray();
        tracks.append(QJsonObject{{"id", "midi"}, {"type", "midi"}, {"name", "MIDI"}});
        raw.insert("tracks", tracks);
        auto parsed = nt::parseTimeline(raw);
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(std::move(*parsed.timeline));
        QVERIFY(model.applyEdit("music.createMidiClip", {{"trackId", "midi"}, {"startMs", 0}, {"durationMs", 1000}}));
        const auto clip = QJsonDocument::fromJson(model.documentJson()).object().value("clips").toArray().last().toObject();
        QCOMPARE(clip.value("sourceType").toString(), QStringLiteral("generated"));
        QCOMPARE(clip.value("status").toString(), QStringLiteral("generated"));
        QVERIFY(clip.value("versions").isArray());
    }
    void settlementValidationParsesAreMeasured() {
        TimelineModel model;
        load(model);
        const auto token = model.applyEdit("Rename", {}, [](QJsonObject raw, const QJsonObject&) {
            raw.insert("name", "Renamed");
            return raw;
        });
        QVERIFY(token);
        struct Parses final : TimelineModel::MeasurementObserver {
            mutable int count = 0;
            void phase(const char* name, bool begin) const noexcept override {
                if (begin && QByteArrayView(name) == "parse") { ++count; }
            }
            void crossing(const char*, const QJsonValue&) const noexcept override {}
        };
        const auto parses = std::make_shared<Parses>();
        QVERIFY(model.setMeasurementObserver(parses));
        QVERIFY(model.settleCommand(token, model.documentObject()));  // json-boundary: whole-document JSON equals the expected JSON
        QCOMPARE(parses->count, 1);
        model.undoStack()->undo();
        parses->count = 0;
        QVERIFY(model.settleCommand(token, model.documentObject()));  // json-boundary: whole-document JSON equals the expected JSON
        QCOMPARE(parses->count, 1);
    }
    void manifestKeepsCameraProperties() {
        QFile file(QDir(QFileInfo(QString::fromUtf8(__FILE__)).absolutePath()).filePath("../resources/chat/tool-manifest.json"));
        QVERIFY(file.open(QIODevice::ReadOnly));
        const auto text = file.readAll();
        for (const auto* property : {"cameraPosX", "cameraPosY", "cameraPosZ", "cameraTargetX", "cameraTargetY", "cameraTargetZ", "cameraRoll"}) {
            QVERIFY2(text.contains(property), property);
        }
    }
    void keyedNotifiersReachOnlyTheirKey() {
        TimelineModel model;
        const auto parsed = nt::parseTimeline(document());
        QVERIFY(parsed.timeline);
        model.setTimeline(*parsed.timeline);
        QSignalSpy clip(model.clipNotifier("clip-0-0"), &ChangeKeyNotifier::changed);
        QSignalSpy otherClip(model.clipNotifier("clip-1-0"), &ChangeKeyNotifier::changed);
        QSignalSpy track(model.trackNotifier("track-0"), &ChangeKeyNotifier::changed);
        QSignalSpy trackList(model.trackListNotifier(), &ChangeKeyNotifier::changed);
        QSignalSpy clipPreview(model.clipNotifier("clip-0-0"), &ChangeKeyNotifier::previewed);
        QSignalSpy external(&model, &TimelineModel::externalEdit);
        QCOMPARE(model.clipNotifier("clip-0-0"), model.clipNotifier("clip-0-0"));
        const auto calls = model.keyedListenerCalls();

        QVERIFY(model.applyEdit("Move", {}, [](const nt::schema::Root& root, const QJsonObject&) {
            return nt::app::EditResult{nt::app::updateClip(root, QStringLiteral("clip-0-0"),
                [](nt::schema::TimelineClip c) { c.startMs = 250; return c; }), {}};
        }));
        QCOMPARE(clip.size(), 1);
        QCOMPARE(otherClip.size(), 0);
        QCOMPARE(track.size(), 0);
        QCOMPARE(trackList.size(), 0);
        QVERIFY(qvariant_cast<ChangeSet>(clip[0][0]).clips.contains("clip-0-0"));
        QCOMPARE(model.keyedListenerCalls() - calls, 1);
        QCOMPARE(external.size(), 0);  // the editor pushed this edit itself

        QVERIFY(model.applyEdit("Rename track", {}, [](const nt::schema::Root& root, const QJsonObject&) {
            return nt::app::EditResult{nt::app::updateTrack(root, QStringLiteral("track-0"),
                [](nt::schema::TimelineTrack t) { return t.withName(QStringLiteral("renamed")); }), {}};
        }));
        QCOMPARE(track.size(), 1);
        QCOMPARE(trackList.size(), 1);
        QCOMPARE(clip.size(), 1);

        QSignalSpy nameField(model.documentFieldNotifier("name"), &ChangeKeyNotifier::changed);
        QSignalSpy tempoField(model.documentFieldNotifier("tempo"), &ChangeKeyNotifier::changed);
        QVERIFY(model.applyEdit("test.rename", {}, [](QJsonObject doc, const QJsonObject&) { doc.insert("name", "renamed"); return doc; }));
        QCOMPARE(nameField.size(), 1);
        QCOMPARE(tempoField.size(), 0);
        model.undoStack()->undo();
        QCOMPARE(nameField.size(), 2);

        const auto generation = model.externalEditGeneration();
        model.undoStack()->undo();
        QVERIFY(model.externalEditGeneration() > generation);
        QVERIFY(!external.isEmpty());
        QCOMPARE(track.size(), 2);

        auto moved = model.clipObject(*model.findClip("clip-0-0"));  // json-boundary: previewClips takes JSON clips
        moved.insert("startMs", 500);
        QVERIFY(model.previewClips({moved}));
        QCOMPARE(clipPreview.size(), 1);
        QCOMPARE(clip.size(), 1);  // a preview is not a settled edit

        model.setTimeline(*parsed.timeline);
        QCOMPARE(clip.size(), 2);
        QCOMPARE(otherClip.size(), 1);
        QVERIFY(qvariant_cast<ChangeSet>(otherClip[0][0]).fullReplacement);
    }
    // A note edit changes nothing the music panel shows, so the panel does not refresh.
    void musicPanelIgnoresNoteEdits() {
        auto raw = document(); auto clips = raw.value("clips").toArray(); auto clip = clips[0].toObject();
        clip.insert("mediaType", "midi"); clip.insert("notes", QJsonArray{QJsonObject{{"id", "n"}, {"pitch", 60}, {"velocity", 90}, {"startTick", 0}, {"durationTick", 120}}});
        clips[0] = clip; raw.insert("clips", clips);
        TimelineModel model; const auto parsed = nt::parseTimeline(raw); QVERIFY(parsed.timeline); model.setTimeline(*parsed.timeline);
        MusicPanelModel panel;
        panel.setTimeline(&model);
        QSignalSpy refreshed(&panel, &MusicPanelModel::changed);
        QVERIFY(model.applyEdit("midi.moveNotes", {{"clipId", "clip-0-0"}, {"notes", QJsonArray{QJsonObject{{"id", "n"}, {"pitch", 62}}}}}));
        QCOMPARE(refreshed.size(), 0);
        QVERIFY(model.applyEdit("Move", {}, [](const nt::schema::Root& root, const QJsonObject&) {
            return nt::app::EditResult{nt::app::updateClip(root, QStringLiteral("clip-0-0"),
                [](nt::schema::TimelineClip c) { c.startMs = 500; return c; }), {}};
        }));
        QCOMPARE(refreshed.size(), 1);
    }
    void notePatchDoesNotPolluteNextChange() {
        auto raw = document(); auto clips = raw.value("clips").toArray(); auto clip = clips[0].toObject();
        clip.insert("mediaType", "midi"); clip.insert("notes", QJsonArray{QJsonObject{{"id", "n"}, {"pitch", 60}, {"velocity", 90}, {"startTick", 0}, {"durationTick", 120}}});
        clips[0] = clip; raw.insert("clips", clips);
        TimelineModel model; const auto parsed = nt::parseTimeline(raw); QVERIFY(parsed.timeline); model.setTimeline(*parsed.timeline);
        QVERIFY(model.applyEdit("midi.moveNotes", {{"clipId", "clip-0-0"}, {"notes", QJsonArray{QJsonObject{{"id", "n"}, {"pitch", 62}}}}}));
        QSignalSpy changed(&model, &TimelineModel::changed);
        QVERIFY(model.applyEdit("test.rename", {}, [](QJsonObject raw, const QJsonObject&) { raw.insert("name", "renamed"); return raw; }));
        QCOMPARE(changed.size(), 1);
        const auto delta = qvariant_cast<ChangeSet>(changed[0][0]);
        QVERIFY(delta.clips.isEmpty());
        QVERIFY(delta.documentFields.contains("name"));
    }
    void reviewGroupRowsAndReplacement() {
        auto raw = document();
        auto clips = raw.value("clips").toArray();
        auto clip = clips[0].toObject();
        const QJsonObject a{{"id", "a"}, {"pitch", 60}, {"velocity", 90}, {"startTick", 0}, {"durationTick", 120}};
        auto b = a; b.insert("id", "b"); b.insert("pitch", 64);
        clip.insert("mediaType", "midi"); clip.insert("notes", QJsonArray{a, b});
        clips[0] = clip; raw.insert("clips", clips);
        TimelineModel model;
        const auto parsed = nt::parseTimeline(raw); QVERIFY(parsed.timeline);
        model.setTimeline(*parsed.timeline);
        PianoRollController controller; controller.setTimeline(&model); controller.setClipId("clip-0-0");
        QCOMPARE(controller.previewNote("missing").pitch, -1);
        QVERIFY(controller.beginNoteDrag({"a", "b"}, "move"));
        controller.updateNoteDrag(0, 2, 1, {60, 62, 64, 65});
        QCOMPARE(controller.previewNote("a").pitch, 62);
        QCOMPARE(controller.previewNote("b").pitch, 65);
        controller.cancelNoteDrag();
        QVERIFY(controller.patchNotes(QJsonArray{b, a}.toVariantList()));
        QCOMPARE(model.findSchemaClip("clip-0-0")->notes->front().id, QString("b"));
        auto fresh = a; fresh.remove("id");
        QVERIFY(controller.patchNotes(QJsonArray{fresh}.toVariantList()));
        QVERIFY(!model.findSchemaClip("clip-0-0")->notes->front().id.isEmpty());
    }
    void reviewReadOnlyBeforeCommand() {
        auto raw = document(); auto clips = raw.value("clips").toArray(); auto clip = clips[0].toObject();
        clip.insert("mediaType", "midi"); clip.insert("notes", QJsonArray{QJsonObject{{"id", "n"}, {"pitch", 60}, {"velocity", 90}, {"startTick", 0}, {"durationTick", 120}}});
        clips[0] = clip; raw.insert("clips", clips);
        TimelineModel model; const auto parsed = nt::parseTimeline(raw); QVERIFY(parsed.timeline); model.setTimeline(*parsed.timeline);
        connect(&model, &TimelineModel::beforeCommand, &model, [&model] { model.setReadOnly(true); });
        QVERIFY(!model.applyEdit("midi.moveNotes", {{"clipId", "clip-0-0"}, {"notes", QJsonArray{QJsonObject{{"id", "n"}, {"pitch", 62}}}}}));
        QCOMPARE(model.documentObject(), raw);  // json-boundary: whole-document JSON equals the expected JSON
    }
    void largeNotePatchRangesAndCap() {
        auto raw = document();
        auto clips = raw.value("clips").toArray();
        auto clip = clips[0].toObject();
        QJsonArray notes, patches;
        for (int i = 0; i < 4096; ++i) {
            notes.append(QJsonObject{{"id", QString::number(i)}, {"pitch", 60}, {"velocity", 90}, {"startTick", i * 240}, {"durationTick", 120}});
            if (i % 80 == 0 && patches.size() < 50) { patches.append(QJsonObject{{"id", QString::number(i)}, {"startTick", i * 240 + 1}}); }
        }
        clip.insert("mediaType", "midi"); clip.insert("notes", notes); clips[0] = clip; raw.insert("clips", clips);
        const auto parsed = nt::parseTimeline(raw);
        if (!parsed.timeline) { QFAIL("Fixture must parse"); }
        TimelineModel model;
        model.setTimeline(*parsed.timeline);
        model.trackClipIndices("track-0");
        const auto visits = model.trackIndexVisits();
        QSignalSpy changed(&model, &TimelineModel::changed);
        QVERIFY(model.applyEdit("midi.moveNotes", {{"clipId", "clip-0-0"}, {"notes", patches}}));
        model.trackClipIndices("track-0");
        QCOMPARE(model.trackIndexVisits(), visits);
        const auto ranges = qvariant_cast<ChangeSet>(changed.first().first()).noteRanges.value("clip-0-0");
        QCOMPARE(ranges.size(), 50);
        for (qsizetype i = 0; i < ranges.size(); ++i) { QCOMPARE(ranges[i], qMakePair(i * 80, i * 80)); }
        const auto before = model.documentJson();
        QVERIFY(!model.applyEdit("midi.addNotes", {{"clipId", "clip-0-0"}, {"notes", QJsonArray{QJsonObject{{"id", "over-cap"}, {"pitch", 60}, {"velocity", 90}, {"startTick", 0}, {"durationTick", 120}}}}}));
        QCOMPARE(model.documentJson(), before);
        PianoRollController controller;
        controller.setTimeline(&model); controller.setClipId("clip-0-0");
        QStringList ids;
        for (int i = 0; i < 4096; ++i) { ids.append(QString::number(i)); }
        QVERIFY(controller.beginNoteDrag(ids, "move"));
        controller.updateNoteDrag(120, 0);
        QVERIFY(controller.commitNoteDrag(true));
        QCOMPARE(model.findSchemaClip("clip-0-0")->notes->size(), std::size_t{4096});
    }

    void noteDragIsTransientAndCommitsOnce() {
        auto raw = document();
        auto clips = raw.value("clips").toArray();
        auto clip = clips[0].toObject();
        clip.insert("mediaType", "midi");
        clip.insert("generatedMatte", QJsonObject{{"assetId", "matte"}});
        clip.insert("notes", QJsonArray{QJsonObject{{"id", "n"}, {"pitch", 60}, {"velocity", 90}, {"startTick", 0}, {"durationTick", 480}}});
        clips[0] = clip;
        raw.insert("clips", clips);
        const auto parsed = nt::parseTimeline(raw);
        if (!parsed.timeline) { QFAIL("Fixture must parse"); }
        TimelineModel model;
        model.setTimeline(*parsed.timeline);
        PianoRollController controller;
        controller.setTimeline(&model);
        controller.setClipId("clip-0-0");
        const auto* originalClip = model.findSchemaClip("clip-0-0");
        const auto original = originalClip->notes;
        QSignalSpy patches(&controller, &PianoRollController::notesPatched);
        QSignalSpy resets(&controller, &PianoRollController::notesReset);
        QVERIFY(controller.beginNoteDrag({"n"}, "move"));
        for (int i = 0; i < 90; ++i) { controller.updateNoteDrag(i * 10, 2); }
        QCOMPARE(model.documentObject(), raw);  // json-boundary: whole-document JSON equals the expected JSON
        QCOMPARE(model.undoStack()->count(), 0);
        QCOMPARE(controller.previewNote("n").startTick, 890.0);
        QCOMPARE(controller.previewNote("n").pitch, 62);
        QVERIFY(controller.commitNoteDrag());
        QCOMPARE(model.undoStack()->count(), 1);
        QCOMPARE(patches.size(), 1);
        QCOMPARE(resets.size(), 0);
        QVERIFY(!controller.noteDragActive());
        QCOMPARE(model.findSchemaClip("clip-0-0")->notes->front().startTick, 890.0);
        QCOMPARE(original->front().startTick, 0.0);
        model.registerMatteMedia("matte", "/resolved/matte.png");
        QCOMPARE(model.findClip("clip-0-0")->generatedMattePath, std::string("/resolved/matte.png"));
        model.undoStack()->undo();
        QCOMPARE(model.findClip("clip-0-0")->generatedMattePath, std::string("/resolved/matte.png"));
        QCOMPARE(model.findSchemaClip("clip-0-0"), originalClip);
        QCOMPARE(model.findSchemaClip("clip-0-0")->notes, original);
        QCOMPARE(model.documentObject(), raw);  // json-boundary: whole-document JSON equals the expected JSON
        model.undoStack()->redo();
        QVERIFY(controller.beginNoteDrag({"n"}, "resize"));
        controller.updateNoteDrag(-1000, 0, 120);
        QCOMPARE(controller.previewNote("n").durationTick, 120.0);
        controller.cancelNoteDrag();
        QCOMPARE(model.undoStack()->count(), 1);
        QVERIFY(controller.beginNoteDrag({"n"}, "velocity"));
        controller.updateNoteDrag(100, 0);
        QCOMPARE(controller.previewNote("n").velocity, 127);
        model.setReadOnly(true);
        QVERIFY(!controller.noteDragActive());
        model.setReadOnly(false);
        QVERIFY(controller.beginNoteDrag({"n"}, "duplicate"));
        const auto duplicate = controller.noteDragIds().first();
        QVERIFY(duplicate != "n");
        QCOMPARE(controller.noteDragRow(duplicate), 0);
        controller.updateNoteDrag(120, 1);
        QVERIFY(controller.commitNoteDrag());
        const auto& duplicated = *model.findSchemaClip("clip-0-0")->notes;
        QCOMPARE(duplicated.size(), std::size_t{2});
        QCOMPARE(duplicated[0].id, QString("n"));
        QCOMPARE(duplicated[1].id, duplicate);
        QCOMPARE(duplicated[1].startTick, 1010.0);
        QCOMPARE(duplicated[1].pitch, 63);
        model.undoStack()->undo();
        QCOMPARE(model.findSchemaClip("clip-0-0")->notes->size(), std::size_t{1});
    }

    void typedNoteHistoryEmitsBeforeCommand() {
        auto raw = document(); auto clips = raw.value("clips").toArray(); auto clip = clips[0].toObject();
        clip.insert("mediaType", "midi");
        clip.insert("notes", QJsonArray{QJsonObject{{"id", "n"}, {"pitch", 60}, {"velocity", 90}, {"startTick", 0}, {"durationTick", 120}}});
        clips[0] = clip; raw.insert("clips", clips);
        TimelineModel model; const auto parsed = nt::parseTimeline(raw); QVERIFY(parsed.timeline); model.setTimeline(*parsed.timeline);
        QVERIFY(model.applyEdit("midi.moveNotes", {{"clipId", "clip-0-0"}, {"notes", QJsonArray{QJsonObject{{"id", "n"}, {"pitch", 62}}}}}));
        QSignalSpy before(&model, &TimelineModel::beforeCommand);
        QList<int> pitches;
        connect(&model, &TimelineModel::beforeCommand, &model, [&] { pitches.append(model.findSchemaClip("clip-0-0")->notes->front().pitch); });
        model.undoStack()->undo();
        QCOMPARE(before.size(), 1);
        QCOMPARE(model.findSchemaClip("clip-0-0")->notes->front().pitch, 60);
        model.undoStack()->redo();
        QCOMPARE(before.size(), 2);
        QCOMPARE(pitches, QList<int>({62, 60}));
    }

    void typedNotePatchParity() {
        const QJsonObject first{{"id", "n"}, {"pitch", 60}, {"velocity", 90}, {"startTick", 0}, {"durationTick", 480}};
        auto raw = document();
        auto clips = raw.value("clips").toArray();
        auto clip = clips[0].toObject();
        clip.insert("mediaType", "midi");
        clip.insert("notes", QJsonArray{first});
        clips[0] = clip;
        raw.insert("clips", clips);
        const auto fixtures = noteFixtures();
        QFile manifest(QDir(QFileInfo(QString::fromUtf8(__FILE__)).absolutePath()).filePath("../resources/chat/tool-manifest.json"));
        QVERIFY(manifest.open(QIODevice::ReadOnly));
        QSet<QString> headlessNames;
        for (const auto& entry : QJsonDocument::fromJson(manifest.readAll()).array()) {
            const auto tool = entry.toObject();
            if (tool.value("name") != "ui_timeline_set_notes") { continue; }
            const auto patch = tool.value("parameters").toObject().value("properties").toObject().value("patch").toObject();
            for (const auto& branch : patch.value("oneOf").toArray()) {
                headlessNames.insert(branch.toObject().value("properties").toObject().value("edit").toObject().value("const").toString());
            }
        }
        QCOMPARE(headlessNames.size(), fixtures.size());
        for (auto it = fixtures.cbegin(); it != fixtures.cend(); ++it) { QVERIFY2(headlessNames.contains(it.key()), qPrintable(it.key())); }
        int inspected = 0;
        for (auto it = fixtures.cbegin(); it != fixtures.cend(); ++it) {
            const auto registered = nt::app::findEdit(it.key());
            QVERIFY2(registered && registered.isTyped(), qPrintable(it.key()));
            ++inspected;
            auto payload = it.value();
            payload.insert("clipId", "clip-0-0");
            const auto parsed = nt::parseTimeline(raw);
            if (!parsed.timeline) { QFAIL("Fixture must parse"); }
            const auto rootBefore = std::make_shared<const nt::schema::Document>(nt::app::parseAndNormalizeDocument(raw));
            const auto result = registered(rootBefore, payload);
            QVERIFY(result.root);
            const QJsonObject expectedJson = nt::midi::patchClipNotes(it.key(), raw, payload);
            QCOMPARE(result.root->toJson(), expectedJson);
            const auto decoded = std::make_shared<const nt::schema::Document>(nt::app::parseAndNormalizeDocument(expectedJson));
            const auto& actualNotes = *nt::app::findClip(result.root, "clip-0-0")->notes;
            const auto& decodedNotes = *nt::app::findClip(decoded, "clip-0-0")->notes;
            QCOMPARE(actualNotes.size(), decodedNotes.size());
            for (std::size_t n = 0; n < actualNotes.size(); ++n) {
                QCOMPARE(actualNotes[n], decodedNotes[n]);
            }
            const auto diffChanges = nt::app::diff(rootBefore, result.root);
            QVERIFY(diffChanges.noteClipIds.contains("clip-0-0"));
            TimelineModel model, json;
            model.setTimeline(*parsed.timeline);
            json.setTimeline(*parsed.timeline);
            QSignalSpy typedChanges(&model, &TimelineModel::changed);
            QSignalSpy jsonChanges(&json, &TimelineModel::changed);
            const nt::app::Edit jsonOracle([name = it.key()](QJsonObject docRaw, const QJsonObject& p) {
                return nt::midi::patchClipNotes(name, std::move(docRaw), p);
            });
            QVERIFY(model.applyEdit(it.key(), payload));
            QVERIFY(json.applyEdit(it.key(), payload, jsonOracle));
            QCOMPARE(model.documentJson(), json.documentJson());
            QCOMPARE(typedChanges.size(), 1);
            QCOMPARE(jsonChanges.size(), 1);
            const auto delta = qvariant_cast<ChangeSet>(typedChanges[0][0]);
            const auto jsonDelta = qvariant_cast<ChangeSet>(jsonChanges[0][0]);
            QCOMPARE(delta.clips, jsonDelta.clips);
            QCOMPARE(delta.documentFields, jsonDelta.documentFields);
            QCOMPARE(delta.noteClipIds, jsonDelta.noteClipIds);
            QCOMPARE(delta.noteRanges, jsonDelta.noteRanges);
            QCOMPARE(delta.noteRanges, diffChanges.noteRanges);
            model.undoStack()->undo();
            QCOMPARE(model.documentObject(), raw);  // json-boundary: whole-document JSON equals the expected JSON
            model.undoStack()->redo();
            QCOMPARE(model.documentObject(), expectedJson);  // json-boundary: whole-document JSON equals the expected JSON
            payload = {{"clipId", "clip-0-0"}, {"notes", QJsonArray{QJsonObject{{"id", "missing"}, {"velocity", 42}}}}};
            if (it.key() != "midi.addNotes") { QVERIFY(!model.applyEdit(it.key(), payload)); }
            model.setReadOnly(true);
            QVERIFY(!model.applyEdit(it.key(), it.value()));
        }
        QCOMPARE(inspected, fixtures.size());
    }

    // Astra F2: a read of one row evicts the entry of the box that an edit
    // superseded, so move, read and drop-history cycles reach a plateau.
    void jsonViewEvictsSupersededRows() {
        QVERIFY(nt::test::heapProbeAvailable());
        constexpr qsizetype kPayload = 256 * 1024;
        auto json = document();
        auto clips = json.value("clips").toArray();
        auto first = clips[0].toObject();
        first.insert("payload", QString(kPayload, QLatin1Char('p')));
        clips[0] = first;
        json.insert("clips", clips);
        auto root = std::make_shared<const nt::schema::Document>(nt::schema::Document::fromJson(json));
        DocumentJsonView view;
        QVERIFY(!view.clip(root->clips[0]).isEmpty());
        const std::size_t baseline = nt::test::heapBytesInUse();
        for (int i = 0; i < 200; ++i) {
            root = nt::app::updateClipAt(root, 0, [i](nt::schema::TimelineClip clip) { return clip.withStartMs(10.0 * (i + 1)); });
            QCOMPARE(view.clip(root->clips[0]).value("startMs").toDouble(), 10.0 * (i + 1));
        }
        QCOMPARE(view.cachedRows(), qsizetype(1));
        const qint64 grown = qint64(nt::test::heapBytesInUse()) - qint64(baseline);
        QVERIFY2(grown < 8 * kPayload, qPrintable(QStringLiteral("grew %1 bytes").arg(grown)));
    }

    // Astra F3: a collection that a root omits or a filter skips keeps no
    // cached bytes, and a later root encodes the same bytes as toJson.
    void snapshotCacheDropsSkippedCollections() {
        QVERIFY(nt::test::heapProbeAvailable());
        constexpr qsizetype kPayload = 16 * 1024 * 1024;
        const auto expected = [](const nt::schema::Root& value) {
            return QJsonDocument(value->toJson()).toJson(QJsonDocument::Compact);
        };
        auto json = document();
        auto clips = json.value("clips").toArray();
        auto first = clips[0].toObject();
        first.insert("payload", QString(kPayload, QLatin1Char('p')));
        clips[0] = first;
        json.insert("clips", clips);
        SnapshotJsonCache cache;
        const std::size_t baseline = nt::test::heapBytesInUse();
        {
            const auto populated = std::make_shared<const nt::schema::Document>(nt::schema::Document::fromJson(json));
            QCOMPARE(cache.serialize(populated), expected(populated));
            QCOMPARE(cache.cachedRows(), qsizetype(8));
        }
        // A filter that skips the clips.
        const auto plain = std::make_shared<const nt::schema::Document>(nt::schema::Document::fromJson(document()));
        cache.serialize(plain, [](QStringView key) { return key != u"clips"; });
        QCOMPARE(cache.cachedRows(), qsizetype(2));
        const qint64 kept = qint64(nt::test::heapBytesInUse()) - qint64(baseline);
        QVERIFY2(kept < kPayload / 4, qPrintable(QStringLiteral("kept %1 bytes").arg(kept)));
        // A root that omits the clips.
        auto withoutClips = document();
        withoutClips.remove("clips");
        const auto omitted = std::make_shared<const nt::schema::Document>(nt::schema::Document::fromJson(withoutClips));
        QVERIFY(!omitted->has(nt::schema::Document::Field::Clips));
        QCOMPARE(cache.serialize(omitted), expected(omitted));
        QCOMPARE(cache.cachedRows(), qsizetype(2));
        // Repopulated: the bytes equal the uncached encoding.
        const auto again = std::make_shared<const nt::schema::Document>(nt::schema::Document::fromJson(json));
        QCOMPARE(cache.serialize(again), expected(again));
        QCOMPARE(cache.serialize(again), expected(again));
    }

    // Astra F4: clear() drops every cached root, so a closed document expires.
    void jsonCachesClearReleaseTheirRoot() {
        DocumentJsonView view;
        SnapshotJsonCache cache;
        auto root = std::make_shared<const nt::schema::Document>(nt::schema::Document::fromJson(document()));
        const std::weak_ptr<const nt::schema::Document> weak = root;
        QVERIFY(!view.document(root).isEmpty());
        QVERIFY(!view.clip(root->clips[0]).isEmpty());
        QVERIFY(!cache.serialize(root).isEmpty());
        root.reset();
        QVERIFY(!weak.expired());
        view.clear();
        cache.clear();
        QVERIFY(weak.expired());
        QCOMPARE(view.cachedRows(), qsizetype(0));
        QCOMPARE(cache.cachedRows(), qsizetype(0));
    }

    void a8SnapshotCodecCachesSharedEntities() {
        SnapshotJsonCache cache;
        const auto expected = [](const nt::schema::Root& value) {
            return QJsonDocument(value->toJson()).toJson(QJsonDocument::Compact);
        };
        auto root = std::make_shared<const nt::schema::Document>(nt::schema::Document::fromJson(document()));
        QCOMPARE(cache.serialize(root), expected(root));
        QCOMPARE(cache.encodedEntities(), quint64(8));
        QCOMPARE(cache.serialize(root), expected(root));
        QCOMPARE(cache.encodedEntities(), quint64(8));
        // A path copy of one clip: the cache encodes that clip box only.
        root = nt::app::updateClipAt(root, 5, [](nt::schema::TimelineClip clip) {
            clip.extras.insert("extension", QJsonObject{{"escaped", "quote\"\n"}, {"null", QJsonValue::Null}});
            return clip;
        });
        QCOMPARE(cache.serialize(root), expected(root));
        QCOMPARE(cache.encodedEntities(), quint64(9));
        // An omitted key and an unknown key (D2) keep the bytes of toJson.
        root = nt::app::updateRoot(root, [](nt::schema::Document doc) {
            doc.tracks = {};
            doc.setOmitted(nt::schema::Document::Field::Tracks);
            doc.extras.insert("unknown", QJsonArray{true, QJsonValue::Null, -2.5});
            return doc;
        });
        QCOMPARE(cache.serialize(root), expected(root));
        QVERIFY(!QJsonDocument::fromJson(cache.serialize(root)).object().contains("tracks"));
        // A key filter selects top-level fields, as the cloud draft does.
        const auto filtered = cache.serialize(root, [](QStringView key) { return key != u"name"; });
        auto withoutName = root->toJson();
        withoutName.remove("name");
        QCOMPARE(filtered, QJsonDocument(withoutName).toJson(QJsonDocument::Compact));
    }

    void a8FullSessionHistoryParity() {
        auto raw = document();
        auto clips = raw.value("clips").toArray();
        auto clip = clips[0].toObject();
        clip.insert("mediaType", "midi");
        clip.insert("notes", QJsonArray{QJsonObject{{"id", "n"}, {"pitch", 60}, {"velocity", 90},
            {"startTick", 0}, {"durationTick", 480}}});
        clips[0] = clip;
        raw.insert("clips", clips);
        auto parsed = nt::parseTimeline(raw);
        QVERIFY(parsed.timeline);
        TimelineModel typed, json;
        typed.setTimeline(*parsed.timeline);
        json.setTimeline(*parsed.timeline);
        QSignalSpy typedChanges(&typed, &TimelineModel::changed);
        QSignalSpy jsonChanges(&json, &TimelineModel::changed);
        const auto parity = [&] {
            QCOMPARE(typed.documentObject(), json.documentObject());  // json-boundary: whole-document JSON equals the expected JSON
            QCOMPARE(typed.documentJson(), QJsonDocument(json.documentObject()).toJson(QJsonDocument::Compact));  // json-boundary: whole-document JSON equals the expected JSON
            QCOMPARE(typed.documentJson(), json.documentJson());
            QCOMPARE(typed.undoStack()->index(), json.undoStack()->index());
            QCOMPARE(typed.undoStack()->count(), json.undoStack()->count());
            QCOMPARE(typed.undoRetainedSnapshotClips(), qsizetype{0});
            QCOMPARE(typedChanges.size(), jsonChanges.size());
            for (qsizetype i = 0; i < typedChanges.size(); ++i) {
                const auto a = qvariant_cast<ChangeSet>(typedChanges[i][0]);
                const auto b = qvariant_cast<ChangeSet>(jsonChanges[i][0]);
                QCOMPARE(a.clips, b.clips);
                QCOMPARE(a.tracks, b.tracks);
                QCOMPARE(a.markers, b.markers);
                QCOMPARE(a.documentFields, b.documentFields);
                QCOMPARE(a.noteClipIds, b.noteClipIds);
                QCOMPARE(a.noteRanges, b.noteRanges);
                QCOMPARE(a.clipsStructural, b.clipsStructural);
                QCOMPARE(a.tracksStructural, b.tracksStructural);
                QCOMPARE(a.markersStructural, b.markersStructural);
                QCOMPARE(a.fullReplacement, b.fullReplacement);
            }
            typedChanges.clear();
            jsonChanges.clear();
            const auto decoded = nt::parseTimeline(json.documentObject());  // json-boundary: whole-document JSON equals the expected JSON
            QVERIFY(decoded.timeline);
            for (const auto& c : typed.timeline().clips) {
                const auto* expected = decoded.timeline->findClip(c.id);
                QVERIFY(expected);
                QCOMPARE(typed.clipObject(c), expected->node.get().toJson());  // json-boundary: clip JSON equals the expected JSON
                const auto* sc = typed.findSchemaClip(QString::fromStdString(c.id));
                QVERIFY(sc);
                QCOMPARE(sc->toJson(), expected->node.get().toJson());  // json-boundary: clip JSON equals the expected JSON
            }
        };
        const auto fixtures = noteFixtures();
        QStringList names = fixtures.keys();
        names.sort();
        // A recorded session spans every typed MIDI note patch edit, mixed with legacy
        // commands, redo tails, external changes, settlement and a new branch.
        for (const auto& name : names) {
            const auto registered = nt::app::findEdit(name);
            QVERIFY(registered && registered.isTyped());
            const nt::app::Edit jsonEdit([name](QJsonObject docRaw, const QJsonObject& p) {
                return nt::midi::patchClipNotes(name, std::move(docRaw), p);
            });
            auto payload = fixtures.value(name);
            payload.insert("clipId", "clip-0-0");
            const auto token = typed.applyEdit(name, payload);
            const auto jsonToken = json.applyEdit(name, payload, jsonEdit);
            QVERIFY(token);
            QVERIFY(jsonToken);
            parity();
            typed.undoStack()->undo(); json.undoStack()->undo(); parity();
            // Rebase while a redo tail exists. Preserve an unknown field and an
            // unrelated clip edit in every checkpoint, including the redo tail.
            const auto before = typed.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
            auto external = before;
            external.insert("externalExtension", QJsonObject{{"keep", true}});
            auto externalClips = external.value("clips").toArray();
            auto other = externalClips[1].toObject();
            other.insert("name", "remote name");
            externalClips[1] = other;
            external.insert("clips", externalClips);
            auto loaded = nt::parseTimeline(external);
            QVERIFY(loaded.timeline);
            const auto rebase = [before, external](const QJsonObject& checkpoint) {
                return nt::motion::rebaseDocumentDelta(checkpoint, before, external);
            };
            typed.adoptExternalTimeline(*loaded.timeline, rebase);
            json.adoptExternalTimeline(*loaded.timeline, rebase);
            parity();
            typed.undoStack()->redo(); json.undoStack()->redo(); parity();
            typed.undoStack()->undo(); json.undoStack()->undo(); parity();
            const auto noteBase = typed.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
            auto noteExternal = noteBase;
            auto noteClips = noteExternal.value("clips").toArray();
            auto remoteNotes = noteClips[0].toObject();
            auto notes = remoteNotes.value("notes").toArray();
            notes.prepend(QJsonObject{{"id", "remote"}, {"pitch", 70}, {"velocity", 60}, {"startTick", 30}, {"durationTick", 120}});
            remoteNotes.insert("notes", notes);
            noteClips[0] = remoteNotes;
            noteExternal.insert("clips", noteClips);
            loaded = nt::parseTimeline(noteExternal);
            QVERIFY(loaded.timeline);
            const auto rebaseNotes = [noteBase, noteExternal](const QJsonObject& checkpoint) {
                return nt::motion::rebaseDocumentDelta(checkpoint, noteBase, noteExternal);
            };
            typed.adoptExternalTimeline(*loaded.timeline, rebaseNotes);
            json.adoptExternalTimeline(*loaded.timeline, rebaseNotes);
            parity();
            typed.undoStack()->redo(); json.undoStack()->redo(); parity();
            auto settled = typed.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
            settled.insert("settledExtension", name);
            QVERIFY(typed.settleCommand(token, settled));
            QVERIFY(json.settleCommand(jsonToken, settled));
            parity();
            typed.undoStack()->undo(); json.undoStack()->undo(); parity();
            typed.undoStack()->redo(); json.undoStack()->redo(); parity();
            // Restore a common note fixture through the JSON fallback, retaining
            // the accumulated history rather than resetting between edit names.
            const auto reset = [clip](QJsonObject doc, const QJsonObject&) {
                auto rows = doc.value("clips").toArray(); rows[0] = clip; doc.insert("clips", rows); return doc;
            };
            QVERIFY(typed.applyEdit("session.resetNotes", {}, reset));
            QVERIFY(json.applyEdit("session.resetNotes", {}, reset));
            parity();
        }
        typed.setProjectId("moved-project"); json.setProjectId("moved-project"); parity();
        while (typed.undoStack()->canUndo()) { typed.undoStack()->undo(); json.undoStack()->undo(); parity(); }
        while (typed.undoStack()->canRedo()) { typed.undoStack()->redo(); json.undoStack()->redo(); parity(); }
        typed.undoStack()->undo(); json.undoStack()->undo(); parity();
        const auto branch = [](QJsonObject doc, const QJsonObject&) { doc.insert("name", "new branch"); return doc; };
        QVERIFY(typed.applyEdit("session.branch", {}, branch));
        QVERIFY(json.applyEdit("session.branch", {}, branch));
        parity();
        QVERIFY(!typed.undoStack()->canRedo());
    }

    // Astra F4: close and replacement release the previous root from the JSON caches.
    void closedDocumentRootExpires() {
        TimelineModel model;
        load(model);
        QVERIFY(model.applyEdit("test.rename", {}, [](QJsonObject doc, const QJsonObject&) { doc.insert("name", "edited"); return doc; }));
        model.undoStack()->clear();
        std::weak_ptr<const nt::schema::Document> closed = model.documentSnapshot();
        QVERIFY(!model.documentJson().isEmpty());
        QVERIFY(!model.clipsJson().isEmpty());  // json-boundary: fills the clip JSON cache
        QVERIFY(!model.tracksJson().isEmpty());  // json-boundary: fills the track JSON cache
        model.close();
        QVERIFY(closed.expired());
        load(model);
        std::weak_ptr<const nt::schema::Document> replaced = model.documentSnapshot();
        QVERIFY(!model.documentJson().isEmpty());
        load(model);
        QVERIFY(replaced.expired());
    }
    // Astra F1: a clip that the history rebase adds to every endpoint is held once.
    void historyRebaseSharesAnAddedClip() {
        TimelineModel model;
        load(model);
        for (int i = 0; i < 100; ++i) {
            const auto name = QStringLiteral("edit %1").arg(i);
            QVERIFY(model.applyEdit("test.rename", {}, [name](QJsonObject doc, const QJsonObject&) { doc.insert("name", name); return doc; }));
        }
        QCOMPARE(model.undoStack()->count(), 100);
        const auto before = model.undoHistoryClipBytes();
        QJsonArray notes;
        for (int n = 0; n < 2000; ++n) {
            notes.append(QJsonObject{{"id", QStringLiteral("n%1").arg(n)}, {"pitch", 60 + n % 12}, {"velocity", 90},
                                     {"startTick", n * 120}, {"durationTick", 120}});
        }
        auto serverClip = model.clipObject(*model.findClip("clip-0-0"));  // json-boundary: the server clip arrives as JSON
        serverClip.insert("id", "server-midi");
        serverClip.insert("mediaType", "midi");
        serverClip.insert("startMs", 9000);
        serverClip.insert("notes", notes);
        const auto addClip = [serverClip](QJsonObject doc) {
            auto clips = doc.value("clips").toArray();
            clips.append(serverClip);
            doc.insert("clips", clips);
            return doc;
        };
        const auto server = nt::parseTimeline(addClip(model.documentObject()));  // json-boundary: the server document arrives as JSON
        QVERIFY(server.timeline);
        model.adoptExternalTimeline(*server.timeline, [addClip](const QJsonObject& doc) { return addClip(doc); });
        QCOMPARE(model.undoStack()->count(), 100);
        const auto clipBytes = static_cast<qint64>(sizeof(nt::schema::TimelineClip) + 2000 * sizeof(nt::schema::MidiNote));
        const auto added = model.undoHistoryClipBytes() - before;
        QVERIFY2(added >= clipBytes && added < 2 * clipBytes, qPrintable(QStringLiteral("added %1, clip %2").arg(added).arg(clipBytes)));
        model.undoStack()->undo();
        QVERIFY(model.findClip("server-midi"));
    }
    void metadataNotificationDoesNotScanClipEnds() {
        TimelineModel model;
        load(model);
        const auto visits = model.notificationClipVisits();
        QSignalSpy ends(&model, &TimelineModel::contentEndMsChanged);
        auto raw = model.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
        raw["name"] = "Metadata edit";
        QVERIFY(model.settleDocument(raw));
        QCOMPARE(model.notificationClipVisits(), visits);
        QCOMPARE(ends.size(), 0);
        auto clip = model.clipObject(*model.findClip("clip-0-2"));  // json-boundary: clip JSON equals the expected JSON
        clip["durationMs"] = 2000;
        QVERIFY(model.patchClips({clip}));
        QCOMPARE(model.contentEndMs(), 4000.0);
        QCOMPARE(model.notificationClipVisits(), visits + 6);
        QCOMPARE(ends.size(), 1);
        clip["durationMs"] = 500;
        QVERIFY(model.patchClips({clip}));
        QCOMPARE(model.contentEndMs(), 3000.0);
        QCOMPARE(model.notificationClipVisits(), visits + 12);
        QCOMPARE(ends.size(), 2);
        raw = model.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
        raw["durationMs"] = 6000;
        QVERIFY(model.settleDocument(raw));
        QCOMPARE(model.contentEndMs(), 6000.0);
        QCOMPARE(ends.size(), 3);
    }

    void transientIdsAndStructuralFlagsMatchTheDocument() {
        TimelineModel model;
        load(model);
        auto first = model.clipObject(*model.findClip("clip-0-0"));  // json-boundary: clip JSON equals the expected JSON
        auto second = model.clipObject(*model.findClip("clip-1-0"));  // json-boundary: clip JSON equals the expected JSON
        first["startMs"] = 50;
        second["startMs"] = 100;
        QVERIFY(model.previewClips({first}));
        QVERIFY(model.previewClips({second}));
        QSignalSpy notifications(&model, &TimelineModel::changed);
        model.settleTransient();
        QCOMPARE(notifications.size(), 1);
        auto changes = qvariant_cast<ChangeSet>(notifications.takeFirst()[0]);
        QCOMPARE(changes.clips.size(), 2);
        QVERIFY(changes.clipChanged("clip-0-0"));
        QVERIFY(changes.clipChanged("clip-1-0"));
        QVERIFY(!changes.clipsStructural);
        auto clips = model.clipsJson();
        const QJsonValue saved = clips[0];
        clips[0] = clips[1];
        clips[1] = saved;
        QVERIFY(model.replaceClips(clips));
        changes = qvariant_cast<ChangeSet>(notifications.takeFirst()[0]);
        QVERIFY(changes.clipsStructural);
        QVERIFY(changes.clips.isEmpty());
        clips.removeAt(0);
        QVERIFY(model.replaceClips(clips));
        notifications.clear();
        QVERIFY(!model.addMarker(100, "Cue").isEmpty());
        changes = qvariant_cast<ChangeSet>(notifications.takeFirst()[0]);
        QVERIFY(!changes.clipsStructural);
        QVERIFY(changes.clips.isEmpty());
    }

    void duplicateClipCachePreservesParsedValues() {
        TimelineModel model;
        load(model);
        QVERIFY(model.applyEdit("duplicate-cache-test", {}, [](QJsonObject raw, const QJsonObject&) {
            auto clips = raw["clips"].toArray();
            auto clip = clips[0].toObject();
            clip["name"] = "Duplicate";
            clips[0] = clip;
            clips.append(clip);
            raw["clips"] = clips;
            return raw;
        }));
        const auto raw = model.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
        auto parsed = nt::parseTimeline(raw);
        if (!parsed.timeline) { QFAIL("Fixture must parse"); }
        QCOMPARE(model.timeline().clips.size(), parsed.timeline->clips.size());
        for (size_t i = 0; i < parsed.timeline->clips.size(); ++i) {
            QCOMPARE(model.timeline().clips[i].node.get().toJson(), parsed.timeline->clips[i].node.get().toJson());  // json-boundary: clip JSON equals the expected JSON
            QCOMPARE(model.timeline().clips[i].id, parsed.timeline->clips[i].id);
        }
    }

    void sourceObserversRunAfterChangeConsumers() {
        TimelineModel model;
        load(model);
        QStringList order;
        bool nested = false;
        QObject context;
        connect(&model, &TimelineModel::changed, &context, [&order](const ChangeSet& changes) {
            order.append(changes.clipChanged("clip-0-0") ? "outer" : "inner");
        });
        connect(&model, &TimelineModel::sourceChanged, &context, [&] {
            order.append("source");
            if (nested) { return; }
            nested = true;
            auto clip = model.clipObject(*model.findClip("clip-1-0"));  // json-boundary: clip JSON equals the expected JSON
            clip["startMs"] = 200;
            QVERIFY(model.patchClips({clip}));
        });
        QVERIFY(model.moveClip("clip-0-0", 100));
        QCOMPARE(order, QStringList({"outer", "source", "inner", "source"}));
        QCOMPARE(model.findClip("clip-0-0")->startMs, 100.0);
        QCOMPARE(model.findClip("clip-1-0")->startMs, 200.0);
    }

    void scalarReentryNotifiesChangesInMutationOrder() {
        TimelineModel model;
        load(model);
        QSignalSpy notifications(&model, &TimelineModel::changed);
        connect(&model, &TimelineModel::nameChanged, &model, [&model] {
            auto clip = model.clipObject(*model.findClip("clip-0-0"));  // json-boundary: clip JSON equals the expected JSON
            clip["name"] = "Nested";
            QVERIFY(model.patchClips({clip}));
        });
        auto raw = model.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
        raw["name"] = "Outer";
        QVERIFY(model.settleDocument(raw));
        QCOMPARE(notifications.size(), 2);
        const auto outer = qvariant_cast<ChangeSet>(notifications[0][0]);
        const auto inner = qvariant_cast<ChangeSet>(notifications[1][0]);
        QCOMPARE(outer.documentFields, QSet<QString>{"name"});
        QVERIFY(outer.clips.isEmpty());
        QCOMPARE(inner.documentFields, QSet<QString>{"clips"});
        QCOMPARE(inner.clips.value("clip-0-0"), QSet<QString>{"name"});
        notifications.clear();
        model.addMarker(100, "Cue");
        const auto marker = qvariant_cast<ChangeSet>(notifications[0][0]);
        QCOMPARE(marker.documentFields, QSet<QString>{"markers"});
        QVERIFY(marker.clips.isEmpty());
    }

    void resolvedMatteNotifiesItsClip() {
        TimelineModel model;
        auto raw = document();
        auto clips = raw["clips"].toArray();
        auto clip = clips[0].toObject();
        clip["generatedMatte"] = QJsonObject{{"assetId", "matte"}};
        clips[0] = clip;
        raw["clips"] = clips;
        auto parsed = nt::parseTimeline(raw);
        if (!parsed.timeline) { QFAIL("Fixture must parse"); }
        model.setTimeline(std::move(*parsed.timeline));
        QSignalSpy notifications(&model, &TimelineModel::changed);
        model.registerMatteMedia("matte", "/resolved/matte.png");
        QCOMPARE(notifications.size(), 1);
        const auto changes = qvariant_cast<ChangeSet>(notifications.first().first());
        QVERIFY(changes.clipChanged("clip-0-0"));
        QVERIFY(changes.clips.value("clip-0-0").contains("generatedMattePath"));
        QVERIFY(!changes.clipsStructural);
    }

    void registeredEditsMatchFullReload() {
        TimelineModel model;
        auto raw = document();
        auto clips = raw.value("clips").toArray();
        auto clip = clips[0].toObject();
        clip.insert("mediaType", "midi");
        clip.insert("notes", QJsonArray{});
        clips[0] = clip;
        raw.insert("clips", clips);
        auto parsed = nt::parseTimeline(raw);
        if (parsed.timeline) {
            model.setTimeline(std::move(*parsed.timeline));
        } else {
            QFAIL("Invalid differential fixture");
        }
        const QJsonArray notes{QJsonObject{{"id", "note"}, {"pitch", 60}, {"velocity", 90},
                                          {"startTick", 0}, {"durationTick", 480}}};
        const QJsonArray controllers{QJsonObject{{"id", "lane"}, {"kind", "cc"}, {"cc", 7},
                                                {"points", QJsonArray{}}}};
        const QList<QPair<QString, QJsonObject>> fixtures{
            {"midi.setNotes", {{"clipId", "clip-0-0"}, {"notes", notes}}},
            {"midi.setControllers", {{"clipId", "clip-0-0"}, {"controllers", controllers}}},
            {"midi.setEvents", {{"clipId", "clip-0-0"}, {"notes", QJsonArray{}}, {"controllers", QJsonArray{}}}},
            {"set_clip_params", {{"clipId", "clip-0-0"}, {"patch", QJsonObject{{"name", "Renamed"}}}}},
            {"move_clip", {{"clipId", "clip-0-0"}, {"startMs", 100}}},
            {"trim_clip", {{"clipId", "clip-0-0"}, {"durationMs", 800}}}
        };
        const auto equivalent = [&model](const QJsonObject& expected) {
            auto parsed = nt::parseTimeline(expected);
            QVERIFY(parsed.timeline);
            TimelineModel reload;
            reload.setTimeline(std::move(*parsed.timeline));
            QCOMPARE(model.documentJson(), reload.documentJson());
            QCOMPARE(model.clipCount(), reload.clipCount());
            for (size_t i = 0; i < reload.timeline().clips.size(); ++i) {
                const auto& clip = reload.timeline().clips[i];
                const auto* actual = &model.timeline().clips[i];
                QCOMPARE(actual->id, clip.id);
                QCOMPARE(actual->name, clip.name);
                QCOMPARE(actual->node.get().toJson(), clip.node.get().toJson());  // json-boundary: clip JSON equals the expected JSON
                QCOMPARE(actual->startMs, clip.startMs);
                QCOMPARE(actual->durationMs, clip.durationMs);
            }
            const auto roles = reload.tracks()->roleNames();
            QCOMPARE(model.tracks()->rowCount(), reload.tracks()->rowCount());
            for (int row = 0; row < reload.tracks()->rowCount(); ++row) {
                for (auto it = roles.cbegin(); it != roles.cend(); ++it) {
                    QCOMPARE(model.tracks()->data(model.tracks()->index(row), it.key()),
                             reload.tracks()->data(reload.tracks()->index(row), it.key()));
                }
            }
        };
        for (const auto& fixture : fixtures) {
            const auto edit = nt::app::findEdit(fixture.first);
            QVERIFY2(edit, qPrintable(fixture.first));
            const auto before = model.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
            const auto expected = edit(before, fixture.second);
            QVERIFY2(expected != before, qPrintable(fixture.first));
            QSignalSpy notifications(&model, &TimelineModel::changed);
            QVERIFY(model.applyEdit(fixture.first, fixture.second));
            QCOMPARE(notifications.size(), 1);
            const auto changes = qvariant_cast<ChangeSet>(notifications.first().first());
            QVERIFY(changes.clipChanged("clip-0-0"));
            QVERIFY(!changes.clipChanged("clip-1-0"));
            QVERIFY(!changes.clipsStructural);
            const auto oldClip = before.value("clips").toArray()[0].toObject();
            const auto newClip = expected.value("clips").toArray()[0].toObject();
            QSet<QString> fields;
            for (auto it = oldClip.begin(); it != oldClip.end(); ++it) {
                if (newClip.value(it.key()) != it.value()) { fields.insert(it.key()); }
            }
            for (auto it = newClip.begin(); it != newClip.end(); ++it) {
                if (oldClip.value(it.key()) != it.value()) { fields.insert(it.key()); }
            }
            QCOMPARE(changes.clips.value("clip-0-0"), fields);
            QCOMPARE(changes.noteClipIds.contains("clip-0-0"), fields.contains("notes"));
            equivalent(expected);
            notifications.clear();
            model.undoStack()->undo();
            QCOMPARE(notifications.size(), 1);
            const auto undone = qvariant_cast<ChangeSet>(notifications[0][0]);
            QCOMPARE(undone.clips, changes.clips);
            QCOMPARE(undone.noteClipIds, changes.noteClipIds);
            QCOMPARE(undone.documentFields, changes.documentFields);
            QCOMPARE(undone.clipsStructural, changes.clipsStructural);
            equivalent(before);
            notifications.clear();
            model.undoStack()->redo();
            QCOMPARE(notifications.size(), 1);
            const auto redone = qvariant_cast<ChangeSet>(notifications[0][0]);
            QCOMPARE(redone.clips, changes.clips);
            QCOMPARE(redone.noteClipIds, changes.noteClipIds);
            QCOMPARE(redone.documentFields, changes.documentFields);
            QCOMPARE(redone.clipsStructural, changes.clipsStructural);
            equivalent(expected);
        }
    }

    void takeInputsFollowDocumentAndSelection() {
        TimelineModel model;
        auto raw = document();
        auto clips = raw.value("clips").toArray();
        auto clip = clips[0].toObject();
        clip.insert("mediaType", "audio");
        clip.insert("durationMs", 8000);
        clip.insert("activeTakeId", "take");
        clip.insert("versions", QJsonArray{QJsonObject{{"id", "take"}, {"label", "Take"},
            {"musicGeneration", QJsonObject{{"task", "repaint"}, {"contextStartFrame", 0},
                {"contextEndFrame", 384000}, {"alignment", QJsonObject{{"drifting", true}, {"lastBeatErrorMs", 42}}}}}}});
        clips[0] = clip;
        raw.insert("clips", clips);
        raw.insert("tempo", QJsonObject{{"bpm", 120}, {"offsetMs", 0}, {"timeSignature", QJsonObject{{"beatsPerBar", 4}, {"beatUnit", 4}}}});
        auto parsed = nt::parseTimeline(raw);
        QVERIFY(parsed.timeline);
        model.setTimeline(std::move(*parsed.timeline));
        MusicSelection selection;
        selection.set("track-0", 0, 48000);
        MusicPanelModel panel;
        panel.setTimeline(&model);
        panel.setSelection(&selection);
        QCOMPARE(panel.takes().size(), 1);
        const auto takes = panel.takes();
        QVERIFY(panel.metaObject()->indexOfProperty("activeTakeContext") >= 0);
        const auto context = panel.property("activeTakeContext").toMap();
        QCOMPARE(context.value("id").toString(), QStringLiteral("take"));
        QCOMPARE(context.value("endFrame").toDouble(), 384000.0);
        QVariantMap found;
        QVERIFY(QMetaObject::invokeMethod(&panel, "takeById", Q_RETURN_ARG(QVariantMap, found), Q_ARG(QString, "take")));
        QCOMPARE(found, takes[0].toMap());
        QVERIFY(takes[0].toMap().value("drifting").toBool());
        selection.set("track-0", 48000, 96000);
        QCOMPARE(panel.takes(), takes);
        raw.insert("fps", 60);
        raw.insert("sections", QJsonArray{QJsonObject{{"name", "Verse"}}});
        QVERIFY(model.settleDocument(raw));
        QCOMPARE(panel.takes(), takes);
        raw.insert("tempo", QJsonObject{{"bpm", 60}, {"offsetMs", 0}, {"timeSignature", QJsonObject{{"beatsPerBar", 4}, {"beatUnit", 4}}}});
        QVERIFY(model.settleDocument(raw));
        QVERIFY(panel.takes()[0].toMap().value("contextLabel") != takes[0].toMap().value("contextLabel"));
        auto tracks = raw.value("tracks").toArray();
        auto track = tracks[0].toObject();
        track.insert("name", "Renamed");
        tracks[0] = track;
        raw.insert("tracks", tracks);
        QVERIFY(model.settleDocument(raw));
        QVERIFY(panel.takeClipTitle().startsWith("Renamed"));
        selection.set("track-0", 480000, 528000);
        QVERIFY(panel.takes().isEmpty());
        QCOMPARE(panel.takeRows()->rowCount(), 0);
        QVERIFY(panel.property("activeTakeContext").toMap().isEmpty());
        QVERIFY(QMetaObject::invokeMethod(&panel, "takeById", Q_RETURN_ARG(QVariantMap, found), Q_ARG(QString, "take")));
        QVERIFY(found.isEmpty());
    }

    void takeRowsShrinkDuplicateIds() {
        MusicTakeModel rows;
        QAbstractItemModelTester tester(&rows, QAbstractItemModelTester::FailureReportingMode::QtTest);
        for (const auto& id : {QString(), QStringLiteral("duplicate")}) {
            const QVariantMap take{{"id", id}, {"label", "Take"}};
            rows.apply({take, take, take});
            rows.apply({take});
            QCOMPARE(rows.rowCount(), 1);
            QCOMPARE(rows.data(rows.index(0), Qt::UserRole).toMap(), take);
        }
    }

    void takeRowsPreserveUnchangedRows() {
        MusicTakeModel rows;
        QAbstractItemModelTester tester(&rows, QAbstractItemModelTester::FailureReportingMode::QtTest);
        QVariantList takes;
        for (int i = 0; i < 1000; ++i) {
            takes.append(QVariantMap{{"id", QString::number(i)}, {"label", "Take"}, {"active", i == 0}});
        }
        rows.apply(takes);
        QSignalSpy reset(&rows, &QAbstractItemModel::modelReset);
        QSignalSpy changed(&rows, &QAbstractItemModel::dataChanged);
        QSignalSpy inserted(&rows, &QAbstractItemModel::rowsInserted);
        QSignalSpy removed(&rows, &QAbstractItemModel::rowsRemoved);
        rows.apply(takes);
        QCOMPARE(changed.count(), 0);
        QCOMPARE(reset.count(), 0);
        auto first = takes[0].toMap();
        first.insert("active", false);
        takes[0] = first;
        auto second = takes[1].toMap();
        second.insert("active", true);
        takes[1] = second;
        rows.apply(takes);
        QCOMPARE(changed.count(), 2);
        QCOMPARE(inserted.count(), 0);
        QCOMPARE(removed.count(), 0);
        takes.removeAt(10);
        rows.apply(takes);
        QCOMPARE(removed.count(), 1);
        QCOMPARE(reset.count(), 0);
        QCOMPARE(rows.rowCount(), 999);
        qInfo() << "Take active switch: 1000 replaced rows ->" << changed.count() << "changed rows";
    }

    void stepEditorIndexesEventsOnceForAllLanes() {
        QFile file(QDir(QFileInfo(QStringLiteral(__FILE__)).absolutePath()).filePath("../qml/pianoroll/StepEditorModel.js"));
        QVERIFY(file.open(QIODevice::ReadOnly));
        auto source = QString::fromUtf8(file.readAll());
        source.remove(".pragma library");
        QJSEngine js;
        QVERIFY2(!js.evaluate(source).isError(), "Step Editor module must load");
        const auto result = js.evaluate(R"(
            var visits=0;
            var notes=Array.from({length:4096}, (_,i)=>({id:String(i),get pitch(){++visits;return i%128;},startTick:i,durationTick:1}));
            var index=eventIndex(notes,[],[],0,4096);
            var count=0;
            for(var p=0;p<128;++p) count+=index['note:'+p].length;
            count===4096 && visits===4096;
        )");
        QVERIFY2(!result.isError(), qPrintable(result.toString()));
        QVERIFY(result.toBool());
        qInfo() << "Step lane pitch visits: 524288 ->" << js.globalObject().property("visits").toInt();
    }

    void pianoRollIgnoresUnrelatedEdits() {
        TimelineModel model;
        auto raw = document();
        auto clips = raw.value("clips").toArray();
        auto clip = clips[0].toObject();
        clip.insert("mediaType", "midi");
        QJsonArray notes;
        for (int i = 0; i < 4096; ++i) {
            notes.append(QJsonObject{{"id", QString::number(i)}, {"pitch", 60},
                                     {"velocity", 100}, {"startTick", i * 120}, {"durationTick", 120}});
        }
        clip.insert("notes", notes);
        clips.replace(0, clip);
        raw.insert("clips", clips);
        auto parsed = nt::parseTimeline(raw);
        QVERIFY(parsed.timeline);
        model.setTimeline(std::move(*parsed.timeline));
        PianoRollController controller;
        controller.setTimeline(&model);
        controller.setClipId("clip-0-0");
        QCOMPARE(controller.notes().size(), 4096);
        QSignalSpy changed(&controller, &PianoRollController::clipChanged);
        QSignalSpy noteChanges(&controller, &PianoRollController::notesChanged);
        QSignalSpy controllerChanges(&controller, &PianoRollController::controllersChanged);
        raw.insert("name", "Another sequence name");
        QVERIFY(model.settleDocument(raw));
        QCOMPARE(changed.count(), 0);
        auto other = clips[1].toObject();
        other.insert("name", "Another clip name");
        clips.replace(1, other);
        raw.insert("clips", clips);
        QVERIFY(model.settleDocument(raw));
        QCOMPARE(changed.count(), 0);
        clip.insert("name", "Renamed MIDI");
        clips.replace(0, clip);
        raw.insert("clips", clips);
        QVERIFY(model.settleDocument(raw));
        QCOMPARE(changed.count(), 1);
        QCOMPARE(controller.clipName(), QStringLiteral("Renamed MIDI"));
        QCOMPARE(noteChanges.count(), 0);
        QCOMPARE(controllerChanges.count(), 0);
        QCOMPARE(controller.notes().size(), 4096);
        changed.clear();
        model.setReadOnly(true);
        QCOMPARE(changed.count(), 1);
        QVERIFY(!controller.editable());
        model.setReadOnly(false);
        QCOMPARE(changed.count(), 2);
        QVERIFY(controller.editable());
        raw.insert("tempo", QJsonObject{{"bpm", 120}, {"key", QJsonObject{{"tonic", "F#"}}}});
        QVERIFY(model.settleDocument(raw));
        QCOMPARE(controller.keyTonic(), QStringLiteral("F#"));
        TimelineModel readOnly;
        auto replacement = nt::parseTimeline(raw);
        QVERIFY(replacement.timeline);
        readOnly.setTimeline(std::move(*replacement.timeline));
        readOnly.setReadOnly(true);
        changed.clear();
        controller.setTimeline(&readOnly);
        QCOMPARE(changed.count(), 1);
        QVERIFY(!controller.editable());
    }

    void debugCoarseNotificationsMatchReloadedState() {
        TimelineModel exact, debug, reloaded;
        load(exact); load(debug);
        debug.setDebugCoarseNotifications(true);
        QObject context;
        connect(&debug, &TimelineModel::clipsChanged, &context, [&] {
            auto parsed = nt::parseTimeline(debug.documentObject());  // json-boundary: whole-document JSON equals the expected JSON
            QVERIFY(parsed.timeline);
            reloaded.setTimeline(std::move(*parsed.timeline));
        });
        QSignalSpy exactCoarse(&exact, &TimelineModel::timelineChanged);
        QSignalSpy debugCoarse(&debug, &TimelineModel::timelineChanged);
        QSignalSpy exactChanges(&exact, &TimelineModel::changed);
        QSignalSpy debugChanges(&debug, &TimelineModel::changed);
        PianoRollController actual, reference;
        actual.setTimeline(&exact); reference.setTimeline(&reloaded);
        actual.setClipId("clip-0-0"); reference.setClipId("clip-0-0");
        const auto compare = [&] {
            QCOMPARE(exact.documentJson(), reloaded.documentJson());
            QCOMPARE(actual.valid(), reference.valid());
            QCOMPARE(actual.editable(), reference.editable());
            QCOMPARE(actual.startMs(), reference.startMs());
            QCOMPARE(actual.durationMs(), reference.durationMs());
            QCOMPARE(actual.notes(), reference.notes());
            QCOMPARE(exact.tracks()->rowCount(), reloaded.tracks()->rowCount());
            for (int row = 0; row < exact.tracks()->rowCount(); ++row) {
                for (int role : exact.tracks()->roleNames().keys()) {
                    QCOMPARE(exact.tracks()->data(exact.tracks()->index(row), role),
                             reloaded.tracks()->data(reloaded.tracks()->index(row), role));
                }
            }
            QCOMPARE(exactChanges.size(), debugChanges.size());
            QCOMPARE(exactCoarse.size(), 0);
            QCOMPARE(debugCoarse.size(), debugChanges.size());
        };
        QVERIFY(exact.moveClip("clip-0-0", 100));
        QVERIFY(debug.moveClip("clip-0-0", 100));
        compare();
        const auto renameTrack = [](QJsonObject raw, const QJsonObject&) {
            auto tracks = raw.value("tracks").toArray();
            auto track = tracks[0].toObject();
            track["name"] = "Renamed";
            tracks[0] = track;
            raw["tracks"] = tracks;
            return raw;
        };
        QVERIFY(exact.applyEdit("Rename", {}, renameTrack));
        QVERIFY(debug.applyEdit("Rename", {}, renameTrack));
        compare();
        const QJsonArray markers{QJsonObject{{"id", "marker"}, {"timeMs", 100}, {"label", "Cue"}}};
        QVERIFY(exact.replaceMarkers(markers)); QVERIFY(debug.replaceMarkers(markers));
        compare();
        exact.undoStack()->undo(); debug.undoStack()->undo(); compare();
        exact.undoStack()->redo(); debug.undoStack()->redo(); compare();
        debug.setDebugCoarseNotifications(false);
        debugCoarse.clear();
        QVERIFY(debug.moveClip("clip-0-0", 200));
        QCOMPARE(debugCoarse.size(), 0);
    }

    void movingMidiClipDoesNotInvalidateNoteEditors() {
        auto raw = document();
        auto clips = raw.value("clips").toArray();
        auto clip = clips[0].toObject();
        clip.insert("mediaType", "midi");
        clip.insert("notes", QJsonArray{QJsonObject{{"id", "n"}, {"pitch", 60}, {"startTick", 0}, {"durationTick", 120}, {"velocity", 90}}});
        clips[0] = clip;
        raw.insert("clips", clips);
        auto parsed = nt::parseTimeline(raw);
        if (!parsed.timeline) { QFAIL("MIDI fixture must parse"); }
        TimelineModel model;
        model.setTimeline(std::move(*parsed.timeline));
        PianoRollController controller;
        controller.setTimeline(&model);
        controller.setClipId("clip-0-0");
        QSignalSpy metadata(&controller, &PianoRollController::clipChanged);
        QSignalSpy notes(&controller, &PianoRollController::notesChanged);
        QVERIFY(model.moveClip("clip-0-0", 100));
        QCOMPARE(controller.startMs(), 100.0);
        QCOMPARE(metadata.count(), 0);
        QCOMPARE(notes.count(), 0);
        model.undoStack()->undo();
        QCOMPARE(controller.startMs(), 0.0);
        QCOMPARE(metadata.count(), 0);
    }

    // F7: muting a track updates one row; no reset, no clip re-parse, no takes change.
    void trackEditUpdatesOnlyItsRow() {
        TimelineModel model;
        load(model);
        const auto takes = model.takesRevision();
        const QJsonObject before = model.clipObject(model.snapshot()->clips.front());  // json-boundary: clip JSON equals the expected JSON
        QSignalSpy reset(model.tracks(), &QAbstractItemModel::modelReset);
        QSignalSpy rows(model.tracks(), &QAbstractItemModel::dataChanged);
        QSignalSpy clips(&model, &TimelineModel::changed);
        auto raw = model.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
        auto tracks = raw.value("tracks").toArray();
        auto track = tracks.at(1).toObject();
        track.insert("muted", true);
        tracks.replace(1, track);
        raw.insert("tracks", tracks);
        QVERIFY(model.settleDocument(raw));
        QCOMPARE(reset.count(), 0);
        QCOMPARE(rows.count(), 1);
        QCOMPARE(rows.front().at(0).value<QModelIndex>().row(), 1);
        QCOMPARE(clips.count(), 1);
        QCOMPARE(model.takesRevision(), takes);
        QVERIFY(!model.clipTouched(QStringLiteral("clip-0-0")));
        QVERIFY(!model.trackTouched(QStringLiteral("track-1")));
        QVERIFY(model.timeline().tracks[1].muted);
        QCOMPARE(model.clipObject(model.snapshot()->clips.front()), before);  // json-boundary: clip JSON equals the expected JSON
        QCOMPARE(model.documentObject(), raw);  // json-boundary: whole-document JSON equals the expected JSON
    }

    // A new track still resets the rows.
    void addedTrackResetsTheRows() {
        TimelineModel model;
        load(model);
        QSignalSpy reset(model.tracks(), &QAbstractItemModel::modelReset);
        auto raw = model.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
        auto tracks = raw.value("tracks").toArray();
        tracks.append(QJsonObject{{"id", "track-2"}, {"name", "track-2"}, {"type", "audio"}, {"index", 2}});
        raw.insert("tracks", tracks);
        QVERIFY(model.settleDocument(raw));
        QCOMPARE(reset.count(), 1);
        QCOMPARE(model.tracks()->rowCount(), 3);
    }

    // F12: a marker edit leaves the clip change state and the takes alone.
    void markerEditTouchesNoClip() {
        TimelineModel model;
        load(model);
        auto clips = model.clipsJson();
        auto clip = clips.at(0).toObject();
        clip.insert("startMs", 50);
        QVERIFY(model.patchClips(QJsonArray{clip}));
        const auto takes = model.takesRevision();
        QSignalSpy markers(&model, &TimelineModel::markersChanged);
        model.addMarker(100, QStringLiteral("m"));
        QCOMPARE(markers.count(), 1);
        QCOMPARE(model.takesRevision(), takes);
        QVERIFY(model.clipTouched(QStringLiteral("clip-0-0")));
        QVERIFY(!model.clipTouched(QStringLiteral("clip-1-0")));
    }

    // F9: resolved media marks only its clip and track, and no takes change.
    void registeredMediaTouchesOnlyItsClip() {
        TimelineModel model;
        load(model);
        const auto takes = model.takesRevision();
        nt::Clip media = *model.findClip(QStringLiteral("clip-1-2"));
        media.mediaPath = "/resolved/clip.mp4";
        QSignalSpy clips(&model, &TimelineModel::changed);
        model.registerMedia(media);
        QCOMPARE(clips.count(), 1);
        QCOMPARE(model.takesRevision(), takes);
        QVERIFY(model.clipTouched(QStringLiteral("clip-1-2")));
        QVERIFY(!model.clipTouched(QStringLiteral("clip-1-0")));
        QVERIFY(model.trackTouched(QStringLiteral("track-1")));
        QVERIFY(!model.trackTouched(QStringLiteral("track-0")));
        QCOMPARE(model.findClip(QStringLiteral("clip-1-2"))->mediaPath, std::string("/resolved/clip.mp4"));
    }

    void clipParamsIsOneUndoCommand() {
        TimelineModel model;
        load(model);
        const auto before = model.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
        QVERIFY(model.applyEdit("set_clip_params", {{"target", "clip-0-0"}, {"startMs", 100},
            {"durationMs", 500}, {"inPointMs", 250}, {"outPointMs", 750},
            {"transform", QJsonObject{{"rotation", 30}}}, {"borderRadius", 8}}));
        QCOMPARE(model.undoStack()->count(), 1);
        const auto after = model.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
        QJsonObject edited;
        for (const auto& value : after.value("clips").toArray()) {
            if (value.toObject().value("id").toString() == u"clip-0-0") { edited = value.toObject(); }
        }
        QCOMPARE(edited.value("startMs").toDouble(), 100.0);
        QCOMPARE(edited.value("durationMs").toDouble(), 500.0);
        QCOMPARE(edited.value("inPointMs").toDouble(), 250.0);
        QCOMPARE(edited.value("outPointMs").toDouble(), 750.0);
        QCOMPARE(edited.value("transform").toObject().value("rotation").toDouble(), 30.0);
        QCOMPARE(edited.value("borderRadius").toDouble(), 8.0);
        model.undoStack()->undo();
        QCOMPARE(model.documentObject(), before);  // json-boundary: whole-document JSON equals the expected JSON
        model.undoStack()->redo();
        QCOMPARE(model.documentObject(), after);  // json-boundary: whole-document JSON equals the expected JSON
    }
    // F13: moveClip finds the clip by id and makes one undo entry.
    void moveClipIsOneEdit() {
        TimelineModel model;
        load(model);
        QVERIFY(model.moveClip(QStringLiteral("clip-1-1"), 4000));
        QCOMPARE(model.undoStack()->count(), 1);
        QCOMPARE(model.findClip(QStringLiteral("clip-1-1"))->startMs, 4000.0);
        QVERIFY(!model.moveClip(QStringLiteral("missing"), 0));
    }

    // A read-only document (a viewer's cloud timeline) takes no edit, and
    // its cleared history cannot change it either.
    void readOnlyTakesNoEdit() {
        TimelineModel model;
        load(model);
        QVERIFY(model.moveClip(QStringLiteral("clip-1-1"), 4000));
        QSignalSpy changed(&model, &TimelineModel::readOnlyChanged);
        model.setReadOnly(true);
        QCOMPARE(changed.count(), 1);
        QVERIFY(model.readOnly());
        QCOMPARE(model.undoStack()->count(), 0);
        QVERIFY(!model.moveClip(QStringLiteral("clip-1-1"), 0));
        QVERIFY(model.addMarker(100, QStringLiteral("m")).isEmpty());
        QCOMPARE(model.applyEdit(QStringLiteral("restoreDocument"), QJsonObject{{"document", document()}}), 0u);
        QCOMPARE(model.undoStack()->count(), 0);
        QCOMPARE(model.findClip(QStringLiteral("clip-1-1"))->startMs, 4000.0);
        QVERIFY(model.markersJson().isEmpty());
        model.setReadOnly(false);
        QVERIFY(model.moveClip(QStringLiteral("clip-1-1"), 0));
    }

    void markerChangesNotifyTimelineSource() {
        TimelineModel model;
        load(model);
        QSignalSpy changed(&model, &TimelineSource::sourceChanged);
        const auto before = model.snapshot();
        QVERIFY(!model.addMarker(1000, QStringLiteral("Cue")).isEmpty());
        QVERIFY(model.snapshot() != before);
        QCOMPARE(changed.count(), 1);
        model.undoStack()->undo();
        QVERIFY(model.markersJson().isEmpty());
        QCOMPARE(changed.count(), 2);
    }

    // The preview and the audio read the model as a TimelineSource: each
    // timelineChanged and previewChanged reaches them as sourceChanged.
    void sourceForwardsEveryChange() {
        TimelineModel model;
        TimelineSource& source = model;
        QSignalSpy sourceChanged(&source, &TimelineSource::sourceChanged);
        QSignalSpy timelineChanged(&model, &TimelineModel::changed);
        QSignalSpy previewChanged(&model, &TimelineModel::previewChanged);
        load(model);
        QCOMPARE(sourceChanged.count(), 1);
        QCOMPARE(source.documentGeneration(), model.documentGeneration());
        QVERIFY(model.moveClip(QStringLiteral("clip-1-1"), 4000));
        QCOMPARE(sourceChanged.count(), 2);
        QCOMPARE(source.snapshot(), model.snapshot());
        QJsonObject clip = model.clipObject(*model.findClip(QStringLiteral("clip-0-0")));  // json-boundary: clip JSON equals the expected JSON
        clip["startMs"] = 500;
        QVERIFY(model.previewClips(QJsonArray{clip}));
        QCOMPARE(previewChanged.count(), 1);
        QCOMPARE(sourceChanged.count(), 3);
        QCOMPARE(source.snapshot()->findClip("clip-0-0")->startMs, 500.0);
        QCOMPARE(sourceChanged.count(), timelineChanged.count() + previewChanged.count());
    }

    // O2: non-clip edits validate only touched parts without parsing clips;
    // invalid non-clip and clip edits are still rejected.
    void nonClipEditsValidateWithoutParsingClips() {
        QJsonArray tracks;
        QJsonArray clips;
        for (int t = 0; t < 16; ++t) {
            const QString id = QStringLiteral("t-%1").arg(t);
            const bool midi = (t % 4 == 3);
            tracks.append(QJsonObject{{"id", id}, {"name", id}, {"type", midi ? "midi" : "video"}, {"index", t}});
            for (int c = 0; c < 20; ++c) {
                QJsonObject clip{{"id", QStringLiteral("c-%1-%2").arg(t).arg(c)}, {"trackId", id},
                                 {"mediaType", midi ? "midi" : "video"}, {"sourceType", "imported"},
                                 {"status", "generated"}, {"versions", QJsonArray{}},
                                 {"startMs", c * 1000.0}, {"durationMs", 900.0}};
                if (midi && c == 0) {
                    QJsonArray notes;
                    for (int n = 0; n < 50; ++n) {
                        notes.append(QJsonObject{{"id", QStringLiteral("n-%1-%2").arg(t).arg(n)},
                                                 {"pitch", 60 + (n % 12)}, {"velocity", 90},
                                                 {"startTick", n * 120.0}, {"durationTick", 120.0}});
                    }
                    clip.insert("notes", notes);
                }
                clips.append(clip);
            }
        }
        const QJsonObject raw{{"id", "seq-o2"}, {"name", "O2"}, {"fps", 30.0}, {"width", 1920}, {"height", 1080},
                              {"durationMs", 30000.0}, {"tracks", tracks}, {"clips", clips}, {"markers", QJsonArray{}},
                              {"music", QJsonObject{{"promptHistory", QJsonArray{}}, {"autoCrossfadeMs", 5}}},
                              {"tempo", QJsonObject{{"bpm", 120.0}, {"offsetMs", 0.0},
                                                    {"timeSignature", QJsonObject{{"beatsPerBar", 4}, {"beatUnit", 4}}}}}};
        const auto parsed = nt::parseTimeline(raw);
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(*parsed.timeline);

        struct ParseCounter final : TimelineModel::MeasurementObserver {
            mutable int count = 0;
            void phase(const char* name, bool begin) const noexcept override {
                if (begin && QByteArrayView(name) == "parse") { ++count; }
            }
            void crossing(const char*, const QJsonValue&) const noexcept override {}
        };
        const auto parses = std::make_shared<ParseCounter>();
        QVERIFY(model.setMeasurementObserver(parses));

        // Track rename: 1 non-clip parse (cached into replaceDocument), 0 clip parses.
        QCOMPARE(model.clipValidationParses(), quint64{0});
        QVERIFY(model.applyEdit(QStringLiteral("Rename Track"), {}, [](QJsonObject doc, const QJsonObject&) {
            auto ts = doc.value("tracks").toArray();
            auto t0 = ts[0].toObject();
            t0.insert("name", "Renamed 0");
            ts[0] = t0;
            doc.insert("tracks", ts);
            return doc;
        }));
        QCOMPARE(model.clipValidationParses(), quint64{0});
        QCOMPARE(parses->count, 1);

        // Master mixer edit: 1 non-clip parse, 0 clip parses.
        parses->count = 0;
        QVERIFY(model.applyEdit(QStringLiteral("Master Gain"), {}, [](QJsonObject doc, const QJsonObject&) {
            doc.insert("master", QJsonObject{{"volumeDb", -3.0}});
            return doc;
        }));
        QCOMPARE(model.clipValidationParses(), quint64{0});
        QCOMPARE(parses->count, 1);

        // Music prompt history, autoCrossfade, key-only tempo, markers, projectId: 0 parses.
        parses->count = 0;
        QVERIFY(model.applyEdit(QStringLiteral("music.recordPrompt"), {{"prompt", "warm pad"}}));
        QVERIFY(model.applyEdit(QStringLiteral("music.setAutoCrossfade"), {{"autoCrossfadeMs", 12}}));
        QVERIFY(model.applyEdit(QStringLiteral("set_tempo"), {{"key", QJsonObject{{"tonic", "D"}, {"mode", "minor"}}}}));
        QVERIFY(model.setProjectId(QStringLiteral("proj-o2")));
        QVERIFY(!model.addMarker(500.0, QStringLiteral("Intro")).isEmpty());
        QCOMPARE(model.clipValidationParses(), quint64{0});
        QCOMPARE(parses->count, 0);

        // Undo/redo of non-clip edits never parse clips.
        while (model.undoStack()->canUndo()) { model.undoStack()->undo(); }
        while (model.undoStack()->canRedo()) { model.undoStack()->redo(); }
        QCOMPARE(model.clipValidationParses(), quint64{0});

        // Invalid non-clip edits are still rejected without parsing clips.
        QVERIFY(!model.applyEdit(QStringLiteral("Bad Track Type"), {}, [](QJsonObject doc, const QJsonObject&) {
            auto ts = doc.value("tracks").toArray();
            auto t0 = ts[0].toObject();
            t0.insert("type", "bogus");
            ts[0] = t0;
            doc.insert("tracks", ts);
            return doc;
        }));
        QVERIFY(!model.applyEdit(QStringLiteral("Drop Used Track"), {}, [](QJsonObject doc, const QJsonObject&) {
            auto ts = doc.value("tracks").toArray();
            ts.removeFirst();
            doc.insert("tracks", ts);
            return doc;
        }));
        QVERIFY(!model.applyEdit(QStringLiteral("Bad Master Mode"), {}, [](QJsonObject doc, const QJsonObject&) {
            doc.insert("master", QJsonObject{{"automationMode", "invalid"}});
            return doc;
        }));
        QVERIFY(!model.applyEdit(QStringLiteral("Bad Fps"), {}, [](QJsonObject doc, const QJsonObject&) {
            doc.insert("fps", 0.0);
            return doc;
        }));
        QVERIFY(!model.applyEdit(QStringLiteral("Bad Color Version"), {}, [](QJsonObject doc, const QJsonObject&) {
            doc.insert("workingColorSpaceVersion", 2);
            return doc;
        }));
        QVERIFY(!model.applyEdit(QStringLiteral("Bad Markers"), {}, [](QJsonObject doc, const QJsonObject&) {
            doc.insert("markers", "not-an-array");
            return doc;
        }));
        QCOMPARE(model.clipValidationParses(), quint64{0});

        // Clip edits keep full clip validation and reject invalid clips.
        QVERIFY(!model.applyEdit(QStringLiteral("Bad Clip Media"), {}, [](QJsonObject doc, const QJsonObject&) {
            auto cs = doc.value("clips").toArray();
            auto c0 = cs[0].toObject();
            c0.insert("mediaType", "unknown");
            cs[0] = c0;
            doc.insert("clips", cs);
            return doc;
        }));
        QVERIFY(model.clipValidationParses() > 0);
        const auto parsesBeforeMulti = model.clipValidationParses();
        QVERIFY(!model.applyEdit(QStringLiteral("Bad Multi-Key Clip"), {}, [](QJsonObject doc, const QJsonObject&) {
            doc.insert("durationMs", 40000.0);
            auto cs = doc.value("clips").toArray();
            auto c0 = cs[0].toObject();
            c0.insert("durationMs", -5.0);
            cs[0] = c0;
            doc.insert("clips", cs);
            return doc;
        }));
        QVERIFY(model.clipValidationParses() > parsesBeforeMulti);
        QVERIFY(model.clearMeasurementObserver());
    }

    // O4: note edit undo/redo applies the typed delta without O(notes) rescans,
    // keeps PianoRollController in sync, and matches JSON/ChangeSet parity.
    void noteUndoRedoAppliesTypedDeltaWithoutScanningAllNotes() {
        QJsonArray notes;
        for (int i = 0; i < 2000; ++i) {
            notes.append(QJsonObject{{"id", QStringLiteral("n-%1").arg(i)},
                                     {"pitch", 48 + (i % 24)}, {"velocity", 80},
                                     {"startTick", i * 120.0}, {"durationTick", 120.0}});
        }
        const QJsonObject raw{
            {"id", "seq-o4"}, {"name", "O4"}, {"fps", 30.0}, {"width", 1920}, {"height", 1080},
            {"durationMs", 60000.0}, {"markers", QJsonArray{}},
            {"tracks", QJsonArray{QJsonObject{{"id", "m0"}, {"name", "MIDI"}, {"type", "midi"}, {"index", 0}}}},
            {"clips", QJsonArray{QJsonObject{{"id", "midi-0"}, {"trackId", "m0"}, {"mediaType", "midi"},
                                             {"sourceType", "generated"}, {"status", "generated"},
                                             {"versions", QJsonArray{}}, {"startMs", 0.0},
                                             {"durationMs", 60000.0}, {"notes", notes}}}}};
        const auto parsed = nt::parseTimeline(raw);
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(*parsed.timeline);

        PianoRollController piano;
        piano.setTimeline(&model);
        piano.setClipId(QStringLiteral("midi-0"));
        QCOMPARE(static_cast<int>(piano.typedNotes().size()), 2000);

        struct Step {
            QString name;
            QJsonObject payload;
        };
        const QList<Step> steps{
            {QStringLiteral("midi.moveNotes"),
             {{"clipId", "midi-0"}, {"notes", QJsonArray{QJsonObject{{"id", "n-0"}, {"startTick", 60}, {"pitch", 64}}}}}},
            {QStringLiteral("midi.resizeNotes"),
             {{"clipId", "midi-0"}, {"notes", QJsonArray{QJsonObject{{"id", "n-0"}, {"durationTick", 240}}}}}},
            {QStringLiteral("midi.setNoteVelocities"),
             {{"clipId", "midi-0"}, {"notes", QJsonArray{QJsonObject{{"id", "n-0"}, {"velocity", 110}}}}}},
            {QStringLiteral("midi.addNotes"),
             {{"clipId", "midi-0"},
              {"notes", QJsonArray{QJsonObject{{"id", "added-tail"}, {"pitch", 72}, {"velocity", 96},
                                               {"startTick", 240000}, {"durationTick", 240}}}}}},
            {QStringLiteral("midi.removeNotes"),
             {{"clipId", "midi-0"}, {"noteIds", QJsonArray{"added-tail"}}}},
            {QStringLiteral("midi.removeNotes"),
             {{"clipId", "midi-0"}, {"noteIds", QJsonArray{"n-5"}}}},
            {QStringLiteral("midi.patchNotes"),
             {{"clipId", "midi-0"},
              {"notes", QJsonArray{QJsonObject{{"id", "n-2"}, {"pitch", 67}, {"velocity", 100},
                                               {"startTick", 240}, {"durationTick", 180}}}},
              {"noteIds", QJsonArray{"n-10"}},
              {"addedNotes", QJsonArray{QJsonObject{{"id", "patched-add"}, {"pitch", 74}, {"velocity", 88},
                                                    {"startTick", 250000}, {"durationTick", 120}}}}}},
        };

        const auto computeExpectedNoteRanges = [](const QJsonArray& beforeArr, const QJsonArray& afterArr) {
            QList<QPair<qsizetype, qsizetype>> ranges;
            qsizetype first = -1;
            const qsizetype count = std::max(beforeArr.size(), afterArr.size());
            for (qsizetype i = 0; i < count; ++i) {
                const bool different = i >= beforeArr.size() || i >= afterArr.size() || beforeArr.at(i) != afterArr.at(i);
                if (different && first < 0) { first = i; }
                if (!different && first >= 0) { ranges.append({first, i - 1}); first = -1; }
            }
            if (first >= 0) { ranges.append({first, count - 1}); }
            return ranges;
        };

        QSignalSpy changedSpy(&model, &TimelineModel::changed);
        for (const auto& step : steps) {
            const auto beforeRaw = model.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
            const auto beforeRoot = model.root();
            const auto beforeNotes = notesJson(*model.findClip(QStringLiteral("midi-0")));
            changedSpy.clear();
            QVERIFY2(model.applyEdit(step.name, step.payload) != 0, qPrintable(step.name));
            const auto afterRaw = model.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
            const auto afterRoot = model.root();
            const auto afterNotes = notesJson(*model.findClip(QStringLiteral("midi-0")));
            QCOMPARE(model.noteHistoryScans(), quint64{0});
            QCOMPARE(changedSpy.size(), 1);
            const auto expectedRanges = computeExpectedNoteRanges(beforeNotes, afterNotes);
            QCOMPARE(qvariant_cast<ChangeSet>(changedSpy.last()[0]).noteRanges.value(QStringLiteral("midi-0")), expectedRanges);
            QCOMPARE(static_cast<qsizetype>(piano.typedNotes().size()), afterNotes.size());
            QCOMPARE(piano.noteById(QStringLiteral("n-0")).value("pitch").toInt(),
                     afterNotes.at(0).toObject().value("pitch").toInt());

            // Undo must swap back to exact beforeRoot pointer (D4) with exact ranges.
            changedSpy.clear();
            model.undoStack()->undo();
            QCOMPARE(model.noteHistoryScans(), quint64{0});
            QCOMPARE(model.root().get(), beforeRoot.get());
            QCOMPARE(model.documentObject(), beforeRaw);  // json-boundary: whole-document JSON equals the expected JSON
            QCOMPARE(qvariant_cast<ChangeSet>(changedSpy.last()[0]).noteRanges.value(QStringLiteral("midi-0")), expectedRanges);
            QCOMPARE(static_cast<qsizetype>(piano.typedNotes().size()), beforeNotes.size());

            // Redo must swap back to exact afterRoot pointer (D4) with exact ranges.
            changedSpy.clear();
            model.undoStack()->redo();
            QCOMPARE(model.noteHistoryScans(), quint64{0});
            QCOMPARE(model.root().get(), afterRoot.get());
            QCOMPARE(model.documentObject(), afterRaw);  // json-boundary: whole-document JSON equals the expected JSON
            QCOMPARE(qvariant_cast<ChangeSet>(changedSpy.last()[0]).noteRanges.value(QStringLiteral("midi-0")), expectedRanges);
            QCOMPARE(static_cast<qsizetype>(piano.typedNotes().size()), afterNotes.size());
        }

        // Non-structural projectId update stays intact across undo/redo (D4).
        QVERIFY(model.setProjectId(QStringLiteral("proj-o4")));
        while (model.undoStack()->canUndo()) { model.undoStack()->undo(); }
        QCOMPARE(model.projectId(), QStringLiteral("proj-o4"));
        QCOMPARE(notesJson(*model.findClip(QStringLiteral("midi-0"))), notes);
        while (model.undoStack()->canRedo()) { model.undoStack()->redo(); }
        QCOMPARE(model.projectId(), QStringLiteral("proj-o4"));

        // Direct typed vs JSON parity for combined update+remove+add on 2,000 notes.
        const auto root0 = std::make_shared<const nt::schema::Document>(nt::app::parseAndNormalizeDocument(raw));
        const QJsonObject comboPayload{
            {"clipId", "midi-0"},
            {"notes", QJsonArray{QJsonObject{{"id", "n-1"}, {"pitch", 70}, {"velocity", 99},
                                             {"startTick", 120}, {"durationTick", 120}},
                                 QJsonObject{{"id", "n-8"}, {"pitch", 71}, {"velocity", 98},
                                             {"startTick", 960}, {"durationTick", 120}}}},
            {"noteIds", QJsonArray{"n-4"}},
            {"addedNotes", QJsonArray{QJsonObject{{"id", "delta-new"}, {"pitch", 75}, {"velocity", 95},
                                                  {"startTick", 300000}, {"durationTick", 120}}}}};
        const auto patched = nt::midi::patchTypedNotes(QStringLiteral("midi.patchNotes"), root0, comboPayload);
        QVERIFY(patched.root);
        QCOMPARE(patched.root->toJson(), nt::midi::patchClipNotes(QStringLiteral("midi.patchNotes"), raw, comboPayload));
    }

    void settlementStaleAndUndoneCommandRules() {
        const auto raw = document();
        const auto parsed = nt::parseTimeline(raw);
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(*parsed.timeline);

        const nt::app::Edit typedMove = nt::app::TypedEdit(
            [](const nt::schema::Root& r, const QJsonObject& p) -> nt::app::EditResult {
                const QString id = p.value(u"clipId").toString();
                const double delta = p.value(u"deltaMs").toDouble();
                return {nt::app::updateClip(r, id, [delta](nt::schema::TimelineClip c) {
                    return c.withStartMs(c.startMs + delta);
                }), {}};
            });

        // 1. A listener of beforeCommand pushes a command during settleCommand -> returns false,
        //    stale command's after root unchanged, pushed command stays on stack (R12).
        const auto token1 = model.applyEdit(QStringLiteral("moveClip"), {{"clipId", "clip-0-0"}, {"deltaMs", 50.0}}, typedMove);
        QVERIFY(token1 != 0);
        const auto rootAfter1 = model.root();
        QJsonObject settled1 = model.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
        settled1.insert(QStringLiteral("name"), QStringLiteral("ShouldNotApply"));
        bool pushed = false;
        const auto conn = connect(&model, &TimelineModel::beforeCommand, &model, [&] {
            if (!pushed) {
                pushed = true;
                model.moveClip(QStringLiteral("clip-0-1"), 999.0);
            }
        });
        QVERIFY(!model.settleCommand(token1, settled1));
        disconnect(conn);
        QCOMPARE(model.undoStack()->count(), 2);
        QCOMPARE(model.name(), QStringLiteral("seq"));
        model.undoStack()->undo();
        QCOMPARE(model.root().get(), rootAfter1.get());

        // 2. Settlement of an undone command updates its redo root without changing installed root or emitting commandSettled.
        model.undoStack()->undo();
        const auto token2 = model.applyEdit(QStringLiteral("moveClip"), {{"clipId", "clip-0-0"}, {"deltaMs", 80.0}}, typedMove);
        QVERIFY(token2 != 0);
        QJsonObject settled2 = model.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
        settled2.insert(QStringLiteral("name"), QStringLiteral("SettledInRedo"));
        model.undoStack()->undo();
        const auto installedBefore = model.root();
        QSignalSpy settledSpy(&model, &TimelineModel::commandSettled);
        QVERIFY(model.settleCommand(token2, settled2));
        QCOMPARE(settledSpy.size(), 0);
        QCOMPARE(model.root().get(), installedBefore.get());
        QCOMPARE(model.name(), QStringLiteral("seq"));
        model.undoStack()->redo();
        QCOMPARE(model.name(), QStringLiteral("SettledInRedo"));

        // 3. Token of a non-last entry returns false.
        const auto token3 = model.applyEdit(QStringLiteral("moveClip"), {{"clipId", "clip-0-1"}, {"deltaMs", 40.0}}, typedMove);
        QVERIFY(token3 != 0);
        QVERIFY(!model.settleCommand(token2, settled2));
    }

    void settlementBeforeCommandUndoRechecksCursor() {
        const auto raw = document();
        const auto parsed = nt::parseTimeline(raw);
        QVERIFY(parsed.timeline);
        TimelineModel undoModel;
        undoModel.setTimeline(*parsed.timeline);

        const nt::app::Edit typedMove = nt::app::TypedEdit(
            [](const nt::schema::Root& r, const QJsonObject& p) -> nt::app::EditResult {
                const QString id = p.value(u"clipId").toString();
                const double delta = p.value(u"deltaMs").toDouble();
                return {nt::app::updateClip(r, id, [delta](nt::schema::TimelineClip c) {
                    return c.withStartMs(c.startMs + delta);
                }), {}};
            });

        const double initialStart = undoModel.timeline().findClip("clip-0-0")->startMs;
        const auto token = undoModel.applyEdit(
            QStringLiteral("moveClip"), {{"clipId", "clip-0-0"}, {"deltaMs", 60.0}}, typedMove);
        QVERIFY(token != 0);
        const double movedStart = undoModel.timeline().findClip("clip-0-0")->startMs;
        QCOMPARE(movedStart, initialStart + 60.0);
        QJsonObject settled = undoModel.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
        settled.insert(QStringLiteral("name"), QStringLiteral("SettledAfterUndo"));

        bool undid = false;
        const auto undoConn = connect(&undoModel, &TimelineModel::beforeCommand, &undoModel, [&] {
            if (!undid) {
                undid = true;
                undoModel.undoStack()->undo();
            }
        });
        QSignalSpy spy(&undoModel, &TimelineModel::commandSettled);
        QVERIFY(undoModel.settleCommand(token, settled));
        disconnect(undoConn);

        QCOMPARE(spy.size(), 0);
        QCOMPARE(undoModel.undoStack()->index(), 0);
        QCOMPARE(undoModel.name(), QStringLiteral("seq"));
        QCOMPARE(undoModel.timeline().findClip("clip-0-0")->startMs, initialStart);
        undoModel.undoStack()->redo();
        QCOMPARE(undoModel.name(), QStringLiteral("SettledAfterUndo"));
        QCOMPARE(undoModel.timeline().findClip("clip-0-0")->startMs, movedStart);
    }

    void settlementBeforeCommandUndoAndPushRejectsFreedCommand() {
        const auto raw = document();
        const auto parsed = nt::parseTimeline(raw);
        QVERIFY(parsed.timeline);
        TimelineModel replaceModel;
        replaceModel.setTimeline(*parsed.timeline);

        const nt::app::Edit typedMove = nt::app::TypedEdit(
            [](const nt::schema::Root& r, const QJsonObject& p) -> nt::app::EditResult {
                const QString id = p.value(u"clipId").toString();
                const double delta = p.value(u"deltaMs").toDouble();
                return {nt::app::updateClip(r, id, [delta](nt::schema::TimelineClip c) {
                    return c.withStartMs(c.startMs + delta);
                }), {}};
            });

        const auto token = replaceModel.applyEdit(
            QStringLiteral("moveClip"), {{"clipId", "clip-0-0"}, {"deltaMs", 70.0}}, typedMove);
        QVERIFY(token != 0);
        QCOMPARE(replaceModel.undoStack()->count(), 1);
        QJsonObject settled = replaceModel.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
        settled.insert(QStringLiteral("name"), QStringLiteral("StaleAfterUndoPush"));

        bool replaced = false;
        const auto replaceConn = connect(&replaceModel, &TimelineModel::beforeCommand, &replaceModel, [&] {
            if (!replaced) {
                replaced = true;
                replaceModel.undoStack()->undo();
                replaceModel.moveClip(QStringLiteral("clip-0-1"), 777.0);
            }
        });
        QSignalSpy spy(&replaceModel, &TimelineModel::commandSettled);
        QVERIFY(!replaceModel.settleCommand(token, settled));
        disconnect(replaceConn);

        QCOMPARE(spy.size(), 0);
        QCOMPARE(replaceModel.undoStack()->count(), 1);
        QCOMPARE(replaceModel.undoStack()->index(), 1);
        QCOMPARE(replaceModel.name(), QStringLiteral("seq"));
        QCOMPARE(replaceModel.timeline().findClip("clip-0-1")->startMs, 777.0);
    }

    void setTimelineInMemoryEmptyRawPreservesRowsAndSaves() {
        nt::Timeline tl;
        tl.id = "mem-seq";
        tl.name = "InMemory";
        tl.fps = 24.0;
        tl.width = 1280;
        tl.height = 720;
        tl.durationMs = 5000.0;
        tl.masterVolumeDb = -3.0;
        QVERIFY(!tl.root);

        nt::Track t0;
        t0.id = "t-video";
        t0.name = "Video 1";
        t0.type = nt::TrackType::Video;
        t0.index = 0;
        t0.visible = true;
        t0.locked = false;

        nt::Track t1;
        t1.id = "t-audio";
        t1.name = "Audio 1";
        t1.type = nt::TrackType::Audio;
        t1.index = 1;
        t1.muted = true;
        t1.volumeDb = -6.0;
        tl.tracks = {t0, t1};

        nt::Clip c0;
        c0.id = "c-video";
        c0.trackId = "t-video";
        c0.name = "Intro";
        c0.startMs = 100.0;
        c0.durationMs = 2000.0;
        c0.mediaType = nt::MediaType::Video;
        c0.opacity = 0.75;
        c0.mediaPath = "/tmp/intro.mp4";

        nt::Clip c1;
        c1.id = "c-audio";
        c1.trackId = "t-audio";
        c1.name = "Bed";
        c1.startMs = 250.0;
        c1.durationMs = 1500.0;
        c1.mediaType = nt::MediaType::Audio;
        c1.volumeDb = -4.5;
        tl.clips = {c0, c1};

        TimelineModel model;
        model.setTimeline(tl);

        QCOMPARE(model.timeline().tracks.size(), std::size_t{2});
        QCOMPARE(model.timeline().clips.size(), std::size_t{2});
        QCOMPARE(model.tracks()->rowCount(), 2);
        QCOMPARE(model.clipCount(), 2);

        const QByteArray saved = model.documentJson();
        const auto reloaded = nt::parseTimelineJson(saved);
        QVERIFY2(reloaded.timeline.has_value(), qPrintable(reloaded.error));
        QCOMPARE(reloaded.timeline->id, std::string("mem-seq"));
        QCOMPARE(reloaded.timeline->name, std::string("InMemory"));
        QCOMPARE(reloaded.timeline->fps, 24.0);
        QCOMPARE(reloaded.timeline->width, 1280);
        QCOMPARE(reloaded.timeline->height, 720);
        QCOMPARE(reloaded.timeline->masterVolumeDb, -3.0);
        QCOMPARE(reloaded.timeline->tracks.size(), std::size_t{2});
        QCOMPARE(reloaded.timeline->tracks[0].id, std::string("t-video"));
        QCOMPARE(reloaded.timeline->tracks[1].id, std::string("t-audio"));
        QCOMPARE(reloaded.timeline->tracks[1].muted, true);
        QCOMPARE(reloaded.timeline->tracks[1].volumeDb, -6.0);
        QCOMPARE(reloaded.timeline->clips.size(), std::size_t{2});
        QCOMPARE(reloaded.timeline->clips[0].id, std::string("c-video"));
        QCOMPARE(reloaded.timeline->clips[0].startMs, 100.0);
        QCOMPARE(reloaded.timeline->clips[0].durationMs, 2000.0);
        QCOMPARE(reloaded.timeline->clips[0].opacity, 0.75);
        QCOMPARE(reloaded.timeline->clips[0].mediaPath, std::string("/tmp/intro.mp4"));
        QCOMPARE(reloaded.timeline->clips[1].id, std::string("c-audio"));
        QCOMPARE(reloaded.timeline->clips[1].volumeDb, -4.5);
    }

    void implicitTrackIndexRecomputesOnReorderAndUndo() {
        const QJsonObject raw{
            {"id", "seq-order"},
            {"name", "Order"},
            {"fps", 30.0},
            {"width", 1920},
            {"height", 1080},
            {"durationMs", 4000.0},
            {"tracks", QJsonArray{
                QJsonObject{{"id", "t0"}, {"name", "Track 0"}, {"type", "video"}},
                QJsonObject{{"id", "t1"}, {"name", "Track 1"}, {"type", "video"}},
                QJsonObject{{"id", "t2"}, {"name", "Track 2"}, {"type", "audio"}},
            }},
            {"clips", QJsonArray{}},
        };
        const auto parsed = nt::parseTimeline(raw);
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(*parsed.timeline);

        const nt::app::Edit reorderTracks = nt::app::TypedEdit(
            [](const nt::schema::Root& r, const QJsonObject&) -> nt::app::EditResult {
                nt::schema::Document next = *r;
                std::vector<nt::schema::Box<nt::schema::TimelineTrack>> reordered{
                    r->tracks[2], r->tracks[0], r->tracks[1]};
                next.tracks = nt::schema::Rows<nt::schema::TimelineTrack>(reordered.begin(), reordered.end());
                return {std::make_shared<const nt::schema::Document>(std::move(next)), {}};
            });

        const auto compareWithFreshLoad = [](const TimelineModel& live) {
            const auto freshParsed = nt::parseTimelineJson(live.documentJson());
            QVERIFY2(freshParsed.timeline.has_value(), qPrintable(freshParsed.error));
            TimelineModel fresh;
            fresh.setTimeline(*freshParsed.timeline);
            QCOMPARE(live.timeline().tracks.size(), fresh.timeline().tracks.size());
            for (std::size_t i = 0; i < live.timeline().tracks.size(); ++i) {
                QCOMPARE(live.timeline().tracks[i].id, fresh.timeline().tracks[i].id);
                QCOMPARE(live.timeline().tracks[i].index, fresh.timeline().tracks[i].index);
            }
            QCOMPARE(live.tracks()->rowCount(), fresh.tracks()->rowCount());
            for (int row = 0; row < live.tracks()->rowCount(); ++row) {
                QCOMPARE(live.tracks()->trackAt(row)->id, fresh.tracks()->trackAt(row)->id);
                QCOMPARE(live.tracks()->trackAt(row)->index, fresh.tracks()->trackAt(row)->index);
            }
        };

        QVERIFY(model.applyEdit(QStringLiteral("reorderTracks"), {}, reorderTracks) != 0);
        compareWithFreshLoad(model);
        QCOMPARE(model.timeline().tracks[0].id, std::string("t2"));
        QCOMPARE(model.timeline().tracks[0].index, 0);
        QCOMPARE(model.timeline().tracks[1].index, 1);
        QCOMPARE(model.timeline().tracks[2].index, 2);

        model.undoStack()->undo();
        compareWithFreshLoad(model);
        QCOMPARE(model.timeline().tracks[0].id, std::string("t0"));
        QCOMPARE(model.timeline().tracks[0].index, 0);
        QCOMPARE(model.timeline().tracks[1].index, 1);
        QCOMPARE(model.timeline().tracks[2].index, 2);
    }

    void runtimeMediaInvalidationKeepsRootPointerD19() {
        auto raw = document();
        auto clips = raw.value("clips").toArray();
        auto c0 = clips[0].toObject();
        c0.insert("currentAssetId", "asset-42");
        clips[0] = c0;
        raw.insert("clips", clips);
        const auto parsed = nt::parseTimeline(raw);
        QVERIFY(parsed.timeline);
        TimelineModel model;
        model.setTimeline(*parsed.timeline);

        const auto rootBefore = model.root();
        QSignalSpy changedSpy(&model, &TimelineModel::changed);
        nt::Clip media;
        media.node = nt::doc::clipNode(c0);
        media.mediaPath = "/tmp/resolved.mp4";
        model.registerMedia(media);
        QCOMPARE(model.root().get(), rootBefore.get());
        QCOMPARE(changedSpy.size(), 1);
        const auto delta = qvariant_cast<ChangeSet>(changedSpy[0][0]);
        QVERIFY(delta.clips.value(QStringLiteral("clip-0-0")).contains(QStringLiteral("mediaPath")));
    }
};

QTEST_GUILESS_MAIN(TestTimelineModel)
#include "tst_timelinemodel.moc"
