// The chord track and clip harmony edits of the Harmony panel (src/midi/ChordEdits.h).
#include "midi/ChordEdits.h"
#include "midi/ChordTrack.h"

#include <QJsonArray>
#include <QJsonDocument>
#include <QTest>

using namespace nt;

namespace {

QJsonObject chordJson(const QString& id, int start, int length, int root, const QString& quality, int inversion = 0) {
    return {{"id", id}, {"startTick", start}, {"durationTick", length}, {"root", root}, {"quality", quality}, {"inversion", inversion}};
}

schema::Root makeRoot(const QJsonArray& chords, const QJsonArray& notes = {}, bool locked = false) {
    const QJsonObject doc{
        {"id", "t"},
        {"tempo", QJsonObject{{"bpm", 120}, {"offsetMs", 0}, {"timeSignature", QJsonObject{{"beatsPerBar", 4}, {"beatUnit", 4}}}}},
        {"tracks", QJsonArray{QJsonObject{{"id", "ch"}, {"name", "Chords"}, {"type", "chord"}, {"index", 0}, {"visible", true},
                                          {"locked", locked}, {"chords", chords}},
                              QJsonObject{{"id", "keys"}, {"name", "Keys"}, {"type", "midi"}, {"index", 1}, {"visible", true},
                                          {"locked", false}}}},
        {"clips", QJsonArray{QJsonObject{{"id", "m"}, {"trackId", "keys"}, {"name", "Keys"}, {"startMs", 0}, {"durationMs", 4000},
                                         {"mediaType", "midi"}, {"sourceType", "generated"}, {"status", "ready"}, {"locked", false},
                                         {"versions", QJsonArray{}}, {"notes", notes}}}}};
    return std::make_shared<const schema::Document>(schema::Document::fromJson(doc));
}

QJsonArray chordsOut(const schema::Root& root) {
    for (const auto& t : root->tracks) {
        if (t->idOr() == u"ch") return t->toJson().value(u"chords").toArray();
    }
    return {};
}

QJsonObject harmonyOut(const schema::Root& root) {
    for (const auto& c : root->clips) {
        if (c->id == u"m") return c->toJson().value(u"harmony").toObject();
    }
    return {};
}

QString summary(const QJsonArray& chords) {
    QStringList out;
    for (const auto& v : chords) {
        const auto c = v.toObject();
        out.append(QStringLiteral("%1@%2+%3")
                       .arg(midi::chords::chordSymbol(c.value(u"root").toInt(), c.value(u"quality").toString().toStdString(),
                                                      c.value(u"inversion").toInt()))
                       .arg(c.value(u"startTick").toInt())
                       .arg(c.value(u"durationTick").toInt()));
    }
    return out.join(u' ');
}

QJsonObject note(const QString& id, int pitch, int start, int length) {
    return {{"id", id}, {"pitch", pitch}, {"velocity", 100}, {"startTick", start}, {"durationTick", length}};
}

}  // namespace

class TestChordEdits : public QObject {
    Q_OBJECT
private slots:
    void namesAndSymbols() {
        QCOMPARE(midi::chords::chordName(9, "min"), QStringLiteral("Am"));
        QCOMPARE(midi::chords::chordName(6, "maj7"), QString::fromUtf8("F♯maj7"));
        QCOMPARE(midi::chords::chordSymbol(0, "maj", 1), QStringLiteral("C/E"));
        QCOMPARE(midi::chords::chordSymbol(10, "dom7", 0), QStringLiteral("Bb7"));
        QCOMPARE(midi::chords::progressionNumerals(midi::chords::kProgressions[0]).join(u'-'), QStringLiteral("I-V-vi-IV"));
        QCOMPARE(midi::chords::kCompLibrary.size(), std::size_t{512});
    }

    void placeTrimsAndSplits() {
        const auto root = makeRoot({chordJson("a", 0, 7680, 0, "maj")});
        const auto res = midi::placeChordEdit(root, {{"trackId", "ch"}, {"chord", chordJson("b", 1920, 1920, 7, "maj")}});
        QVERIFY(res.root);
        QCOMPARE(summary(chordsOut(res.root)), QStringLiteral("C@0+1920 G@1920+1920 C@3840+3840"));
    }

    void updateAndRemove() {
        const auto root = makeRoot({chordJson("a", 0, 3840, 0, "dom7", 3), chordJson("b", 3840, 3840, 5, "maj")});
        // A triad has no third inversion: it clamps.
        const auto changed = midi::updateChordEdit(root, {{"trackId", "ch"}, {"chordId", "a"}, {"quality", "min"}});
        QVERIFY(changed.root);
        QCOMPARE(summary(chordsOut(changed.root)), QStringLiteral("Cm/G@0+3840 F@3840+3840"));
        const auto removed = midi::removeChordsEdit(changed.root, {{"trackId", "ch"}, {"chordIds", QJsonArray{"b"}}});
        QCOMPARE(summary(chordsOut(removed.root)), QStringLiteral("Cm/G@0+3840"));
    }

    void lockedTrackRefuses() {
        const auto root = makeRoot({chordJson("a", 0, 3840, 0, "maj")}, {}, true);
        QVERIFY(!midi::transposeChordsEdit(root, {{"trackId", "ch"}, {"semitones", 2}}).root);
    }

    void fillProgressionWholeBars() {
        const auto root = makeRoot({chordJson("x", 0, 15360, 2, "min")});
        // From mid bar 1 to mid bar 2: widened to bars 1 and 2.
        const auto res = midi::fillProgressionEdit(root, {{"trackId", "ch"}, {"index", 0}, {"key", 9}, {"fromTick", 100}, {"toTick", 5000}});
        QVERIFY(res.root);
        QCOMPARE(summary(chordsOut(res.root)), QStringLiteral("A@0+3840 E@3840+3840 Dm@7680+7680"));
        QCOMPARE(midi::chords::progressionIndex({}, 0), -1);
    }

    void transpose() {
        const auto root = makeRoot({chordJson("a", 0, 3840, 11, "min")});
        const auto res = midi::transposeChordsEdit(root, {{"trackId", "ch"}, {"semitones", 3}});
        QCOMPARE(summary(chordsOut(res.root)), QStringLiteral("Dm@0+3840"));
    }

    void detectFromNotes() {
        // Bar 1: C E G. Bar 2: A C E with A in the bass.
        const auto root = makeRoot({}, {note("1", 60, 0, 3840), note("2", 64, 0, 3840), note("3", 67, 0, 3840),
                                        note("4", 57, 3840, 3840), note("5", 60, 3840, 3840), note("6", 64, 3840, 3840)});
        const auto res = midi::detectChordsEdit(root, {{"clipIds", QJsonArray{"m"}}, {"resolution", "bar"}});
        QVERIFY(res.root);
        QCOMPARE(summary(chordsOut(res.root)), QStringLiteral("C@0+3840 Am@3840+3840"));
    }

    void fitNotes() {
        // C# over a C major chord moves to a scale tone of C.
        const auto root = makeRoot({chordJson("a", 0, 7680, 0, "maj")}, {note("1", 61, 0, 960)});
        const auto res = midi::fitNotesToChordsEdit(root, {{"clipIds", QJsonArray{"m"}}, {"mode", "chord"}});
        QVERIFY(res.root);
        const auto notes = res.root->clips[0]->toJson().value(u"notes").toArray();
        QCOMPARE(notes[0].toObject().value(u"pitch").toInt(), 60);
    }

    void harmonyPatchAndComp() {
        const auto root = makeRoot({});
        const auto set = midi::setClipHarmonyEdit(root, {{"clipId", "m"}, {"harmony", QJsonObject{{"style", "arp"}, {"octave", 3}}}});
        QVERIFY(set.root);
        QCOMPARE(harmonyOut(set.root).value(u"style").toString(), QStringLiteral("arp"));
        QCOMPARE(harmonyOut(set.root).value(u"octave").toInt(), 3);
        const auto cleared = midi::setClipHarmonyEdit(set.root, {{"clipId", "m"}, {"harmony", QJsonObject{{"octave", QJsonValue::Null}}}});
        QVERIFY(!harmonyOut(cleared.root).contains(u"octave"));

        const auto comp = midi::loadCompEdit(root, {{"clipId", "m"}, {"index", 1}});
        QVERIFY(comp.root);
        const auto h = harmonyOut(comp.root);
        QCOMPARE(h.value(u"style").toString(), QStringLiteral("comp"));
        std::array<int, 16> steps{};
        for (int i = 0; i < 16; ++i) steps[static_cast<std::size_t>(i)] = h.value(u"comp").toArray()[i].toInt();
        QCOMPARE(midi::chords::compLibraryIndex(steps, midi::chords::kCompLibrary[1].ties, midi::chords::kCompLibrary[1].accents,
                                                h.value(u"rate").toDouble()),
                 1);
    }

    void addChordTrackFollows() {
        const auto root = makeRoot({});
        const auto res = midi::addChordTrackEdit(root, {{"clipId", "m"}, {"name", "Harmony"}});
        QVERIFY(res.root);
        QCOMPARE(res.root->tracks.size(), std::size_t{3});
        const auto& added = res.root->tracks[1].get();
        QCOMPARE(added.typeOr(), QStringLiteral("chord"));
        QCOMPARE(harmonyOut(res.root).value(u"chordTrackId").toString(), added.idOr());
    }
};

QTEST_GUILESS_MAIN(TestChordEdits)
#include "tst_chordedits.moc"
