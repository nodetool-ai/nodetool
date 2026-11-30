// The trim and timing edits on the typed document (src/edit/TimingEdits.h).
// Each row runs one edit on one fixture document and compares the result
// with the expected values in fixtures/timing-edits-expected.json. A parity
// test against the JSON edits produced those values, and the JSON edits are
// gone now. A no-op and a refusal have rows too: they return no root.
//
// Run with NT_WRITE_EXPECTED=1 to write the file again from the typed
// results, after a change that is meant to change them. Read the diff.
#include "app/EditRegistry.h"
#include "edit/ClipOps.h"
#include "edit/EditActions.h"
#include "edit/clipboard/RawDocument.h"
#include "edit/TimingEdits.h"
#include "model/DocumentEdit.h"

#include <QElapsedTimer>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QSet>
#include <QTest>

using namespace nt::edit;

namespace {

QJsonObject clip(const QString& id, const QString& track, double start, double duration,
                 const QString& mediaType = QStringLiteral("video")) {
    return {{"id", id},
            {"trackId", track},
            {"name", id},
            {"startMs", start},
            {"durationMs", duration},
            {"mediaType", mediaType},
            {"sourceType", "imported"},
            {"status", "generated"},
            {"versions", QJsonArray()}};
}

QJsonObject with(QJsonObject object, std::initializer_list<std::pair<QString, QJsonValue>> fields) {
    for (const auto& [key, value] : fields) { object.insert(key, value); }
    return object;
}

QJsonObject caption() {
    return {{"words", QJsonArray{QJsonObject{{"text", "one"}, {"startMs", 0}, {"endMs", 400}},
                                 QJsonObject{{"text", "two"}, {"startMs", 500}, {"endMs", 900}}}}};
}

QJsonArray sourceAnimation() {
    const QJsonArray keyframes{QJsonObject{{"t", 0}, {"value", 0}, {"sourceMs", 0}},
                               QJsonObject{{"t", 1}, {"value", 1}, {"sourceMs", 4000}, {"easing", "easeIn"}}};
    return {QJsonObject{{"id", "anim"},
                        {"role", "emphasis"},
                        {"preset", "custom"},
                        {"custom", QJsonObject{{"timeBase", "source"},
                                               {"curves", QJsonArray{QJsonObject{{"property", "opacity"},
                                                                                {"keyframes", keyframes}}}}}}}};
}

QJsonArray keyedAnimation() {
    const QJsonArray keyframes{QJsonObject{{"t", 0}, {"value", 0}}, QJsonObject{{"t", 0.5}, {"value", 1}}};
    return {QJsonObject{{"id", "keys"},
                        {"role", "emphasis"},
                        {"preset", "custom"},
                        {"durationMs", 2000},
                        {"params", QJsonObject{{"keyframed", true}}},
                        {"custom", QJsonObject{{"curves", QJsonArray{QJsonObject{{"property", "scale"},
                                                                                {"keyframes", keyframes}}}}}}}};
}

// One document that holds every case the rows need: links, an empty link, a
// group, locks, a loop, a remap, a caption, animations and still media.
QJsonObject fixture() {
    QJsonArray clips{
        // v1: a | c touch at 2000, so a roll has a neighbour. a links to b.
        with(clip("a", "v1", 0, 2000), {{"linkId", "L"}, {"inPointMs", 1000}, {"outPointMs", 3000}}),
        with(clip("b", "a1", 0, 2000, "audio"), {{"linkId", "L"}, {"inPointMs", 1000}, {"outPointMs", 3000}}),
        with(clip("c", "v1", 2000, 2000), {{"inPointMs", 500}, {"outPointMs", 2500}, {"caption", caption()}}),
        with(clip("d", "v1", 6000, 1000), {{"animations", sourceAnimation()}, {"inPointMs", 0}, {"outPointMs", 1000}}),
        with(clip("e", "v2", 1000, 2000), {{"inPointMs", 500}, {"outPointMs", 2500}, {"speedMultiplier", 2},
                                         {"animations", keyedAnimation()},
                                         {"paramCurves", QJsonArray{QJsonObject{{"property", "opacity"},
                                             {"keyframes", QJsonArray{QJsonObject{{"t", 0.25}, {"value", 1}}}}}}}}),
        with(clip("loop", "a1", 8000, 4000, "audio"), {{"loopLengthMs", 1000}, {"inPointMs", 0}, {"outPointMs", 1000}}),
        clip("g", "v2", 10000, 3000, "group"),
        with(clip("gc", "v2", 10500, 1000), {{"parentId", "g"}, {"inPointMs", 0}, {"outPointMs", 1000}}),
        with(clip("gc2", "v2", 12000, 1000), {{"parentId", "g"}, {"inPointMs", 200}, {"outPointMs", 1200}}),
        with(clip("lk", "v2", 15000, 1000), {{"locked", true}}),
        with(clip("lm", "v1", 15000, 1000), {{"linkId", "M"}}),
        with(clip("lm2", "v2", 17000, 1000), {{"linkId", "M"}, {"locked", true}}),
        clip("onlocked", "frozen", 0, 1000),
        with(clip("remap", "v1", 20000, 2000), {{"timeRemap", QJsonObject{{"keyframes", QJsonArray{
            QJsonObject{{"t", 0}, {"sourceMs", 0}}, QJsonObject{{"t", 1}, {"sourceMs", 4000}}}}}}}),
        with(clip("hold", "v1", 23000, 2000), {{"inPointMs", 300}, {"outPointMs", 2300}, {"timeRemap", QJsonObject{{"keyframes", QJsonArray{
            QJsonObject{{"t", 0}, {"sourceMs", 700}}, QJsonObject{{"t", 1}, {"sourceMs", 700}}}}}}}),
        with(clip("s1", "a2", 0, 2000, "audio"), {{"linkId", ""}}),
        with(clip("s2", "a2", 3000, 2000, "audio"), {{"linkId", ""}, {"inPointMs", 0}, {"outPointMs", 2000}}),
        clip("s3", "a2", 5500, 1000, "audio"),
        clip("img", "v3", 2000, 3000, "image"),
        clip("img2", "v3", 6000, 1000, "image"),
        with(clip("midi", "m1", 0, 4000, "midi"), {{"loopLengthMs", 2000}, {"inPointMs", 0},
            {"notes", QJsonArray{QJsonObject{{"id", "n1"}, {"pitch", 60}, {"startMs", 100}, {"durationMs", 300}, {"velocity", 100}}}}}),
    };
    QJsonArray tracks;
    for (const auto* id : {"v1", "v2", "v3"}) { tracks.append(QJsonObject{{"id", id}, {"type", "video"}}); }
    for (const auto* id : {"a1", "a2"}) { tracks.append(QJsonObject{{"id", id}, {"type", "audio"}}); }
    tracks.append(QJsonObject{{"id", "m1"}, {"type", "midi"}});
    tracks.append(QJsonObject{{"id", "frozen"}, {"type", "video"}, {"locked", true}});
    return {{"id", "doc"},
            {"name", "doc"},
            {"fps", 25},
            {"tempo", QJsonObject{{"bpm", 100}, {"offsetMs", 120}, {"timeSignature", QJsonObject{{"beatsPerBar", 4}, {"beatUnit", 4}}}}},
            {"clips", clips},
            {"tracks", tracks}};
}

// A loop unroll gives each new copy a random id. Name a new clip by its index.
QJsonObject withStableIds(QJsonObject doc, const QJsonObject& before) {
    QSet<QString> known;
    for (const auto& value : before.value("clips").toArray()) { known.insert(clipId(value.toObject())); }
    auto clips = doc.value("clips").toArray();
    for (qsizetype i = 0; i < clips.size(); ++i) {
        auto c = clips[i].toObject();
        if (!known.contains(clipId(c))) {
            c.insert("id", QStringLiteral("new-%1").arg(i));
            clips[i] = c;
        }
    }
    doc.insert("clips", clips);
    return doc;
}

QString expectedPath() { return QStringLiteral(NT_FIXTURES_DIR "/timing-edits-expected.json"); }
bool writing() { return qEnvironmentVariableIsSet("NT_WRITE_EXPECTED"); }

// One row: the error text, or the clip count and the clips that differ from the fixture, by index.
QJsonObject outcome(const nt::schema::Root& before, const nt::app::EditResult& result, const QString& error) {
    if (!error.isEmpty()) { return {{"error", error}}; }
    if (!result.error.isEmpty()) { return {{"error", result.error}}; }
    if (!result.root) { return {{"unchanged", true}}; }
    const auto raw = before->toJson();
    const auto old = raw.value("clips").toArray();
    const auto now = withStableIds(result.root->toJson(), raw).value("clips").toArray();
    QJsonObject changed;
    for (qsizetype i = 0; i < now.size(); ++i) {
        if (i >= old.size() || now[i] != old[i]) { changed.insert(QString::number(i), now[i]); }
    }
    return {{"count", now.size()}, {"clips", changed}};
}

QJsonObject& expectedRows() {
    static QJsonObject rows = [] {
        QFile file(expectedPath());
        if (writing() || !file.open(QIODevice::ReadOnly)) { return QJsonObject(); }
        return QJsonDocument::fromJson(file.readAll()).object();
    }();
    return rows;
}

using TypedFn = std::function<nt::app::EditResult(const nt::schema::Root&, const QJsonObject&)>;

void check(const TypedFn& typed, const QJsonObject& payload) {
    const auto root = std::make_shared<const nt::schema::Document>(nt::app::parseAndNormalizeDocument(fixture()));
    QString error;
    nt::app::EditResult result;
    try { result = typed(root, payload); } catch (const OpError& thrown) { error = thrown.what(); }
    const auto key = QString::fromLatin1(QTest::currentTestFunction()) + '/' + QString::fromLatin1(QTest::currentDataTag());
    const auto got = outcome(root, result, error);
    if (writing()) {
        expectedRows().insert(key, got);
    } else {
        QVERIFY2(expectedRows().contains(key), qPrintable("no expected row " + key));
        const auto want = expectedRows().value(key).toObject();
        QVERIFY2(got == want, qPrintable(QString::fromUtf8(QJsonDocument(got).toJson(QJsonDocument::Compact)) + "\nwant: " +
                                         QString::fromUtf8(QJsonDocument(want).toJson(QJsonDocument::Compact))));
    }
    // An unchanged clip keeps its box (D5).
    if (result.root) {
        for (std::size_t i = 0; i < std::min(result.root->clips.size(), root->clips.size()); ++i) {
            if (result.root->clips[i]->toJson() == root->clips[i]->toJson()) {
                QVERIFY2(&result.root->clips[i].get() == &root->clips[i].get(), qPrintable(root->clips[i]->id));
            }
        }
    }
}

void timingRows() {
    QTest::addColumn<QString>("name");
    QTest::addColumn<QJsonObject>("payload");
    const auto row = [](const char* label, const char* name, QJsonObject payload) {
        QTest::newRow(label) << QString::fromLatin1(name) << payload;
    };
    // move
    row("move linked", "moveClip", {{"clipId", "a"}, {"deltaMs", 500}});
    row("move linked before zero", "moveClip", {{"clipId", "a"}, {"deltaMs", -500}});
    row("move unlinked", "moveClip", {{"clipId", "a"}, {"deltaMs", 300}, {"linked", false}});
    row("move to track", "moveClip", {{"clipId", "d"}, {"deltaMs", 0}, {"toTrackId", "v2"}});
    row("move to audio track", "moveClip", {{"clipId", "d"}, {"deltaMs", 0}, {"toTrackId", "a1"}});
    row("move to locked track", "moveClip", {{"clipId", "d"}, {"deltaMs", 10}, {"toTrackId", "frozen"}});
    row("move group", "moveClip", {{"clipId", "g"}, {"deltaMs", 700}});
    row("move group to track", "moveClip", {{"clipId", "g"}, {"deltaMs", -200}, {"toTrackId", "v1"}});
    row("move locked unit", "moveClip", {{"clipId", "lm"}, {"deltaMs", 100}});
    row("move locked", "moveClip", {{"clipId", "lk"}, {"deltaMs", 100}});
    row("move missing", "moveClip", {{"clipId", "nope"}, {"deltaMs", 100}});
    row("move zero", "moveClip", {{"clipId", "d"}, {"deltaMs", 0}});
    row("move child", "moveClip", {{"clipId", "gc"}, {"deltaMs", 100}});
    row("selection", "moveSelectedClips", {{"clipId", "c"}, {"selectedIds", QJsonArray{"c", "d", "e"}}, {"deltaMs", 250}});
    row("selection clamp", "moveSelectedClips", {{"clipId", "d"}, {"selectedIds", QJsonArray{"c", "d", "e"}}, {"deltaMs", -5000}});
    row("selection to track", "moveSelectedClips", {{"clipId", "d"}, {"selectedIds", QJsonArray{"d"}}, {"deltaMs", 100}, {"toTrackId", "v3"}});
    row("selection locked primary", "moveSelectedClips", {{"clipId", "lk"}, {"selectedIds", QJsonArray{"lk", "d"}}, {"deltaMs", 100}});
    row("selection locked primary track", "moveSelectedClips", {{"clipId", "lk"}, {"selectedIds", QJsonArray{"lk", "d"}}, {"deltaMs", 100}, {"toTrackId", "v1"}});
    row("selection with group", "moveSelectedClips", {{"clipId", "d"}, {"selectedIds", QJsonArray{"d", "g"}}, {"deltaMs", 400}});
    row("selection group to locked", "moveSelectedClips", {{"clipId", "g"}, {"selectedIds", QJsonArray{"g"}}, {"deltaMs", 400}, {"toTrackId", "frozen"}});
    row("selection only clipId", "moveSelectedClips", {{"clipId", "e"}, {"deltaMs", 100}});
    row("nudge frames", "nudge", {{"clipId", "c"}, {"selectedIds", QJsonArray{"c", "d"}}, {"frames", 1}});
    row("nudge back", "nudge", {{"clipId", "d"}, {"selectedIds", QJsonArray{"d"}}, {"frames", -3}});
    row("nudge ms", "nudge", {{"clipId", "d"}, {"deltaMs", 40}});
    row("nudge group", "nudge", {{"clipId", "g"}, {"selectedIds", QJsonArray{"g"}}, {"frames", 2}});
    row("nudge missing", "nudge", {{"clipId", "nope"}, {"frames", 2}});
    // trim
    row("trim start grow", "trimClipStart", {{"clipId", "c"}, {"deltaMs", 300}});
    row("trim start shrink", "trimClipStart", {{"clipId", "c"}, {"deltaMs", -300}});
    row("trim start past source", "trimClipStart", {{"clipId", "c"}, {"deltaMs", 900}});
    row("trim start linked", "trimClipStart", {{"clipId", "a"}, {"deltaMs", -500}});
    row("trim start unlinked", "trimClipStart", {{"clipId", "a"}, {"deltaMs", -500}, {"linked", false}});
    row("trim start anim", "trimClipStart", {{"clipId", "d"}, {"deltaMs", -250}});
    row("trim start keys", "trimClipStart", {{"clipId", "e"}, {"deltaMs", -100}});
    row("trim start image", "trimClipStart", {{"clipId", "img"}, {"deltaMs", 500}});
    row("trim start loop", "trimClipStart", {{"clipId", "loop"}, {"deltaMs", -500}});
    row("trim start midi loop", "trimClipStart", {{"clipId", "midi"}, {"deltaMs", -100}});
    row("trim start remap", "trimClipStart", {{"clipId", "remap"}, {"deltaMs", -100}});
    row("trim start hold", "trimClipStart", {{"clipId", "hold"}, {"deltaMs", 500}});
    row("trim start group", "trimClipStart", {{"clipId", "g"}, {"deltaMs", -1000}});
    row("trim start locked", "trimClipStart", {{"clipId", "lm"}, {"deltaMs", -100}});
    row("trim start to zero", "trimClipStart", {{"clipId", "c"}, {"deltaMs", -2000}});
    row("trim end grow", "trimClipEnd", {{"clipId", "c"}, {"deltaMs", 400}});
    row("trim end max", "trimClipEnd", {{"clipId", "c"}, {"deltaMs", 4000}, {"maxSourceDurationMs", 3000}});
    row("trim end shrink", "trimClipEnd", {{"clipId", "a"}, {"deltaMs", -700}});
    row("trim end speed", "trimClipEnd", {{"clipId", "e"}, {"deltaMs", 300}, {"maxSourceDurationMs", 3000}});
    row("trim end loop", "trimClipEnd", {{"clipId", "loop"}, {"deltaMs", -3500}});
    row("trim end loop grow", "trimClipEnd", {{"clipId", "loop"}, {"deltaMs", 500}, {"maxSourceDurationMs", 1000}});
    row("trim end group", "trimClipEnd", {{"clipId", "g"}, {"deltaMs", -2500}});
    row("trim end anim", "trimClipEnd", {{"clipId", "d"}, {"deltaMs", 500}});
    row("trim end negative", "trimClipEnd", {{"clipId", "d"}, {"deltaMs", -1000}});
    row("trim end empty link", "trimClipEnd", {{"clipId", "s1"}, {"deltaMs", 500}});
    // ripple trim
    row("ripple end grow", "rippleTrimClipEnd", {{"clipId", "c"}, {"deltaMs", 500}});
    row("ripple end shrink", "rippleTrimClipEnd", {{"clipId", "a"}, {"deltaMs", -500}});
    row("ripple end max", "rippleTrimClipEnd", {{"clipId", "c"}, {"deltaMs", 900}, {"maxSourceDurationMs", 2800}});
    row("ripple start shrink", "rippleTrimClipStart", {{"clipId", "c"}, {"deltaMs", -500}});
    row("ripple start grow", "rippleTrimClipStart", {{"clipId", "c"}, {"deltaMs", 200}});
    row("ripple start unlinked", "rippleTrimClipStart", {{"clipId", "a"}, {"deltaMs", -500}, {"linked", false}});
    row("ripple sync lock off", "rippleTrimClipEnd", {{"clipId", "c"}, {"deltaMs", 500},
        {"syncLockOffTrackIds", QJsonArray{"v2", "a2"}}, {"untargetedTrackIds", QJsonArray{}}});
    row("ripple group", "rippleTrimClipEnd", {{"clipId", "g"}, {"deltaMs", -500}});
    row("ripple group start", "rippleTrimClipStart", {{"clipId", "g"}, {"deltaMs", -500}, {"maxSourceDurationMs", 5000}});
    row("ripple locked unit", "rippleTrimClipEnd", {{"clipId", "lm"}, {"deltaMs", 100}});
    row("ripple remap", "rippleTrimClipEnd", {{"clipId", "remap"}, {"deltaMs", 100}});
    row("ripple missing", "rippleTrimClipEnd", {{"clipId", "nope"}, {"deltaMs", 100}});
    // roll
    row("roll end", "rollClipEdge", {{"clipId", "a"}, {"edge", "end"}, {"deltaMs", 300}});
    row("roll end back", "rollClipEdge", {{"clipId", "a"}, {"edge", "end"}, {"deltaMs", -300}});
    row("roll start", "rollClipEdge", {{"clipId", "c"}, {"edge", "start"}, {"deltaMs", 200}});
    row("roll max", "rollClipEdge", {{"clipId", "a"}, {"edge", "end"}, {"deltaMs", 3000}, {"maxSourceDurationMs", 3500}});
    row("roll unlinked", "rollClipEdge", {{"clipId", "c"}, {"edge", "start"}, {"deltaMs", 200}, {"linked", false}});
    row("roll no neighbour", "rollClipEdge", {{"clipId", "d"}, {"edge", "end"}, {"deltaMs", 100}});
    row("roll too far", "rollClipEdge", {{"clipId", "a"}, {"edge", "end"}, {"deltaMs", -2500}});
    row("roll group", "rollClipEdge", {{"clipId", "gc"}, {"edge", "end"}, {"deltaMs", 100}});
    // rate stretch, slide, slip
    row("stretch end", "rateStretchClip", {{"clipId", "c"}, {"edge", "end"}, {"durationMs", 3000}});
    row("stretch start", "rateStretchClip", {{"clipId", "d"}, {"edge", "start"}, {"durationMs", 1500}});
    row("stretch linked", "rateStretchClip", {{"clipId", "a"}, {"edge", "end"}, {"durationMs", 1000}});
    row("stretch empty link", "rateStretchClip", {{"clipId", "s1"}, {"edge", "end"}, {"durationMs", 2500}});
    row("stretch min speed", "rateStretchClip", {{"clipId", "d"}, {"edge", "end"}, {"durationMs", 1e9}});
    row("stretch remap", "rateStretchClip", {{"clipId", "remap"}, {"edge", "end"}, {"durationMs", 1000}});
    row("stretch same", "rateStretchClip", {{"clipId", "c"}, {"edge", "end"}, {"durationMs", 2000}});
    row("slide", "slideClip", {{"clipId", "c"}, {"deltaMs", -300}});
    row("slide right", "slideClip", {{"clipId", "c"}, {"deltaMs", 300}});
    row("slide clamp", "slideClip", {{"clipId", "c"}, {"deltaMs", 9000}});
    row("slide image", "slideClip", {{"clipId", "img"}, {"deltaMs", 500}});
    row("slide linked", "slideClip", {{"clipId", "s2"}, {"deltaMs", -500}});
    row("slide locked", "slideClip", {{"clipId", "lm"}, {"deltaMs", 100}});
    row("slip", "slipClip", {{"clipId", "c"}, {"sourceDeltaMs", 200}});
    row("slip linked", "slipClip", {{"clipId", "a"}, {"sourceDeltaMs", -400}});
    row("slip clamp", "slipClip", {{"clipId", "a"}, {"sourceDeltaMs", 5000}, {"maxSourceDurationMs", 3500}});
    row("slip speed", "slipClip", {{"clipId", "e"}, {"sourceDeltaMs", 300}});
    row("slip image", "slipClip", {{"clipId", "img"}, {"sourceDeltaMs", 300}});
    row("slip remap", "slipClip", {{"clipId", "hold"}, {"sourceDeltaMs", 300}});
    row("slip missing", "slipClip", {{"clipId", "nope"}, {"sourceDeltaMs", 300}});
}

void speedRows() {
    QTest::addColumn<QJsonObject>("payload");
    const auto row = [](const char* label, QJsonObject payload) { QTest::newRow(label) << payload; };
    row("faster", {{"clipId", "c"}, {"speedMultiplier", 2}});
    row("slower overflow", {{"clipId", "c"}, {"speedMultiplier", 0.5}});
    row("linked", {{"clipId", "a"}, {"speedMultiplier", 0.25}});
    row("unlinked", {{"clipId", "a"}, {"speedMultiplier", 0.25}, {"linked", false}});
    row("empty link", {{"clipId", "s1"}, {"speedMultiplier", 0.5}});
    row("ripple", {{"clipId", "c"}, {"speedMultiplier", 0.5}, {"ripple", true}});
    row("ripple linked", {{"clipId", "a"}, {"speedMultiplier", 0.5}, {"ripple", true}});
    row("ripple sync off", {{"clipId", "c"}, {"speedMultiplier", 0.5}, {"ripple", true}, {"syncLockOffTrackIds", QJsonArray{"v3"}}});
    row("ripple empty link", {{"clipId", "s1"}, {"speedMultiplier", 0.5}, {"ripple", true}});
    row("caption", {{"clipId", "c"}, {"speedMultiplier", 4}});
    row("group", {{"clipId", "g"}, {"speedMultiplier", 2}});
    row("locked", {{"clipId", "lk"}, {"speedMultiplier", 2}});
    row("locked member", {{"clipId", "lm"}, {"speedMultiplier", 2}});
    row("remap", {{"clipId", "remap"}, {"speedMultiplier", 2}});
    row("zero", {{"clipId", "c"}, {"speedMultiplier", 0}});
    row("speed key", {{"clipId", "c"}, {"speed", 3}});
    row("missing", {{"clipId", "nope"}, {"speedMultiplier", 2}});
}

}  // namespace

class TestTimingEdits : public QObject {
    Q_OBJECT

private slots:
    void builtinEdits_data() { timingRows(); }
    void builtinEdits() {
        QFETCH(QString, name);
        QFETCH(QJsonObject, payload);
        check([name](const nt::schema::Root& root, const QJsonObject& p) { return timing::builtinEdit(name, root, p); }, payload);
    }
    void overrideEdits_data() { timingRows(); }
    void overrideEdits() {
        QFETCH(QString, name);
        QFETCH(QJsonObject, payload);
        check([name](const nt::schema::Root& root, const QJsonObject& p) { return timing::overrideEdit(name, root, p); }, payload);
    }
    void speedDialog_data() { speedRows(); }
    void speedDialog() {
        QFETCH(QJsonObject, payload);
        check(timing::setClipSpeed, payload);
    }
    void inspectorSpeed_data() { speedRows(); }
    void inspectorSpeed() {
        QFETCH(QJsonObject, payload);
        check(timing::setClipSpeedInspector, payload);
    }
    void clipsSpeed_data() {
        QTest::addColumn<QJsonObject>("payload");
        QTest::newRow("two") << QJsonObject{{"clipIds", QJsonArray{"c", "d"}}, {"speedMultiplier", 0.5}, {"ripple", true}};
        QTest::newRow("linked") << QJsonObject{{"clipIds", QJsonArray{"a", "b", "s1"}}, {"speedMultiplier", 2}};
        QTest::newRow("none") << QJsonObject{{"clipIds", QJsonArray{"lk"}}, {"speedMultiplier", 2}};
    }
    void clipsSpeed() {
        QFETCH(QJsonObject, payload);
        check(timing::setClipsSpeed, payload);
    }
    void musicTrim_data() {
        QTest::addColumn<QJsonObject>("payload");
        const auto row = [](const char* label, QJsonObject payload) { QTest::newRow(label) << payload; };
        row("head", {{"clipId", "c"}, {"startMs", 1800}});
        row("head linked", {{"clipId", "a"}, {"startMs", 300}});
        row("head loop", {{"clipId", "loop"}, {"startMs", 9500}});
        row("head midi loop", {{"clipId", "midi"}, {"startMs", 100}});
        row("tail ms", {{"clipId", "c"}, {"endMs", 3500}});
        row("tail bar", {{"clipId", "d"}, {"atBar", 4}});
        row("tail duration", {{"clipId", "d"}, {"durationMs", 500}});
        row("tail loop", {{"clipId", "loop"}, {"endMs", 9000}});
        row("tail max", {{"clipId", "c"}, {"endMs", 9000}, {"maxSourceDurationMs", 3000}});
        row("by name", {{"clip", "d"}, {"endMs", 6500}});
        row("unlinked", {{"clipId", "a"}, {"endMs", 1000}, {"linked", false}});
        row("locked", {{"clipId", "lk"}, {"endMs", 15500}});
        row("locked member", {{"clipId", "lm"}, {"endMs", 15500}});
        row("missing", {{"clipId", "nope"}, {"endMs", 1}});
        row("bar and ms", {{"clipId", "c"}, {"atBar", 2}, {"startMs", 1}});
        row("duration and edge", {{"clipId", "c"}, {"durationMs", 100}, {"endMs", 1}});
        row("same", {{"clipId", "c"}, {"endMs", 4000}});
        row("non-positive", {{"clipId", "c"}, {"endMs", 1000}});
    }
    void musicTrim() {
        QFETCH(QJsonObject, payload);
        check([](const nt::schema::Root& root, const QJsonObject& p) {
            return nt::app::EditResult{timing::trimMusicClip(root, p), {}};
        }, payload);
    }

    // A local benchmark, run with NT_TIMING_BENCH=1: each edit 100 times on
    // a document with 1000 clips, through the old JSON adapter (the op layer
    // that the JSON edit called) and through the typed edit.
    void benchmark_data() {
        QTest::addColumn<QString>("name");
        QTest::addColumn<QJsonObject>("payload");
        QTest::newRow("trimClipEnd") << QStringLiteral("trimClipEnd") << QJsonObject{{"clipId", "c500"}, {"deltaMs", -1}};
        QTest::newRow("rippleTrimClipEnd") << QStringLiteral("rippleTrimClipEnd") << QJsonObject{{"clipId", "c500"}, {"deltaMs", -1}};
        QTest::newRow("rollClipEdge") << QStringLiteral("rollClipEdge") << QJsonObject{{"clipId", "c500"}, {"edge", "end"}, {"deltaMs", -1}};
        QTest::newRow("moveClip") << QStringLiteral("moveClip") << QJsonObject{{"clipId", "c500"}, {"deltaMs", 1}};
    }
    void benchmark() {
        if (!qEnvironmentVariableIsSet("NT_TIMING_BENCH")) { QSKIP("Set NT_TIMING_BENCH=1 to run the benchmark."); }
        QFETCH(QString, name);
        QFETCH(QJsonObject, payload);
        QJsonArray clips;
        QJsonArray tracks;
        for (int t = 0; t < 10; ++t) { tracks.append(QJsonObject{{"id", QStringLiteral("t%1").arg(t)}, {"type", "video"}}); }
        for (int i = 0; i < 1000; ++i) {
            clips.append(QJsonObject{{"id", QStringLiteral("c%1").arg(i)}, {"trackId", QStringLiteral("t%1").arg(i % 10)},
                                     {"name", "clip"}, {"startMs", (i / 10) * 1000.0}, {"durationMs", 1000}, {"inPointMs", 500},
                                     {"outPointMs", 1500}, {"mediaType", "video"}, {"sourceType", "imported"},
                                     {"status", "generated"}, {"versions", QJsonArray()}});
        }
        const QJsonObject raw{{"id", "doc"}, {"clips", clips}, {"tracks", tracks}};
        const nt::app::Edit typed = TypedFn([name](const nt::schema::Root& root, const QJsonObject& p) {
            return timing::overrideEdit(name, root, p);
        });
        // The JSON edit as it was registered: the op layer on the whole document.
        const nt::app::Edit json = [name](QJsonObject doc, const QJsonObject& p) {
            auto editDoc = structure::editDocument(doc);
            const auto id = p.value("clipId").toString();
            const double delta = p.value("deltaMs").toDouble();
            ClipList next;
            if (name == u"trimClipEnd") { next = trimClipEnd(editDoc, id, delta, std::nullopt, true); }
            else if (name == u"rippleTrimClipEnd") { next = rippleTrimClipEnd(editDoc, id, delta, std::nullopt, true); }
            else if (name == u"rollClipEdge") { next = rollClipEdge(editDoc, id, "end", delta, std::nullopt, true); }
            else { next = moveClip(editDoc, id, delta, {}, true); }
            return structure::withClips(std::move(doc), next);
        };
        for (const auto* label : {"json", "typed"}) {
            const auto& edit = QByteArray(label) == "json" ? json : typed;
            auto root = std::make_shared<const nt::schema::Document>(nt::app::parseAndNormalizeDocument(raw));
            std::vector<double> times;
            nt::app::resetJsonEditAdapterCount();
            std::size_t newBoxes = 0;
            for (int i = 0; i < 100; ++i) {
                QElapsedTimer timer;
                timer.start();
                const auto next = edit(root, payload).root;
                times.push_back(double(timer.nsecsElapsed()) / 1e6);
                QVERIFY(next);
                for (std::size_t c = 0; c < next->clips.size(); ++c) {
                    newBoxes += &next->clips[c].get() != &root->clips[c].get();
                }
                root = next;
            }
            std::sort(times.begin(), times.end());
            qInfo().noquote() << QStringLiteral("BENCH %1 %2 p50=%3ms max=%4ms adapterRuns=%5 newClipBoxesPerStep=%6")
                                     .arg(name, QString::fromLatin1(label)).arg(times[50], 0, 'f', 3).arg(times.back(), 0, 'f', 3)
                                     .arg(nt::app::jsonEditAdapterCount()).arg(double(newBoxes) / 100.0);
        }
    }

    void cleanupTestCase() {
        if (!writing()) { return; }
        QFile file(expectedPath());
        QVERIFY(file.open(QIODevice::WriteOnly | QIODevice::Truncate));
        file.write(QJsonDocument(expectedRows()).toJson(QJsonDocument::Indented));
    }
};

QTEST_GUILESS_MAIN(TestTimingEdits)
#include "tst_timingedits.moc"
