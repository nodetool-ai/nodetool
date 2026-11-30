#include "model/DocumentDiff.h"
#include "model/DocumentEdit.h"
#include "model/DocumentIndex.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QTest>

namespace {

using namespace nt::schema;
using namespace nt::app;

Root makeSampleRoot() {
    Document doc;
    doc = doc.withId(QStringLiteral("seq-1"))
             .withProjectId(QStringLiteral("proj-1"))
             .withName(QStringLiteral("Demo"))
             .withFps(30.0)
             .withWidth(1920.0)
             .withHeight(1080.0)
             .withDurationMs(10000.0)
             .withCreatedAt(QStringLiteral("2026-01-01T00:00:00Z"))
             .withUpdatedAt(QStringLiteral("2026-01-01T00:00:00Z"));

    TimelineTrack t0;
    t0 = t0.withId(QStringLiteral("t-0"))
           .withName(QStringLiteral("Video 1"))
           .withType(TimelineTrackType::Video)
           .withIndex(0)
           .withVisible(true)
           .withLocked(false);

    TimelineTrack t1;
    t1 = t1.withId(QStringLiteral("t-1"))
           .withName(QStringLiteral("MIDI 1"))
           .withType(TimelineTrackType::Midi)
           .withIndex(1)
           .withVisible(true)
           .withLocked(false);
    JuceMidiInstrument ji;
    ji = ji.withType(QStringLiteral("juce"))
           .withDevice(JuceMidiInstrumentDevice::Prophetx)
           .withState(QStringLiteral("BASE64STATE"))
           .withGainDb(0.0);
    t1.instrument = Box<MidiInstrument>(MidiInstrument{std::move(ji)});

    std::vector<Box<TimelineTrack>> tracks{Box<TimelineTrack>(std::move(t0)), Box<TimelineTrack>(std::move(t1))};
    doc = doc.withTracks(Rows<TimelineTrack>(tracks.begin(), tracks.end()));

    TimelineClip c0;
    c0 = c0.withId(QStringLiteral("c-0"))
           .withTrackId(QStringLiteral("t-0"))
           .withName(QStringLiteral("Clip 0"))
           .withStartMs(100.0)
           .withDurationMs(1000.0)
           .withMediaType(TimelineClipMediaType::Video)
           .withSourceType(TimelineClipSourceType::Imported)
           .withStatus(TimelineClipStatus::Generated)
           .withLocked(false);
    c0.editCold([&](auto& cold) { cold.currentAssetId = QStringLiteral("asset-1"); });
    c0.extras.insert(QStringLiteral("mediaPath"), QStringLiteral("/tmp/video.mp4"));

    TimelineClip c1;
    c1 = c1.withId(QStringLiteral("c-1"))
           .withTrackId(QStringLiteral("t-1"))
           .withName(QStringLiteral("MIDI Clip"))
           .withStartMs(500.0)
           .withDurationMs(2000.0)
           .withMediaType(TimelineClipMediaType::Midi)
           .withSourceType(TimelineClipSourceType::Generated)
           .withStatus(TimelineClipStatus::Generated)
           .withLocked(false);
    MidiNote n0;
    n0 = n0.withId(QStringLiteral("n-0")).withPitch(60).withVelocity(100).withStartTick(0).withDurationTick(480);
    std::vector<MidiNote> notes{n0};
    c1.notes = List<MidiNote>(notes.begin(), notes.end());

    std::vector<Box<TimelineClip>> clips{Box<TimelineClip>(std::move(c0)), Box<TimelineClip>(std::move(c1))};
    doc = doc.withClips(Rows<TimelineClip>(clips.begin(), clips.end()));

    return std::make_shared<const Document>(std::move(doc));
}

}  // namespace

class TestDocumentEdit : public QObject {
    Q_OBJECT

private slots:
    void pathCopyHelpersPreserveUnchangedNodes() {
        const Root root = makeSampleRoot();

        // updateClip
        const Root moved = updateClip(root, QStringLiteral("c-0"), [](TimelineClip c) {
            return c.withStartMs(250.0);
        });
        QVERIFY(moved != root);
        QCOMPARE(findClip(moved, QStringLiteral("c-0"))->startMs, 250.0);
        QCOMPARE(moved->tracks.identity(), root->tracks.identity());
        QCOMPARE(&moved->clips[1].get(), &root->clips[1].get());

        // No-op updateClip returns same root pointer.
        const Root noop = updateClip(moved, QStringLiteral("c-0"), [](TimelineClip c) { return c; });
        QCOMPARE(noop.get(), moved.get());

        // updateTrack
        const Root renamed = updateTrack(root, QStringLiteral("t-0"), [](TimelineTrack t) {
            return t.withName(QStringLiteral("Renamed"));
        });
        QCOMPARE(findTrack(renamed, QStringLiteral("t-0"))->name, QStringLiteral("Renamed"));
        QCOMPARE(&renamed->tracks[1].get(), &root->tracks[1].get());
        QCOMPARE(renamed->clips.identity(), root->clips.identity());

        // insertClip & eraseClip
        TimelineClip extra;
        extra = extra.withId(QStringLiteral("c-2"))
                     .withTrackId(QStringLiteral("t-0"))
                     .withName(QStringLiteral("Extra"))
                     .withStartMs(2000.0)
                     .withDurationMs(500.0)
                     .withMediaType(TimelineClipMediaType::Video)
                     .withSourceType(TimelineClipSourceType::Imported)
                     .withStatus(TimelineClipStatus::Generated)
                     .withLocked(false);
        const Root inserted = insertClip(root, extra);
        QCOMPARE(inserted->clips.size(), std::size_t{3});
        QCOMPARE(&inserted->clips[0].get(), &root->clips[0].get());
        QCOMPARE(&inserted->clips[1].get(), &root->clips[1].get());

        const Root erased = eraseClip(inserted, QStringLiteral("c-2"));
        QCOMPARE(erased->clips.size(), std::size_t{2});
        QCOMPARE(findClip(erased, QStringLiteral("c-2")), nullptr);
        QCOMPARE(&erased->clips[0].get(), &root->clips[0].get());

        // updateRoot
        const Root retitled = updateRoot(root, [](Document d) {
            return d.withName(QStringLiteral("New Title"));
        });
        QCOMPARE(retitled->name(), QStringLiteral("New Title"));
        QCOMPARE(retitled->clips.identity(), root->clips.identity());
        QCOMPARE(retitled->tracks.identity(), root->tracks.identity());
    }

    void reconcileRoundTripReturnsSamePointerAndPreservesBlobs() {
        const Root a = makeSampleRoot();
        const Root parsed = std::make_shared<const Document>(Document::fromJson(a->toJson()));
        QVERIFY(parsed.get() != a.get());
        const Root rec = reconcile(a, parsed);
        QCOMPARE(rec.get(), a.get());

        // Partial change: mutate track 1 gainDb in JSON, keep plugin state equal -> state Box address preserved (D18).
        QJsonObject json = a->toJson();
        QJsonArray tracks = json.value(QStringLiteral("tracks")).toArray();
        QJsonObject t1 = tracks[1].toObject();
        QJsonObject inst = t1.value(QStringLiteral("instrument")).toObject();
        inst.insert(QStringLiteral("gainDb"), -3.0);
        t1.insert(QStringLiteral("instrument"), inst);
        tracks[1] = t1;
        json.insert(QStringLiteral("tracks"), tracks);

        const Root fresh = std::make_shared<const Document>(Document::fromJson(json));
        const Root rec2 = reconcile(a, fresh);
        QVERIFY(rec2.get() != a.get());
        // Clips and track 0 keep exact addresses.
        QCOMPARE(rec2->clips.identity(), a->clips.identity());
        QCOMPARE(&rec2->tracks[0].get(), &a->tracks[0].get());
        // Track 1 plugin state Box<QString> keeps the exact same address!
        const auto* stateA = &std::get<JuceMidiInstrument>(a->tracks[1].get().instrument->get()).state.get();
        const auto* stateRec = &std::get<JuceMidiInstrument>(rec2->tracks[1].get().instrument->get()).state.get();
        QCOMPARE(stateRec, stateA);
    }

    void documentIndexKeepsInstanceOnNoteEditAndRebuildsOnClipMove() {
        const Root root = makeSampleRoot();
        DocumentIndex index;
        index.update(root);
        QCOMPARE(index.rebuilds(), quint64{1});
        QCOMPARE(index.findClip(QStringLiteral("c-0")), &root->clips[0].get());
        QCOMPARE(index.trackClipIndices(QStringLiteral("t-0")), std::vector<std::size_t>{0});

        // Note edit: index keeps its clip/track ordering without rebuild (D13).
        const Root noteEdited = updateClip(root, QStringLiteral("c-1"), [](TimelineClip c) {
            c.notes = c.notes->update(0, [](MidiNote n) { return n.withPitch(67); });
            return c;
        });
        const ChangeSet noteChanges = diff(root, noteEdited);
        index.update(noteEdited, &noteChanges);
        QCOMPARE(index.rebuilds(), quint64{1});
        QCOMPARE(index.sourceRoot().get(), noteEdited.get());

        // Clip move: updates track order & max ends.
        const Root moved = updateClip(noteEdited, QStringLiteral("c-0"), [](TimelineClip c) {
            return c.withStartMs(300.0);
        });
        const ChangeSet moveChanges = diff(noteEdited, moved);
        index.update(moved, &moveChanges);
        QCOMPARE(index.rebuilds(), quint64{2});
        QCOMPARE(index.trackMaxEnds(QStringLiteral("t-0")), std::vector<double>{1300.0});
    }

    void mediaKeyReadsTypedFieldsAndExtras() {
        const Root root = makeSampleRoot();
        const auto& c0 = root->clips[0].get();
        const QString key = mediaKey(c0);
        const QString expected = QStringLiteral("video") + QChar(0x1f) + QStringLiteral("/tmp/video.mp4") +
                                 QChar(0x1f) + QString() + QChar(0x1f) + QString() + QChar(0x1f) + QStringLiteral("asset-1");
        QCOMPARE(key, expected);
    }

    void validateEnforcesD16Rules() {
        const Root validRoot = makeSampleRoot();
        QCOMPARE(validate(*validRoot), QString());

        // 1. Clip cannot hold both pattern and notes
        {
            const Root bad = updateClip(validRoot, QStringLiteral("c-1"), [](TimelineClip c) {
                StepPattern pat;
                c.editCold([&](auto& cold) { cold.pattern = Box<StepPattern>(pat); });
                return c;
            });
            QVERIFY(!validate(*bad).isEmpty());
            const ChangeSet cs = diff(validRoot, bad);
            QVERIFY(!validate(*bad, &cs).isEmpty());
        }

        // 2. Clip must name an existing track
        {
            const Root bad = updateClip(validRoot, QStringLiteral("c-0"), [](TimelineClip c) {
                return c.withTrackId(QStringLiteral("missing-track"));
            });
            QVERIFY(!validate(*bad).isEmpty());
            const ChangeSet cs = diff(validRoot, bad);
            QVERIFY(!validate(*bad, &cs).isEmpty());
        }

        // 3. Invalid note pitch on edit AND full-mode validation (F2)
        {
            const Root bad = updateClip(validRoot, QStringLiteral("c-1"), [](TimelineClip c) {
                c.notes = c.notes->update(0, [](MidiNote n) { return n.withPitch(200); });
                return c;
            });
            QVERIFY(!validate(*bad).isEmpty());
            ChangeSet fullCs;
            fullCs.fullReplacement = true;
            QVERIFY(!validate(*bad, &fullCs).isEmpty());
            const ChangeSet cs = diff(validRoot, bad);
            QVERIFY(!validate(*bad, &cs).isEmpty());
        }

        // 3b. Invalid controller point on full-mode validation (F2)
        {
            const Root bad = updateClip(validRoot, QStringLiteral("c-1"), [](TimelineClip c) {
                MidiControllerPoint pt;
                pt = pt.withId(QStringLiteral("p-0")).withTick(0).withValue(999);
                std::vector<MidiControllerPoint> pts{pt};
                MidiControllerLane lane;
                lane = lane.withKind(MidiControllerKind::Cc)
                           .withPoints(List<MidiControllerPoint>(pts.begin(), pts.end()));
                lane.cc = 1;
                std::vector<MidiControllerLane> lanes{lane};
                c.controllers = List<MidiControllerLane>(lanes.begin(), lanes.end());
                return c;
            });
            QVERIFY(!validate(*bad).isEmpty());
            const ChangeSet cs = diff(validRoot, bad);
            QVERIFY(!validate(*bad, &cs).isEmpty());
        }

        // 4. Invalid sampler zone (highNote < lowNote)
        {
            const Root bad = updateTrack(validRoot, QStringLiteral("t-1"), [](TimelineTrack t) {
                SamplerZone z;
                z = z.withId(QStringLiteral("z1")).withLowNote(70).withHighNote(50).withRootNote(60);
                SamplerMidiInstrument s;
                std::vector<SamplerZone> zs{z};
                s = s.withType(QStringLiteral("sampler")).withZones(List<SamplerZone>(zs.begin(), zs.end()));
                t.instrument = Box<MidiInstrument>(MidiInstrument{std::move(s)});
                return t;
            });
            QVERIFY(!validate(*bad).isEmpty());
            const ChangeSet cs = diff(validRoot, bad);
            QVERIFY(!validate(*bad, &cs).isEmpty());
        }

        // 5. Unsupported workingColorSpaceVersion
        {
            const Root bad = updateRoot(validRoot, [](Document d) {
                d.editCold([&](auto& cold) { cold.workingColorSpaceVersion = 2; });
                return d;
            });
            QVERIFY(!validate(*bad).isEmpty());
        }
    }
};

QTEST_APPLESS_MAIN(TestDocumentEdit)
#include "tst_document_edit.moc"
