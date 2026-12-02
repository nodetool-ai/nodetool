// The instrument edits on the typed document: setTrackInstrument(State), the
// bass, wavetable, modal, sampler and built-in instrument edits. Each row runs
// one edit on one fixture document, and compares the typed result with the
// expected values in fixtures/instrument-edits-expected.json. A parity test
// against the JSON edits produced those values, and the JSON edits are gone
// now. A no-op and a refusal have rows too: they return no root.
//
// Run with NT_WRITE_EXPECTED=1 to write the file again from the typed
// results, after a change that is meant to change them. Read the diff.
#include "audio/vst/VstEdits.h"
#include "midi/BassSynthPresets.h"
#include "midi/InstrumentEdits.h"
#include "midi/InstrumentTypedEdits.h"
#include "midi/MultisampleSampler.h"
#include "midi/SamplerEdits.h"
#include "midi/WavetableEdits.h"
#include "midi/WavetablePresets.h"
#include "midi/modal/ModalEdits.h"
#include "midi/modal/ModalPresets.h"
#include "model/DocumentEdit.h"

#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QTest>

using namespace nt::midi;

namespace {

QJsonObject track(const QString& id, const QString& type, QJsonObject instrument = {}, bool locked = false) {
    QJsonObject t{{"id", id}, {"name", id}, {"type", type}, {"index", 0}, {"visible", true}, {"locked", locked}};
    if (!instrument.isEmpty()) { t.insert("instrument", instrument); }
    return t;
}

QJsonObject zone(const QString& id, const QString& asset) {
    return {{"id", id}, {"name", id}, {"assetId", asset}, {"rootNote", 60}, {"lowNote", 0}, {"highNote", 127}};
}

QJsonObject fixture() {
    SamplerInstrumentSpec spec;
    SamplerZoneSpec a;
    a.id = "z1"; a.name = "one"; a.assetId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    SamplerZoneSpec b;
    b.id = "z2"; b.name = "two"; b.mediaPath = "kick.wav"; b.lowNote = 10; b.highNote = 20;
    spec.zones = {a, b};
    const QString bassPreset = bassPresetIds().value(1);
    const QString wtPreset = wavetablePresetIds().value(1);
    const QString modalPreset = modalPresetIds().value(1);
    QJsonArray tracks{
        track("none", "midi"),
        track("bass", "midi", bassParamsToJson(findBassPreset(bassPreset.toStdString())->params, bassPreset)),
        track("wt", "midi", wavetableParamsToJson(findWavetablePreset(wtPreset.toStdString())->params, wtPreset)),
        track("modal", "midi", modalParamsToJson(findModalPreset(modalPreset.toStdString())->params, modalPreset)),
        track("sampler", "midi", samplerSpecToJson(spec)),
        track("empty-sampler", "midi", samplerSpecToJson(SamplerInstrumentSpec{})),
        track("vst", "midi", {{"type", "vst"}, {"plugin", QJsonObject{{"id", "p"}, {"name", "P"}}}, {"state", "AAAA"}, {"gainDb", 0}}),
        track("vst-nostate", "midi", {{"type", "vst"}, {"gainDb", 0}}),
        track("drum", "midi", builtinInstrument("drum")),
        track("sub", "midi", builtinInstrument("subtractive")),
        track("locked", "midi", builtinInstrument("drum"), true),
        track("audio", "audio"),
        track("lockedbass", "midi", bassParamsToJson(findBassPreset(bassPreset.toStdString())->params, bassPreset), true),
    };
    return {{"id", "doc"}, {"name", "doc"}, {"fps", 30}, {"clips", QJsonArray()}, {"tracks", tracks}};
}

QString dump(const QJsonValue& v) {
    return QString::fromUtf8(QJsonDocument(v.isArray() ? QJsonDocument(v.toArray()) : QJsonDocument(v.toObject())).toJson(QJsonDocument::Compact));
}

using TypedFn = nt::app::EditResult (*)(const nt::schema::Root&, const QJsonObject&);
struct Edit { const char* name; TypedFn typed; };

const Edit kEdits[] = {
    {"setTrackInstrument", nt::audio::vst::setTrackInstrument},
    {"setTrackInstrumentState", nt::audio::vst::setTrackInstrumentState},
    {"bass.setPreset", setBassPresetEdit},
    {"bass.setParams", setBassParamsEdit},
    {"instrument.setBuiltin", setBuiltinInstrumentEdit},
    {"sampler.setParams", setSamplerParamsEdit},
    {"sampler.setZones", setSamplerZonesEdit},
    {"sampler.addZone", addSamplerZoneEdit},
    {"sampler.updateZone", updateSamplerZoneEdit},
    {"sampler.removeZone", removeSamplerZoneEdit},
    {"wavetable.setPreset", setWavetablePresetEdit},
    {"wavetable.setParams", setWavetableParamsEdit},
    {"modal.setPreset", setModalPresetEdit},
    {"modal.setParams", setModalParamsEdit},
};

QString expectedPath() { return QStringLiteral(NT_FIXTURES_DIR "/instrument-edits-expected.json"); }
bool writing() { return qEnvironmentVariableIsSet("NT_WRITE_EXPECTED"); }

QJsonObject& expectedRows() {
    static QJsonObject rows = [] {
        QFile file(expectedPath());
        if (writing() || !file.open(QIODevice::ReadOnly)) { return QJsonObject(); }
        return QJsonDocument::fromJson(file.readAll()).object();
    }();
    return rows;
}

// One row: the tracks that differ from the fixture, by index, or "unchanged".
QJsonObject outcome(const nt::schema::Root& before, const nt::app::EditResult& result) {
    if (!result.error.isEmpty()) { return {{"error", result.error}}; }
    if (!result.root) { return {{"unchanged", true}}; }
    const auto old = before->toJson().value("tracks").toArray();
    const auto now = result.root->toJson().value("tracks").toArray();
    QJsonObject changed;
    for (qsizetype i = 0; i < now.size(); ++i) {
        if (i >= old.size() || now[i] != old[i]) { changed.insert(QString::number(i), now[i]); }
    }
    return {{"count", now.size()}, {"tracks", changed}};
}

void check(const Edit& edit, const QJsonObject& payload) {
    const auto root = std::make_shared<const nt::schema::Document>(nt::app::parseAndNormalizeDocument(fixture()));
    const auto actual = edit.typed(root, payload);
    const auto got = outcome(root, actual);
    const QString key = QStringLiteral("%1 | %2").arg(QLatin1String(edit.name), QLatin1String(QTest::currentDataTag()));
    if (writing()) {
        expectedRows().insert(key, got);
        return;
    }
    QVERIFY2(expectedRows().contains(key), qPrintable(key + ": no expected row"));
    const auto want = expectedRows().value(key).toObject();
    QVERIFY2(got == want, qPrintable(key + "\n typed: " + dump(got) + "\n want:  " + dump(want)));
    // An unchanged track keeps its box (D5).
    if (actual.root) {
        for (std::size_t i = 0; i < std::min(actual.root->tracks.size(), root->tracks.size()); ++i) {
            if (actual.root->tracks[i]->toJson() == root->tracks[i]->toJson()) {
                QVERIFY2(&actual.root->tracks[i].get() == &root->tracks[i].get(), qPrintable(root->tracks[i]->id));
            }
        }
    }
}

QJsonObject on(const char* trackId, QJsonObject payload = {}) {
    payload.insert("trackId", trackId);
    return payload;
}

}  // namespace

class TstInstrumentEdits : public QObject {
    Q_OBJECT
private slots:
    void rows_data() {
        QTest::addColumn<int>("edit");
        QTest::addColumn<QJsonObject>("payload");
        int index = 0;
        const auto row = [&index](const char* label, QJsonObject payload) {
            QTest::newRow(label) << index << payload;
        };
        const char* const targets[] = {"none", "bass", "wt", "modal", "sampler", "empty-sampler", "vst", "vst-nostate", "drum",
                                       "sub", "locked", "audio", "lockedbass", "missing", ""};
        const QJsonObject vst{{"type", "vst"}, {"plugin", QJsonObject{{"id", "q"}, {"name", "Q"}}}, {"gainDb", -3}};
        const QJsonObject params{{"cutoffHz", 900}, {"resonance", 0.3}, {"waveform", "square"}, {"gainDb", -6}, {"semitones", 5.4},
                                 {"hardSync", true}, {"subOctave", -1}, {"attackMs", 9999}, {"slideMs", 20}};
        // setTrackInstrument
        index = 0;
        for (const auto* id : targets) { row(qPrintable(QStringLiteral("vst-set %1").arg(id)), on(id, {{"instrument", vst}})); }
        row("vst-set same", on("vst", {{"instrument", QJsonObject{{"type", "vst"}, {"plugin", QJsonObject{{"id", "p"}, {"name", "P"}}}, {"state", "AAAA"}, {"gainDb", 0}}}}));
        row("vst-set no type", on("none", {{"instrument", QJsonObject{{"gainDb", 1}}}}));
        row("vst-set absent", on("none"));
        row("vst-set other type", on("bass", {{"instrument", builtinInstrument("drum")}}));
        // setTrackInstrumentState
        index = 1;
        for (const auto* id : targets) { row(qPrintable(QStringLiteral("state %1").arg(id)), on(id, {{"state", "BBBB"}})); }
        row("state same", on("vst", {{"state", "AAAA"}}));
        row("state clear", on("vst", {{"state", ""}}));
        row("state clear again", on("vst-nostate", {{"state", ""}}));
        row("state null", on("vst", {{"state", QJsonValue::Null}}));
        row("state number", on("vst", {{"state", 4}}));
        // bass.setPreset
        index = 2;
        for (const auto* id : targets) { row(qPrintable(QStringLiteral("bass-preset %1").arg(id)), on(id, {{"preset", bassPresetIds().value(0)}})); }
        row("bass-preset same", on("bass", {{"preset", bassPresetIds().value(1)}}));
        row("bass-preset unknown", on("none", {{"preset", "nope"}}));
        row("bass-preset empty", on("none", {{"preset", ""}}));
        // bass.setParams
        index = 3;
        for (const auto* id : targets) { row(qPrintable(QStringLiteral("bass-params %1").arg(id)), on(id, params)); }
        row("bass-params none valid", on("bass", {{"foo", 1}}));
        row("bass-params same", on("bass", {{"cutoffHz", 20000}}));
        row("bass-params nan type", on("bass", {{"cutoffHz", "x"}}));
        // instrument.setBuiltin
        index = 4;
        for (const auto* id : targets) { row(qPrintable(QStringLiteral("builtin %1").arg(id)), on(id, {{"type", "sampler"}})); }
        for (const auto* type : {"drum", "bass", "wavetable", "modal", "subtractive", "sampler", "nope"}) {
            row(qPrintable(QStringLiteral("builtin type %1").arg(type)), on("none", {{"type", type}}));
        }
        row("builtin drum uzu", on("none", {{"type", "drum"}, {"preset", "uzu"}}));
        row("builtin drum bad kit", on("none", {{"type", "drum"}, {"preset", "x"}}));
        row("builtin same", on("drum", {{"type", "drum"}}));
        row("builtin bass preset", on("none", {{"type", "bass"}, {"preset", bassPresetIds().value(2)}}));
        row("builtin sub preset", on("none", {{"type", "subtractive"}, {"preset", "x"}}));
        // sampler.setParams
        index = 5;
        const QJsonObject sp{{"oneShot", true}, {"attackMs", 12}, {"sustain", 3}, {"voiceLimit", 99}, {"gainDb", -4}, {"pitchBendRange", 7}};
        for (const auto* id : targets) { row(qPrintable(QStringLiteral("sampler-params %1").arg(id)), on(id, sp)); }
        row("sampler-params nothing", on("sampler", {{"foo", 1}}));
        row("sampler-params nothing empty", on("empty-sampler", {{"foo", 1}}));
        row("sampler-params same", on("sampler", {{"oneShot", false}}));
        // sampler.setZones
        index = 6;
        const QJsonArray zones{zone("n1", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"), QJsonObject{{"id", "n2"}, {"mediaPath", "snare.wav"}, {"rootNote", 200}}};
        for (const auto* id : targets) { row(qPrintable(QStringLiteral("sampler-zones %1").arg(id)), on(id, {{"zones", zones}})); }
        row("sampler-zones bad", on("sampler", {{"zones", QJsonArray{QJsonObject{{"id", "x"}}}}}));
        row("sampler-zones not array", on("sampler", {{"zones", 3}}));
        row("sampler-zones empty", on("sampler", {{"zones", QJsonArray()}}));
        row("sampler-zones same", on("sampler", {{"zones", QJsonArray{zone("z1", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
            QJsonObject{{"id", "z2"}, {"name", "two"}, {"mediaPath", "kick.wav"}, {"lowNote", 10}, {"highNote", 20}}}}}));
        // sampler.addZone
        index = 7;
        const QJsonObject add{{"id", "new1"}, {"name", "Hit"}, {"assetId", "cccccccccccccccccccccccccccccccc"}, {"rootNote", 64},
                              {"lowNote", 70}, {"highNote", 50}, {"gainDb", -80}, {"loopMode", "loop"}, {"loopStart", 0.7}, {"loopEnd", 0.2}};
        for (const auto* id : targets) { row(qPrintable(QStringLiteral("sampler-add %1").arg(id)), on(id, add)); }
        row("sampler-add no source", on("sampler", {{"id", "new2"}}));
        row("sampler-add media path", on("sampler", {{"id", "new3"}, {"mediaPath", "x.wav"}}));
        row("sampler-add duplicate id", on("sampler", {{"id", "z1"}, {"mediaPath", "x.wav"}}));
        // sampler.updateZone
        index = 8;
        const QJsonObject upd{{"zoneId", "z1"}, {"name", "renamed"}, {"lowNote", 90}, {"gainDb", 20}, {"loopMode", "inherit"}, {"loopEnd", 0.5}};
        for (const auto* id : targets) { row(qPrintable(QStringLiteral("sampler-update %1").arg(id)), on(id, upd)); }
        row("sampler-update no zone", on("sampler", {{"zoneId", "nope"}, {"name", "x"}}));
        row("sampler-update empty zone id", on("sampler", {{"zoneId", ""}, {"name", "x"}}));
        row("sampler-update nothing", on("sampler", {{"zoneId", "z2"}}));
        row("sampler-update clear source", on("sampler", {{"zoneId", "z1"}, {"assetId", ""}}));
        row("sampler-update loop null", on("sampler", {{"zoneId", "z2"}, {"loopMode", QJsonValue::Null}}));
        // sampler.removeZone
        index = 9;
        for (const auto* id : targets) { row(qPrintable(QStringLiteral("sampler-remove %1").arg(id)), on(id, {{"zoneId", "z2"}})); }
        row("sampler-remove missing zone", on("sampler", {{"zoneId", "nope"}}));
        row("sampler-remove empty id", on("sampler", {{"zoneId", ""}}));
        // wavetable.setPreset
        index = 10;
        for (const auto* id : targets) { row(qPrintable(QStringLiteral("wt-preset %1").arg(id)), on(id, {{"preset", wavetablePresetIds().value(0)}})); }
        row("wt-preset same", on("wt", {{"preset", wavetablePresetIds().value(1)}}));
        row("wt-preset unknown", on("none", {{"preset", "nope"}}));
        // wavetable.setParams
        index = 11;
        const QJsonObject wp{{"oscA.on", true}, {"oscA.pos", 0.4}, {"oscB.octave", 9}, {"filterType", "hp12"}, {"cutoffHz", 700}, {"subLevel", 0.3},
                             {"noiseType", 2}, {"lfoShape", "saw"}, {"gainDb", -10}, {"mono", true}, {"ampAttackMs", 0.5}, {"env1.s", 0.2},
                             {"filter.env", 4}, {"master.pitchBendRange", 3}, {"sub.octave", -1}};
        for (const auto* id : targets) { row(qPrintable(QStringLiteral("wt-params %1").arg(id)), on(id, wp)); }
        row("wt-params nothing", on("wt", {{"foo", 1}}));
        row("wt-params filter none", on("wt", {{"filterType", "none"}}));
        row("wt-params filter on", on("wt", {{"filterOn", true}}));
        row("wt-params sub level 0", on("wt", {{"subLevel", 0}}));
        row("wt-params noise level", on("wt", {{"noiseLevel", 0.5}}));
        // modal.setPreset
        index = 12;
        for (const auto* id : targets) { row(qPrintable(QStringLiteral("modal-preset %1").arg(id)), on(id, {{"preset", modalPresetIds().value(0)}})); }
        row("modal-preset same", on("modal", {{"preset", modalPresetIds().value(1)}}));
        row("modal-preset unknown", on("none", {{"preset", "nope"}}));
        // modal.setParams
        index = 13;
        const QJsonObject mp{{"malletMix", 0.6}, {"noiseFilterMode", "lp"}, {"aModel", "beam"}, {"aPartials", 9}, {"bOn", true}, {"bRatio", 2},
                             {"coupling", "ab"}, {"gainDb", -9}, {"polyphony", 99}, {"stereoizer", true}, {"aDecay", 0}};
        for (const auto* id : targets) { row(qPrintable(QStringLiteral("modal-params %1").arg(id)), on(id, mp)); }
        row("modal-params nothing", on("modal", {{"foo", 1}}));
        row("modal-params nothing on none", on("none", {{"foo", 1}}));
        row("modal-params no change", on("modal", {{"gainDb", 1000}, {"polyphony", 1000}}));
        row("modal-params bad enum", on("none", {{"aModel", "nope"}}));
        row("modal-params model ratio", on("none", {{"aModel", "marimba"}, {"aRatio", 3}}));
    }
    void cleanupTestCase() {
        if (!writing()) { return; }
        QFile file(expectedPath());
        QVERIFY(file.open(QIODevice::WriteOnly | QIODevice::Truncate));
        file.write(QJsonDocument(expectedRows()).toJson(QJsonDocument::Indented));
    }
    void rows() {
        QFETCH(int, edit);
        QFETCH(QJsonObject, payload);
        check(kEdits[edit], payload);
    }
};

QTEST_APPLESS_MAIN(TstInstrumentEdits)
#include "tst_instrumentedits.moc"
