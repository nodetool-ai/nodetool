// The step pattern ops on the typed document (src/midi/PatternOps.h). Each row
// runs one op on one fixture document and compares the typed result with the
// expected values in fixtures/step-pattern-ops-expected.json: ok, the error,
// the tool result and the clips and tracks that changed. A parity test against
// the JSON ops produced those values, and the JSON ops are gone now. A refusal
// and a no-op have rows too: they return no root.
//
// Run with NT_WRITE_EXPECTED=1 to write the file again from the typed results,
// after a change that is meant to change them. Read the diff.
#include "midi/PatternExpand.h"
#include "midi/PatternOps.h"
#include "midi/StepPatternTyped.h"
#include "model/DocumentEdit.h"

#include <QCoreApplication>
#include <QElapsedTimer>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QTest>

#include <algorithm>
#include <vector>

using namespace nt::midi;

namespace {

QJsonObject normPat(const QJsonObject& partial = {}) {
    return typed::normalizePattern(nt::schema::StepPattern::fromJson(partial)).toJson();
}


QJsonArray steps(const QString& on, const QJsonObject& extra = {}) {
    QJsonArray out;
    for (const QChar c : on) {
        QJsonObject step;
        if (c == u'x') { step = extra; step.insert("on", true); }
        if (c == u'X') { step = QJsonObject{{"on", true}, {"velocity", 120}, {"note", 2}, {"octave", 4}}; }
        if (c == u'c') { step = QJsonObject{{"on", true}, {"chance", 50}, {"condition", QJsonObject{{"type", "recurrence"}, {"cycles", 4}, {"iteration", 2}}}}; }
        if (c == u'r') { step = QJsonObject{{"on", true}, {"stepRate", "1/32"}, {"repeat", 3}}; }
        if (c == u'v') { step = QJsonObject{{"on", true}, {"value", 64}}; }
        out.append(step);
    }
    return out;
}

QJsonObject row(const QString& id, const QJsonObject& assignment, const QString& on, const QJsonObject& more = {}) {
    QJsonObject r{{"id", id}, {"assignment", assignment}, {"steps", steps(on)}};
    for (auto it = more.begin(); it != more.end(); ++it) r.insert(it.key(), it.value());
    return r;
}

QJsonObject note(int pitch) { return {{"type", "note"}, {"pitch", pitch}}; }
QJsonObject melodic(int pitch) { return {{"type", "melodic"}, {"pitch", pitch}}; }
QJsonObject kit(int pad) { return {{"type", "kit"}, {"pad", pad}}; }
QJsonObject cc(int number) { return {{"type", "automation"}, {"target", QJsonObject{{"kind", "cc"}, {"cc", number}}}}; }

QJsonObject patternClip(const QString& id, const QString& trackId, const QString& name, double startMs, const QJsonObject& pattern,
                        const QJsonObject& more = {}) {
    QJsonObject clip{{"id", id}, {"trackId", trackId}, {"name", name}, {"startMs", startMs}, {"durationMs", 4000}, {"inPointMs", 0},
                     {"outPointMs", 4000}, {"mediaType", "midi"}, {"sourceType", "imported"}, {"status", "generated"},
                     {"locked", false}, {"versions", QJsonArray()}, {"pattern", normPat(pattern)}};
    for (auto it = more.begin(); it != more.end(); ++it) clip.insert(it.key(), it.value());
    return clip;
}

QJsonObject track(const QString& id, const QString& name, const QString& type, int index, const QJsonObject& more = {}) {
    QJsonObject t{{"id", id}, {"name", name}, {"type", type}, {"index", index}, {"visible", true}, {"locked", false}};
    for (auto it = more.begin(); it != more.end(); ++it) t.insert(it.key(), it.value());
    return t;
}

// Tracks: video, a drum kit, keys, a sampler, a chord track, a locked track and a track with a template.
// Clips: drum, melodic (mono), keyed, plain MIDI, locked, on a locked track, sampler and empty patterns.
QJsonObject fixture() {
    const QJsonObject drum{{"type", "drum"}, {"baseNote", 36},
                           {"pads", QJsonArray{QJsonObject{{"name", "Kick"}}, QJsonObject{{"name", "Snare"}}, QJsonObject{{"name", "Hat"}}}}};
    const QJsonObject sampler{{"type", "sampler"}, {"oneShot", true},
                              {"zones", QJsonArray{QJsonObject{{"name", "Vox"}, {"rootNote", 60}}, QJsonObject{{"name", "Hit"}, {"rootNote", 62}}}}};
    const QJsonArray effects{QJsonObject{{"id", "abcdef0123456789abcdef0123456789"}, {"type", "gain"}, {"gainDb", 0}}};
    const QJsonObject tpl{{"name", "Tpl"}, {"lengthSteps", 8}, {"rows", QJsonArray{row("r1", note(48), "x.......")}}};
    const QJsonArray tracks{
        track("tv", "Video", "video", 0),
        track("td", "Drums", "midi", 1, {{"instrument", drum}, {"effects", effects}, {"musicRole", "drums"}}),
        track("tk", "Keys", "midi", 2, {{"volumeDb", -3}, {"pan", 0.25}}),
        track("ts", "Samp", "midi", 3, {{"instrument", sampler}}),
        track("tc", "Chords", "chord", 4, {{"chords", QJsonArray{QJsonObject{{"id", "ch1"}, {"startTick", 0}, {"durationTick", 3840}, {"root", 2}, {"quality", "min"}, {"inversion", 0}}}}}),
        track("tl", "Locked", "midi", 5, {{"locked", true}}),
        track("tt", "Tmpl", "midi", 6, {{"stepTemplate", normPat(tpl)}}),
        track("te", "Empty", "midi", 7),
    };
    const QJsonObject drums{{"name", "Beat"}, {"seed", 7}, {"rows", QJsonArray{
        row("r1", kit(0), "x...x...X...x..c"),
        row("r2", kit(1), "....x..r....x...", {{"name", "Snare Hit"}, {"color", "#ff0000"}}),
        row("r3", note(42), "x.x.x.x.x.x.x.x.", {{"solo", true}}),
        row("r4", cc(74), "v...v...v...v...", {{"subrows", QJsonArray{"value"}}}),
        row("r5", QJsonObject{{"type", "automation"}, {"target", QJsonObject{{"kind", "device"}, {"deviceId", "abcdef0123456789abcdef0123456789"}, {"param", "gainDb"}}}},
            "v.......v.......")}}};
    const QJsonObject keys{{"name", "Lead"}, {"mono", true}, {"lengthSteps", 8}, {"stepRate", "1/8"}, {"rows", QJsonArray{
        row("r1", melodic(60), "X..x..x.", {{"lengthSteps", 6}, {"loopEnd", 5}}),
        row("r2", note(64), "..x..x..", {{"playback", "pingPong"}}),
        row("r3", QJsonObject{{"type", "automation"}, {"target", QJsonObject{{"kind", "pitchBend"}}}}, "v...v...")}}};
    const QJsonObject keyed{{"name", "Keyed"}, {"pitchSource", "key"}, {"scaleQuantize", true}, {"scale", "minor"},
                            {"key", QJsonObject{{"tonic", 2}, {"mode", "minor"}}}, {"rowSort", "typeAndNoteAsc"}, {"rows", QJsonArray{
        row("a", note(61), "x...x...x...x..."), row("b", note(67), "..x...x...x...x.")}}};
    const QJsonObject samp{{"name", "Samp"}, {"rows", QJsonArray{row("r1", kit(0), "x.......x......."), row("r2", kit(1), "....x.......x...")}}};
    const QJsonArray notes{QJsonObject{{"id", "n1"}, {"pitch", 60}, {"velocity", 100}, {"startTick", 0}, {"durationTick", 240}},
                           QJsonObject{{"id", "n2"}, {"pitch", 64}, {"velocity", 90}, {"startTick", 480}, {"durationTick", 240}},
                           QJsonObject{{"id", "n3"}, {"pitch", 67}, {"velocity", 80}, {"startTick", 960}, {"durationTick", 480}}};
    const QJsonArray clips{
        patternClip("p", "td", "Beat", 0, drums, {{"patternRowCycles", QJsonObject{{"r1", QJsonObject{{"start", 1}}}}}}),
        patternClip("q", "tk", "Lead", 0, keys, {{"loopLengthMs", 2000}}),
        patternClip("k", "tk", "Keyed", 4000, keyed, {{"transpose", 2}}),
        QJsonObject{{"id", "m"}, {"trackId", "tk"}, {"name", "Notes"}, {"startMs", 8000}, {"durationMs", 4000}, {"inPointMs", 0},
                    {"mediaType", "midi"}, {"sourceType", "imported"}, {"status", "generated"}, {"locked", false},
                    {"versions", QJsonArray()}, {"notes", notes}},
        patternClip("lk", "tk", "Locked", 12000, keys, {{"locked", true}}),
        patternClip("pl", "tl", "OnLocked", 0, keys),
        patternClip("sm", "ts", "SampPat", 0, samp),
        patternClip("e", "te", "Empty", 0, QJsonObject{{"name", "Empty"}, {"rows", QJsonArray()}}),
    };
    return QJsonObject{{"id", "doc"}, {"name", "Fixture"}, {"durationMs", 16000},
                       {"tempo", QJsonObject{{"bpm", 100}, {"offsetMs", 50}, {"timeSignature", QJsonObject{{"beatsPerBar", 3}, {"beatUnit", 4}}},
                                             {"key", QJsonObject{{"tonic", "E"}, {"mode", "minor"}}}}},
                       {"tracks", tracks}, {"clips", clips}};
}

nt::schema::Root fixtureRoot() {
    static const auto root = std::make_shared<const nt::schema::Document>(nt::app::parseAndNormalizeDocument(fixture()));
    return root;
}

QString compact(const QJsonValue& value) {
    if (value.isObject()) return QString::fromUtf8(QJsonDocument(value.toObject()).toJson(QJsonDocument::Compact));
    if (value.isArray()) return QString::fromUtf8(QJsonDocument(value.toArray()).toJson(QJsonDocument::Compact));
    return QJsonDocument(QJsonArray{value}).toJson(QJsonDocument::Compact);
}

// The entities that differ between two documents, by id: null for a removed one.
QJsonObject changes(const QJsonObject& before, const QJsonObject& after) {
    QJsonObject out;
    for (const char* key : {"tracks", "clips"}) {
        QHash<QString, QJsonObject> old;
        for (const auto& v : before.value(QLatin1String(key)).toArray()) old.insert(v.toObject().value("id").toString(), v.toObject());
        QJsonObject diff;
        QSet<QString> seen;
        for (const auto& v : after.value(QLatin1String(key)).toArray()) {
            const auto o = v.toObject();
            const auto id = o.value("id").toString();
            seen.insert(id);
            if (old.value(id) != o) diff.insert(id, o);
        }
        for (auto it = old.begin(); it != old.end(); ++it) {
            if (!seen.contains(it.key())) diff.insert(it.key(), QJsonValue::Null);
        }
        if (!diff.isEmpty()) out.insert(QLatin1String(key), diff);
    }
    QJsonArray order;
    for (const auto& v : after.value("clips").toArray()) order.append(v.toObject().value("id"));
    out.insert("clipOrder", order);
    QJsonArray trackOrder;
    for (const auto& v : after.value("tracks").toArray()) trackOrder.append(v.toObject().value("id"));
    out.insert("trackOrder", trackOrder);
    if (before.value("durationMs") != after.value("durationMs")) out.insert("durationMs", after.value("durationMs"));
    return out;
}

QJsonObject outcomeOf(bool ok, const QString& error, const QJsonObject& result, const nt::schema::Root& next) {
    QJsonObject out{{"ok", ok}};
    if (!error.isEmpty()) out.insert("error", error);
    if (!result.isEmpty()) out.insert("result", result);
    if (next) out.insert("changes", changes(fixtureRoot()->toJson(), next->toJson()));
    else out.insert("unchanged", true);
    return out;
}

QString expectedPath() { return QStringLiteral(NT_FIXTURES_DIR "/step-pattern-ops-expected.json"); }
bool writing() { return qEnvironmentVariableIsSet("NT_WRITE_EXPECTED"); }

QJsonObject readExpectedRows() {
    QFile file(expectedPath());
    if (writing() || !file.open(QIODevice::ReadOnly)) { return QJsonObject(); }
    return QJsonDocument::fromJson(file.readAll()).object();
}

// A document with 1000 plain clips and one pattern clip of 128 rows x 64 steps.
QJsonObject largeDocument() {
    QJsonArray tracks;
    for (int t = 0; t < 10; ++t) { tracks.append(QJsonObject{{"id", QStringLiteral("t%1").arg(t)}, {"name", QStringLiteral("T%1").arg(t)}, {"type", "video"}}); }
    tracks.append(QJsonObject{{"id", "tm"}, {"name", "Beat"}, {"type", "midi"}});
    QJsonArray clips;
    for (int i = 0; i < 1000; ++i) {
        clips.append(QJsonObject{{"id", QStringLiteral("c%1").arg(i)}, {"trackId", QStringLiteral("t%1").arg(i % 10)},
                                 {"name", "clip"}, {"startMs", (i / 10) * 1000.0}, {"durationMs", 1000}, {"inPointMs", 500},
                                 {"outPointMs", 1500}, {"mediaType", "video"}, {"sourceType", "imported"},
                                 {"status", "generated"}, {"versions", QJsonArray()}});
    }
    QJsonArray rows;
    for (int r = 0; r < 128; ++r) {
        QJsonArray cells;
        for (int s = 0; s < 64; ++s) {
            cells.append((s + r) % 3 == 0 ? QJsonObject{{"on", true}, {"velocity", 90 + (s % 30)}} : QJsonObject{});
        }
        rows.append(QJsonObject{{"id", QStringLiteral("r%1").arg(r + 1)}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 24 + (r % 80)}}},
                                {"steps", cells}});
    }
    const auto pattern = normPat(QJsonObject{{"lengthSteps", 64}, {"rows", rows}});
    clips.append(QJsonObject{{"id", "p"}, {"trackId", "tm"}, {"name", "Big"}, {"startMs", 0}, {"durationMs", 8000}, {"mediaType", "midi"},
                             {"sourceType", "imported"}, {"status", "generated"}, {"versions", QJsonArray()}, {"pattern", pattern}});
    return QJsonObject{{"id", "doc"}, {"tempo", QJsonObject{{"bpm", 120}}}, {"tracks", tracks}, {"clips", clips}};
}

}  // namespace

// Thread affinity: QTest runs every slot on the main thread.
class TestStepPatternEdits : public QObject {
    Q_OBJECT

    static void add(const char* name, const QString& op, const QJsonObject& args) { QTest::newRow(name) << op << args; }

    // The expected rows: read in initTestCase, or collected and written when NT_WRITE_EXPECTED is set.
    QJsonObject m_expected;

private slots:
    void initTestCase() { m_expected = readExpectedRows(); }

    void cleanupTestCase() {
        if (!writing()) { return; }
        QFile file(expectedPath());
        QVERIFY(file.open(QIODevice::WriteOnly | QIODevice::Truncate));
        // One row on each line, so a diff shows the rows that changed.
        QStringList lines;
        const auto& rows = m_expected;
        for (auto it = rows.begin(); it != rows.end(); ++it) {
            lines.append(QStringLiteral("%1: %2").arg(compact(it.key()).mid(1).chopped(1), compact(it.value())));
        }
        file.write(("{\n" + lines.join(QStringLiteral(",\n")) + "\n}\n").toUtf8());
    }

    void rows_data() {
        QTest::addColumn<QString>("op");
        QTest::addColumn<QJsonObject>("args");
        const QJsonObject p{{"clipId", "p"}};
        const auto on = [](QJsonObject base, const QJsonObject& more) {
            for (auto it = more.begin(); it != more.end(); ++it) base.insert(it.key(), it.value());
            return base;
        };
        const QJsonObject q{{"clipId", "q"}};
        const QJsonObject k{{"clipId", "k"}};
        // Reads.
        add("get_pattern drum", "get_pattern", p);
        add("get_pattern modes", "get_pattern", on(q, {{"modes", QJsonArray{"onOff", "velocity", "value", "gate", "tie", "note", "octave", "repeat", "chance", "offset", "stepRate", "skip", "loop"}}}));
        add("get_pattern drum modes", "get_pattern", on(p, {{"modes", QJsonArray{"octave", "value", "stepRate", "loop"}}}));
        add("get_pattern by prefix name", "get_pattern", QJsonObject{{"clipId", "sm"}});
        add("get_pattern regular midi", "get_pattern", QJsonObject{{"clipId", "m"}});
        add("get_pattern missing", "get_pattern", QJsonObject{{"clipId", "nope"}});
        add("get_pattern video", "get_pattern", QJsonObject{{"clipId", "tv"}});
        add("list factory", "list_step_patterns", {});
        add("list query", "list_step_patterns", QJsonObject{{"query", "house"}, {"kind", "pattern"}});
        add("unknown op", "frobnicate", {});
        // set_steps
        add("set_steps toggle", "set_steps", on(p, {{"row", "r1"}, {"steps", QJsonArray{2}}, {"values", QJsonObject{{"on", true}}}}));
        add("set_steps off", "set_steps", on(p, {{"row", "Kick"}, {"steps", QJsonArray{1}}, {"values", QJsonObject{{"on", false}}}}));
        add("set_steps velocity range", "set_steps", on(p, {{"row", "r2"}, {"steps", "1-8"}, {"values", QJsonObject{{"velocity", 30}}}}));
        add("set_steps ramp", "set_steps", on(p, {{"row", "r3"}, {"steps", "1-16"}, {"ramp", QJsonObject{{"field", "velocity"}, {"from", 20}, {"to", 120}}}}));
        add("set_steps ramp leaveOff", "set_steps", on(p, {{"row", "r1"}, {"steps", "2-4"}, {"ramp", QJsonObject{{"field", "gate"}, {"from", 10}, {"to", 90}, {"leaveOff", true}}}}));
        add("set_steps device ramp", "set_steps", on(p, {{"row", "r5"}, {"steps", "1-4"}, {"ramp", QJsonObject{{"field", "value"}, {"from", 0.5}, {"to", 1.75}}}}));
        add("set_steps note on note row", "set_steps", on(p, {{"row", "r3"}, {"steps", QJsonArray{3}}, {"values", QJsonObject{{"note", 3}, {"octave", 5}}}}));
        add("set_steps condition", "set_steps", on(p, {{"row", "r1"}, {"steps", QJsonArray{5}}, {"values", QJsonObject{{"condition", QJsonObject{{"type", "recurrence"}, {"cycles", 3}, {"iteration", 9}}}}}}));
        add("set_steps condition ok", "set_steps", on(p, {{"row", "r1"}, {"steps", QJsonArray{6}}, {"values", QJsonObject{{"condition", QJsonObject{{"type", "recurrence"}, {"cycles", 3}, {"iteration", 2}}}, {"chance", 40}}}}));
        add("set_steps first condition", "set_steps", on(p, {{"row", "r3"}, {"steps", QJsonArray{1}}, {"values", QJsonObject{{"condition", QJsonObject{{"type", "first"}}}, {"offset", -20}, {"repeat", 2}}}}));
        add("set_steps clear rate", "set_steps", on(p, {{"row", "r2"}, {"steps", QJsonArray{8}}, {"values", QJsonObject{{"stepRate", QJsonValue::Null}}}}));
        add("set_steps mono", "set_steps", on(q, {{"row", "r2"}, {"steps", QJsonArray{1, 4}}, {"values", QJsonObject{{"on", true}}}}));
        add("set_steps same value", "set_steps", on(p, {{"row", "r1"}, {"steps", QJsonArray{1}}, {"values", QJsonObject{{"on", true}}}}));
        add("set_steps no values", "set_steps", on(p, {{"row", "r1"}, {"steps", QJsonArray{1}}}));
        add("set_steps bad field", "set_steps", on(p, {{"row", "r1"}, {"steps", QJsonArray{1}}, {"values", QJsonObject{{"pitch", 3}}}}));
        add("set_steps out of range", "set_steps", on(p, {{"row", "r1"}, {"steps", QJsonArray{40}}, {"values", QJsonObject{{"on", true}}}}));
        add("set_steps no row", "set_steps", on(p, {{"row", "zzz"}, {"steps", QJsonArray{1}}, {"values", QJsonObject{{"on", true}}}}));
        add("set_steps locked clip", "set_steps", QJsonObject{{"clipId", "lk"}, {"row", "r1"}, {"steps", QJsonArray{1}}, {"values", QJsonObject{{"on", true}}}});
        add("set_steps locked track", "set_steps", QJsonObject{{"clipId", "pl"}, {"row", "r1"}, {"steps", QJsonArray{1}}, {"values", QJsonObject{{"on", true}}}});
        // set_pattern_text
        add("text merge", "set_pattern_text", on(p, {{"text", "Kick: x.x. x.x. x.x. x.x.\nClap: ..x. ..x."}}));
        add("text merge longer", "set_pattern_text", on(q, {{"text", "C3: x... x... x... x...\nE3 | 1/16: xx"}}));
        add("text replace", "set_pattern_text", on(p, {{"text", "Kick: X... x...\nSnare: ..o. ..x."}, {"mode", "replace"}}));
        add("text empty", "set_pattern_text", on(p, {{"text", "   "}}));
        add("text bad mode", "set_pattern_text", on(p, {{"text", "Kick: x"}, {"mode", "append"}}));
        // set_pattern
        add("set_pattern many", "set_pattern", on(p, {{"name", "New"}, {"swing", 30}, {"swingDivision", "1/8"}, {"legato", true}, {"mono", true}, {"scaleQuantize", true}, {"noTranspose", true}}));
        add("set_pattern length", "set_pattern", on(q, {{"lengthSteps", 12}}));
        add("set_pattern shorter", "set_pattern", on(p, {{"lengthSteps", 6}}));
        add("set_pattern rate", "set_pattern", on(p, {{"stepRate", "8T"}, {"playback", "pendulum"}, {"midiChannel", 10}, {"automationMode", "slide"}}));
        add("set_pattern key", "set_pattern", on(k, {{"key", QJsonObject{{"tonic", 7}, {"mode", "major"}}}}));
        add("set_pattern key null", "set_pattern", on(k, {{"key", QJsonValue::Null}}));
        add("set_pattern pitch source", "set_pattern", on(q, {{"pitchSource", "chords"}, {"scale", "dorian"}}));
        add("set_pattern loop", "set_pattern", on(p, {{"loopStart", 3}, {"loopEnd", 12}}));
        add("set_pattern loop end", "set_pattern", on(q, {{"loopEnd", 4}}));
        add("set_pattern loop bad", "set_pattern", on(p, {{"loopStart", 9}, {"loopEnd", 4}}));
        add("set_pattern bad rate", "set_pattern", on(p, {{"stepRate", "1/7"}}));
        add("set_pattern no change", "set_pattern", on(p, {{"name", "Beat"}}));
        // add_pattern_rows
        add("add rows pitch and pad", "add_pattern_rows", on(p, {{"rows", QJsonArray{QJsonObject{{"pitch", "D3"}}, QJsonObject{{"pad", "Snare"}}, QJsonObject{{"pad", 2}}}}}));
        add("add rows cc text", "add_pattern_rows", on(q, {{"rows", QJsonArray{QJsonObject{{"cc", 11}, {"text", "x.x."}, {"color", "#00ff00"}, {"subrowsExpanded", true}}}}}));
        add("add rows param", "add_pattern_rows", on(p, {{"rows", QJsonArray{QJsonObject{{"param", "gainDb"}, {"deviceId", "abcdef012345"}}, QJsonObject{{"param", "Pitch Bend"}}, QJsonObject{{"param", "channel pressure"}}}}}));
        add("add rows name", "add_pattern_rows", on(p, {{"rows", QJsonArray{QJsonObject{{"name", "Closed Hat"}}, QJsonObject{{"name", "cc 7"}}, QJsonObject{{"name", "Wobble"}}}}}));
        add("add rows assignment", "add_pattern_rows", on(q, {{"rows", QJsonArray{QJsonObject{{"assignment", melodic(55)}, {"lengthSteps", 4}, {"loopStart", 2}, {"loopEnd", 3}, {"stepRate", "1/16"}, {"playback", "random"}, {"mute", true}, {"midiChannel", 3}, {"automationMode", "slide"}, {"subrows", QJsonArray{"note", "gate"}}}}}}));
        add("add rows sorted", "add_pattern_rows", on(k, {{"rows", QJsonArray{QJsonObject{{"pitch", 50}}}}}));
        add("add rows degree refused", "add_pattern_rows", on(q, {{"rows", QJsonArray{QJsonObject{{"degree", 2}, {"octave", 4}}}}}));
        add("add rows kit refused", "add_pattern_rows", on(q, {{"rows", QJsonArray{QJsonObject{{"pad", 1}}}}}));
        add("add rows sampler pad", "add_pattern_rows", QJsonObject{{"clipId", "sm"}, {"rows", QJsonArray{QJsonObject{{"pad", "Hit"}}}}});
        add("add rows bad pad", "add_pattern_rows", on(p, {{"rows", QJsonArray{QJsonObject{{"pad", "Cowbell"}}}}}));
        add("add rows too long", "add_pattern_rows", on(q, {{"rows", QJsonArray{QJsonObject{{"pitch", 60}, {"lengthSteps", 32}}}}}));
        add("add rows dup subrows", "add_pattern_rows", on(q, {{"rows", QJsonArray{QJsonObject{{"pitch", 60}, {"subrows", QJsonArray{"note", "note"}}}}}}));
        add("add rows nothing", "add_pattern_rows", on(q, {{"rows", QJsonArray{QJsonObject{{"mute", true}}}}}));
        add("add rows bad loop", "add_pattern_rows", on(q, {{"rows", QJsonArray{QJsonObject{{"pitch", 60}, {"loopStart", 9}}}}}));
        // clear_pattern
        add("clear all", "clear_pattern", on(p, {{"scope", "pattern"}}));
        add("clear note rows velocity", "clear_pattern", on(p, {{"scope", "pattern"}, {"rowType", "note"}, {"mode", "velocity"}}));
        add("clear automation", "clear_pattern", on(p, {{"scope", "pattern"}, {"rowType", "automation"}}));
        add("clear row", "clear_pattern", on(p, {{"scope", "row"}, {"row", "r2"}}));
        add("clear steps mode", "clear_pattern", on(p, {{"scope", "steps"}, {"row", "r1"}, {"steps", "9-16"}, {"mode", "chance"}}));
        add("clear steps no row", "clear_pattern", on(p, {{"scope", "steps"}}));
        add("clear empty pattern", "clear_pattern", QJsonObject{{"clipId", "e"}, {"scope", "pattern"}});
        // convert
        add("convert to midi", "convert_pattern_to_midi", QJsonObject{{"clipIds", QJsonArray{"p"}}});
        add("convert looped to midi", "convert_pattern_to_midi", QJsonObject{{"clipIds", QJsonArray{"q", "k"}}});
        add("convert midi clip refused", "convert_pattern_to_midi", QJsonObject{{"clipIds", QJsonArray{"m"}}});
        add("convert midi to pattern", "convert_midi_to_pattern", QJsonObject{{"clipIds", QJsonArray{"m"}}});
        add("convert midi to pattern rate", "convert_midi_to_pattern", QJsonObject{{"clipIds", QJsonArray{"m"}}, {"stepRate", "1/8"}});
        add("convert pattern refused", "convert_midi_to_pattern", QJsonObject{{"clipIds", QJsonArray{"p"}}});
        // apply_step_pattern
        add("apply to clip", "apply_step_pattern", on(q, {{"pattern", "Boom Bap"}}));
        add("apply to midi clip refused", "apply_step_pattern", QJsonObject{{"clipId", "m"}, {"pattern", "Boom Bap"}});
        add("apply new on empty track", "apply_step_pattern", QJsonObject{{"trackId", "te"}, {"pattern", "Boom Bap"}, {"atBar", 3}, {"bars", 2}});
        add("apply new at end", "apply_step_pattern", QJsonObject{{"trackId", "Keys"}, {"pattern", "Boom Bap"}, {"useProjectKey", true}});
        add("apply new atMs", "apply_step_pattern", QJsonObject{{"trackId", "td"}, {"pattern", "Boom Bap"}, {"atMs", 30000}});
        add("apply both positions", "apply_step_pattern", QJsonObject{{"trackId", "td"}, {"pattern", "Boom Bap"}, {"atMs", 1}, {"atBar", 1}});
        add("apply locked track", "apply_step_pattern", QJsonObject{{"trackId", "tl"}, {"pattern", "Boom Bap"}});
        add("apply no pattern", "apply_step_pattern", QJsonObject{{"trackId", "te"}, {"pattern", "Nope"}});
        add("apply nothing", "apply_step_pattern", QJsonObject{{"pattern", "Boom Bap"}});
        // create_pattern_region
        add("create default", "create_pattern_region", QJsonObject{{"trackId", "td"}});
        add("create keys bars", "create_pattern_region", QJsonObject{{"trackId", "tk"}, {"bars", 2}, {"atBar", 2}, {"beat", 2}, {"name", "Riff"}});
        add("create text", "create_pattern_region", QJsonObject{{"trackId", "ts"}, {"text", "Vox: x... x...\nHit: ..x."}});
        add("create template", "create_pattern_region", QJsonObject{{"trackId", "td"}, {"template", "Boom Bap"}, {"text", "Kick: xxxx"}});
        add("create track default", "create_pattern_region", QJsonObject{{"trackId", "tt"}, {"template", "track default"}, {"atMs", 500}});
        add("create from template", "create_pattern_region", QJsonObject{{"trackId", "tt"}, {"name", "Named"}});
        add("create empty track", "create_pattern_region", QJsonObject{{"trackId", "te"}});
        add("create beat without bar", "create_pattern_region", QJsonObject{{"trackId", "te"}, {"beat", 2}});
        add("create chord track refused", "create_pattern_region", QJsonObject{{"trackId", "tc"}});
        add("create locked", "create_pattern_region", QJsonObject{{"trackId", "Locked"}});
        // separate_pattern_rows
        add("separate drums", "separate_pattern_rows", p);
        add("separate keys", "separate_pattern_rows", q);
        add("separate empty", "separate_pattern_rows", QJsonObject{{"clipId", "e"}});
        // set_track_step_template
        add("template from clip", "set_track_step_template", QJsonObject{{"trackId", "td"}, {"fromClipId", "p"}});
        add("template clear", "set_track_step_template", QJsonObject{{"trackId", "tt"}, {"clear", true}});
        add("template clear none", "set_track_step_template", QJsonObject{{"trackId", "te"}, {"clear", true}});
        add("template no source", "set_track_step_template", QJsonObject{{"trackId", "te"}});
        // save_step_pattern (no library root: the result carries the pattern)
        add("save pattern", "save_step_pattern", on(p, {{"name", "My Beat!"}, {"kind", "pattern"}}));
        add("save template", "save_step_pattern", on(q, {{"name", "Lead Tpl"}, {"kind", "template"}, {"folder", "a/b"}}));
        // copy_pattern_row
        add("copy row as new", "copy_pattern_row", on(p, {{"row", "r2"}}));
        add("copy row next assignment", "copy_pattern_row", on(p, {{"row", "r1"}, {"nextAssignment", true}}));
        add("copy row settings only new", "copy_pattern_row", on(q, {{"row", "r1"}, {"settingsOnly", true}}));
        add("copy row onto row", "copy_pattern_row", on(q, {{"row", "r1"}, {"toRow", "r2"}}));
        add("copy row onto row settings", "copy_pattern_row", on(q, {{"row", "r2"}, {"toRow", "r1"}, {"settingsOnly", true}}));
        add("copy row to other clip", "copy_pattern_row", on(p, {{"row", "r3"}, {"toClipId", "q"}}));
        add("copy row to other clip row", "copy_pattern_row", on(p, {{"row", "r1"}, {"toClipId", "q"}, {"toRow", "r2"}}));
        add("copy row type mismatch", "copy_pattern_row", on(p, {{"row", "r4"}, {"toRow", "r1"}}));
        add("copy row kit refused", "copy_pattern_row", on(p, {{"row", "r1"}, {"toClipId", "q"}}));
        add("copy row locked target", "copy_pattern_row", on(p, {{"row", "r1"}, {"toClipId", "lk"}}));
        // copy_steps
        add("copy steps", "copy_steps", on(p, {{"row", "r1"}, {"steps", "1-4"}, {"toRow", "r3"}, {"toStep", 9}}));
        add("copy steps cut", "copy_steps", on(p, {{"row", "r2"}, {"steps", "5-8"}, {"toRow", "r2"}, {"toStep", 7}, {"cut", true}}));
        add("copy steps cross clip", "copy_steps", on(q, {{"row", "r1"}, {"steps", "1-3"}, {"toClipId", "k"}, {"toRow", "a"}, {"toStep", 15}, {"cut", true}}));
        add("copy steps mono", "copy_steps", on(q, {{"row", "r1"}, {"steps", "1-6"}, {"toRow", "r2"}, {"toStep", 1}}));
        add("copy steps bad target", "copy_steps", on(p, {{"row", "r1"}, {"steps", "1"}, {"toRow", "r3"}, {"toStep", 40}}));
        add("copy steps mismatch", "copy_steps", on(p, {{"row", "r1"}, {"steps", "1"}, {"toRow", "r4"}, {"toStep", 1}}));
        // seed, rows, transforms
        add("seed given", "set_pattern_seed", on(p, {{"seed", 1234}}));
        add("seed next", "set_pattern_seed", p);
        add("row settings", "set_pattern_row", on(p, {{"row", "r2"}, {"name", "Rim"}, {"stepRate", "1/32"}, {"playback", "backward"}, {"mute", true}, {"solo", true}, {"subrowsExpanded", true}, {"midiChannel", 4}, {"automationMode", "slide"}, {"color", QJsonValue::Null}, {"subrows", QJsonArray{"chance", "offset"}}, {"loopStart", 2}, {"loopEnd", 10}}));
        add("row length", "set_pattern_row", on(p, {{"row", "r1"}, {"lengthSteps", 12}}));
        add("row assignment", "set_pattern_row", on(p, {{"row", "r3"}, {"assignment", note(46)}}));
        add("row same assignment", "set_pattern_row", on(p, {{"row", "r2"}, {"assignment", kit(1)}}));
        add("row device assignment", "set_pattern_row", on(p, {{"row", "r4"}, {"assignment", QJsonObject{{"type", "automation"}, {"target", QJsonObject{{"kind", "device"}, {"deviceId", "abcdef012345"}, {"param", "x"}}}}}}));
        add("row color", "set_pattern_row", on(q, {{"row", "r1"}, {"color", "#123456"}}));
        add("row bad playback", "set_pattern_row", on(p, {{"row", "r1"}, {"playback", "sideways"}}));
        add("row too long", "set_pattern_row", on(q, {{"row", "r1"}, {"lengthSteps", 20}}));
        add("row bad loop", "set_pattern_row", on(p, {{"row", "r1"}, {"loopStart", 20}}));
        add("row bad rate", "set_pattern_row", on(p, {{"row", "r1"}, {"stepRate", "3/7"}}));
        add("row kit refused", "set_pattern_row", on(q, {{"row", "r1"}, {"assignment", kit(0)}}));
        add("remove rows", "remove_pattern_rows", on(p, {{"rows", QJsonArray{"r2", "r3"}}}));
        add("remove unused", "remove_pattern_rows", on(p, {{"unused", true}}));
        add("remove nothing", "remove_pattern_rows", p);
        add("move row", "move_pattern_row", on(k, {{"row", "b"}, {"toIndex", 0}}));
        add("move row bad index", "move_pattern_row", on(p, {{"row", "r1"}, {"toIndex", 9}}));
        add("rotate all", "rotate_pattern", on(p, {{"by", 3}}));
        add("rotate row mode", "rotate_pattern", on(p, {{"row", "r2"}, {"by", -2}, {"mode", "stepRate"}}));
        add("rotate bad mode", "rotate_pattern", on(p, {{"by", 1}, {"mode", "pitch"}}));
        add("nudge velocity", "nudge_pattern_values", on(p, {{"mode", "velocity"}, {"delta", 10}}));
        add("nudge octave", "nudge_pattern_values", on(q, {{"mode", "octave"}, {"delta", -1}}));
        add("nudge note row", "nudge_pattern_values", on(q, {{"row", "r2"}, {"mode", "note"}, {"delta", 2}}));
        add("nudge loop", "nudge_pattern_values", on(p, {{"row", "r1"}, {"mode", "loop"}, {"delta", -3}}));
        add("nudge value", "nudge_pattern_values", on(p, {{"mode", "value"}, {"delta", 0.5}}));
        add("nudge rate", "nudge_pattern_values", on(p, {{"row", "r2"}, {"mode", "stepRate"}, {"delta", 1}}));
        add("nudge needs mode", "nudge_pattern_values", on(p, {{"delta", 1}}));
        add("randomize onOff", "randomize_pattern", on(q, {{"mode", "onOff"}, {"density", 70}}));
        add("randomize value rows", "randomize_pattern", on(p, {{"mode", "value"}, {"rows", QJsonArray{"r4", "r5"}}, {"seed", 99}}));
        add("randomize steps", "randomize_pattern", on(p, {{"mode", "stepRate"}, {"steps", "1-4"}}));
        add("randomize note", "randomize_pattern", on(q, {{"mode", "note"}}));
        add("sort rows", "sort_pattern_rows", on(p, {{"by", "typeAndNote"}, {"descending", true}}));
        add("sort keep", "sort_pattern_rows", on(k, {{"by", "typeAndName"}}));
        add("sort bad", "sort_pattern_rows", on(p, {{"by", "color"}}));
        add("row sort set", "set_pattern_row_sort", on(p, {{"rowSort", "typeAndKitPadDesc"}}));
        add("row sort none", "set_pattern_row_sort", on(k, {{"rowSort", "none"}}));
        add("repeat step", "repeat_step", on(p, {{"row", "r1"}, {"step", 9}}));
        add("repeat step mono", "repeat_step", on(q, {{"row", "r1"}, {"step", 1}}));
        add("repeat last step", "repeat_step", on(p, {{"row", "r1"}, {"step", 16}}));
        add("transpose all", "transpose_pattern", on(p, {{"semitones", 1}}));
        add("transpose octave wrap", "transpose_pattern", on(q, {{"semitones", 13}}));
        add("transpose steps", "transpose_pattern", on(q, {{"row", "r1"}, {"steps", "1-3"}, {"semitones", -14}}));
        add("transpose kit", "transpose_pattern", on(p, {{"row", "r1"}, {"semitones", 5}}));
        add("transpose zero", "transpose_pattern", on(p, {{"semitones", 0}}));
        add("tie steps", "tie_steps", on(q, {{"row", "r1"}, {"from", 2}, {"to", 4}, {"tie", true}}));
        add("untie steps", "tie_steps", on(q, {{"row", "r1"}, {"from", 1}, {"to", 6}, {"tie", false}}));
        add("tie bad range", "tie_steps", on(q, {{"row", "r1"}, {"from", 0}, {"to", 4}, {"tie", true}}));
        // learn and step record
        add("learn known pitch", "learn_pattern_row", on(p, {{"pitch", 42}}));
        add("learn pad pitch", "learn_pattern_row", on(p, {{"pitch", 37}}));
        add("learn new pitch", "learn_pattern_row", on(q, {{"pitch", 72}}));
        add("learn keyed pitch", "learn_pattern_row", on(k, {{"pitch", 66}}));
        add("learn controller", "learn_pattern_row", on(p, {{"controller", QJsonObject{{"kind", "cc"}, {"cc", 74}}}}));
        add("learn new controller", "learn_pattern_row", on(q, {{"controller", QJsonObject{{"kind", "channelPressure"}}}}));
        add("learn assign", "learn_pattern_row", on(q, {{"pitch", 50}, {"mode", "assign"}, {"row", "r2"}}));
        add("learn nothing", "learn_pattern_row", q);
        add("step record", "step_record", on(q, {{"step", 3}, {"pitches", QJsonArray{60, 64, 71}}, {"velocity", 77}}));
        add("step record drums", "step_record", on(p, {{"step", 16}, {"pitches", QJsonArray{36, 42}}}));
        add("step record past end", "step_record", on(q, {{"step", 12}, {"pitches", QJsonArray{60}}}));
    }

    void rows() {
        QFETCH(QString, op);
        QFETCH(QJsonObject, args);
        const auto root = fixtureRoot();
        // The ids of new clips and tracks, counted from 1 in each row.
        int idCount = 0;
        const StepPatternIds nextId = [&idCount] { return QStringLiteral("%1").arg(++idCount, 32, 10, QLatin1Char('0')); };
        const auto typed = runStepPatternOp(root, op, args, nextId);
        const auto got = outcomeOf(typed.ok, typed.error, typed.result, typed.root);
        const QString name = QString::fromLatin1(QTest::currentDataTag());
        if (writing()) {
            m_expected.insert(name, got);
            return;
        }
        QVERIFY2(m_expected.contains(name), qPrintable(QStringLiteral("No expected value for row \"%1\".").arg(name)));
        QCOMPARE(compact(got), compact(m_expected.value(name)));
    }

    // A local benchmark, run with NT_PATTERN_BENCH=1: each op 100 times on a
    // document with 1000 clips and one 128 x 64 pattern, as the callers run it.
    void benchmark_data() {
        QTest::addColumn<QString>("op");
        QTest::addColumn<QJsonObject>("args");
        QTest::newRow("set_steps toggle") << QStringLiteral("set_steps")
                                          << QJsonObject{{"clipId", "p"}, {"row", "r64"}, {"steps", QJsonArray{2}}, {"values", QJsonObject{{"on", true}}}};
        QTest::newRow("transpose_pattern") << QStringLiteral("transpose_pattern") << QJsonObject{{"clipId", "p"}, {"semitones", 1}};
    }
    void benchmark() {
        if (!qEnvironmentVariableIsSet("NT_PATTERN_BENCH")) { QSKIP("Set NT_PATTERN_BENCH=1 to run the benchmark."); }
        QFETCH(QString, op);
        QFETCH(QJsonObject, args);
        auto root = std::make_shared<const nt::schema::Document>(nt::app::parseAndNormalizeDocument(largeDocument()));
        std::vector<double> times;
        std::size_t newBoxes = 0;
        for (int i = 0; i < 100; ++i) {
            QElapsedTimer timer;
            timer.start();
            // The callers run the op once, inside the edit.
            const auto outcome = runStepPatternOp(root, op, args);
            QVERIFY2(outcome.ok, qPrintable(outcome.error));
            const auto& next = outcome.root;
            times.push_back(double(timer.nsecsElapsed()) / 1e6);
            if (!next) { continue; }
            for (std::size_t c = 0; c < next->clips.size(); ++c) { newBoxes += &next->clips[c].get() != &root->clips[c].get(); }
            root = next;
        }
        std::sort(times.begin(), times.end());
        qInfo().noquote() << QStringLiteral("BENCH %1 p50=%2ms max=%3ms newClipBoxesPerStep=%4")
                                 .arg(op).arg(times[50], 0, 'f', 3).arg(times.back(), 0, 'f', 3).arg(double(newBoxes) / 100.0);
    }
};

QTEST_GUILESS_MAIN(TestStepPatternEdits)
#include "tst_steppatternedits.moc"
