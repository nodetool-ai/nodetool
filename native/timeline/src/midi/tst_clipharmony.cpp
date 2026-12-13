// Clip harmony (arp, comp, scale snap) against the web implementation:
// fixtures/clip-harmony-oracle.json holds what packages/timeline's
// expandClipHarmony plays for each case (scripts/clip-harmony-oracle.mjs).
#include "audio/vst/VstAudioStages.h"
#include "midi/ClipHarmony.h"

#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QtTest>

namespace {

QJsonArray oracle() {
    QFile file(QStringLiteral(NT_CLIP_HARMONY_ORACLE));
    if (!file.open(QIODevice::ReadOnly)) { qFatal("cannot open the clip harmony oracle"); }
    return QJsonDocument::fromJson(file.readAll()).array();
}

QString describe(const nt::schema::MidiNote& n) {
    return QStringLiteral("%1 p%2 v%3 @%4+%5").arg(n.id).arg(n.pitch).arg(n.velocity).arg(n.startTick).arg(n.durationTick);
}

QString describe(const QJsonObject& n) {
    return QStringLiteral("%1 p%2 v%3 @%4+%5")
        .arg(n.value(u"id").toString())
        .arg(n.value(u"pitch").toInt())
        .arg(n.value(u"velocity").toInt())
        .arg(n.value(u"startTick").toInteger())
        .arg(n.value(u"durationTick").toInteger());
}

}  // namespace

// Thread affinity: the test thread only.
class TestClipHarmony : public QObject {
    Q_OBJECT
private slots:
    void matchesWeb_data() {
        QTest::addColumn<QJsonObject>("entry");
        const auto cases = oracle();
        QVERIFY(cases.size() >= 10);
        for (const auto& value : cases) {
            const auto entry = value.toObject();
            QTest::newRow(qPrintable(entry.value(u"name").toString())) << entry;
        }
    }
    void matchesWeb() {
        QFETCH(QJsonObject, entry);
        const auto doc = nt::schema::Document::fromJson(entry.value(u"document").toObject());
        const auto clip = nt::schema::TimelineClip::fromJson(entry.value(u"clip").toObject());
        const auto got = nt::midi::expandClipHarmony(clip, clip.notes.value_or(nt::schema::List<nt::schema::MidiNote>{}), &doc);
        const auto expected = entry.value(u"expected").toArray();
        QStringList gotLines;
        for (const auto& n : got) { gotLines << describe(n); }
        QStringList expectedLines;
        for (const auto& n : expected) { expectedLines << describe(n.toObject()); }
        QCOMPARE(gotLines, expectedLines);
    }
    void harmonizedClipDropsHarmonySoItExpandsOnce() {
        const auto entry = oracle().at(0).toObject();
        const auto doc = nt::schema::Document::fromJson(entry.value(u"document").toObject());
        const auto clip = nt::schema::TimelineClip::fromJson(entry.value(u"clip").toObject());
        QVERIFY(nt::midi::isHarmonyActive(clip));
        const auto harmonized = nt::midi::harmonizedClip(clip, &doc);
        QVERIFY(harmonized.has_value());
        QVERIFY(!nt::midi::isHarmonyActive(*harmonized));
        QVERIFY(!harmonized->toJson().contains(u"harmony"));
        QCOMPARE(static_cast<qsizetype>(harmonized->notes->size()), entry.value(u"expected").toArray().size());
    }
    void playbackPlaysTheHarmonizedNotes() {
        const auto entry = oracle().at(0).toObject();
        const auto docJson = entry.value(u"document").toObject();
        const auto clipJson = entry.value(u"clip").toObject();
        const auto doc = nt::schema::Document::fromJson(docJson);
        const auto clip = nt::schema::TimelineClip::fromJson(clipJson);
        const auto expected = entry.value(u"expected").toArray().size();
        const double durationMs = clip.durationMsOr(0.0);
        const auto typed = nt::audio::vst::extractMidiNoteEvents(clip, 120.0, 48000.0, 0.0, durationMs, &doc);
        QCOMPARE(static_cast<qsizetype>(typed.size()), expected);
        const auto raw = nt::audio::vst::extractMidiNoteEvents(clipJson, 120.0, 48000.0, 0.0, durationMs, docJson);
        QCOMPARE(static_cast<qsizetype>(raw.size()), expected);
        // The arp's first step is A3 (chord root at octave 3), accented.
        QCOMPARE(typed.front().pitch, 57);
        QCOMPARE(typed.front().velocity, nt::midi::kHarmonyAccentVelocity);
    }
};

QTEST_GUILESS_MAIN(TestClipHarmony)
#include "tst_clipharmony.moc"
