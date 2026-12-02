// The typed music edits (loop_clip, split_clip, set_tempo, the music.* edits)
// against the JSON edits that they replace. Each row runs one edit on one
// fixture document. A no-op and a refusal compare too: both sides then return
// the document unchanged, or throw the same text.
#include "app/EditRegistry.h"
#include "edit/ClipOps.h"
#include "edit/MusicClipEdits.h"
#include "edit/MusicSectionEdits.h"
#include "music/MusicCleanupPlan.h"
#include "music/MusicEdits.h"
#include "music/MusicProject.h"
#include "music/MusicTime.h"

#include "measure/StressDocument.h"

#include <QElapsedTimer>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QTest>

using namespace nt;

namespace {

QJsonObject take(const QString& id, const QString& asset, bool music) {
    QJsonObject t{{"id", id}, {"assetId", asset}, {"status", "success"}, {"createdAt", "2026-11-12T00:00:00.000Z"},
                  {"workflowUpdatedAt", "2026-11-12T00:00:00.000Z"}, {"jobId", ""}, {"dependencyHash", ""},
                  {"paramOverridesSnapshot", QJsonObject{}}, {"label", "Take " + id}, {"source", "generated"}};
    if (music) {
        t.insert("musicGeneration", QJsonObject{{"task", "text2music"}, {"backend", "acestep.cpp@07abf07"}, {"provider", "acestep"}, {"model", "turbo"},
            {"bpm", 120}, {"beatsPerBar", 4}, {"beatUnit", 4}, {"seed", 1}, {"candidateIndex", 0}, {"segmentIndex", 0},
            {"targetStartFrame", 0}, {"targetEndFrame", 96000}, {"requestFrames", 480000}});
    }
    return t;
}

QJsonObject clip(const QString& id, const QString& track, double start, double duration, const QString& type) {
    return {{"id", id}, {"trackId", track}, {"name", "clip " + id}, {"startMs", start}, {"durationMs", duration},
            {"mediaType", type}, {"sourceType", "generated"}, {"status", "generated"}, {"locked", false},
            {"versions", QJsonArray()}};
}

QJsonObject with(QJsonObject object, std::initializer_list<std::pair<QString, QJsonValue>> fields) {
    for (const auto& [key, value] : fields) { object.insert(key, value); }
    return object;
}

QJsonObject track(const QString& id, const QString& type, bool locked = false) {
    return {{"id", id}, {"name", id}, {"type", type}, {"index", 0}, {"visible", true}, {"locked", locked}};
}

// Fixture 0: a music project with audio, MIDI and a locked track of each kind.
QJsonObject musicFixture() {
    QJsonArray clips{
        with(clip("aud", "a1", 0, 4000, "audio"),
             {{"inPointMs", 1000}, {"outPointMs", 5000}, {"currentAssetId", "assetA"}, {"activeTakeId", "t1"},
              {"versions", QJsonArray{take("t1", "assetA", true), take("t2", "assetB", true), take("t3", "assetC", false)}}}),
        with(clip("audLoop", "a1", 5000, 4000, "audio"), {{"inPointMs", 0}, {"outPointMs", 1000}, {"loopLengthMs", 1000}, {"sourceType", "imported"}}),
        with(clip("audLocked", "a1", 10000, 2000, "audio"), {{"locked", true}}),
        with(clip("audOnLocked", "a2", 0, 2000, "audio"), {{"versions", QJsonArray{take("t4", "assetD", true)}}, {"currentAssetId", "assetE"}}),
        with(clip("remap", "a1", 20000, 2000, "audio"), {{"timeRemap", QJsonObject{{"keyframes", QJsonArray{
            QJsonObject{{"t", 0}, {"sourceMs", 0}}, QJsonObject{{"t", 1}, {"sourceMs", 4000}}}}}}}),
        with(clip("imp", "a1", 30000, 2000, "audio"), {{"sourceType", "imported"}, {"inPointMs", 500}, {"outPointMs", 2500}}),
        with(clip("midi", "m1", 0, 4000, "midi"),
             {{"inPointMs", 0}, {"outPointMs", 4000}, {"loopLengthMs", 2000},
              {"notes", QJsonArray{QJsonObject{{"id", "n1"}, {"pitch", 60}, {"startTick", 0}, {"durationTick", 480}, {"velocity", 100}}}}}),
        with(clip("midi2", "m1", 5000, 2000, "midi"), {{"inPointMs", 100}, {"outPointMs", 2100}}),
        with(clip("midiLocked", "m2", 0, 2000, "midi"), {}),
        with(clip("vid", "v1", 0, 2000, "video"), {}),
        // join, link, group and text cases
        with(clip("j1", "a4", 0, 2000, "audio"), {{"sourceType", "imported"}, {"currentAssetId", "assetJ"}, {"inPointMs", 0}, {"outPointMs", 2000}}),
        with(clip("j2", "a4", 2000, 2000, "audio"), {{"sourceType", "imported"}, {"currentAssetId", "assetJ"}, {"inPointMs", 2000}, {"outPointMs", 4000}}),
        with(clip("j3", "a4", 9000, 1000, "audio"), {{"sourceType", "imported"}, {"currentAssetId", "assetK"}, {"inPointMs", 0}, {"outPointMs", 1000}}),
        with(clip("mj1", "m3", 0, 1000, "midi"), {{"inPointMs", 0}, {"outPointMs", 1000},
            {"notes", QJsonArray{QJsonObject{{"id", "k1"}, {"pitch", 60}, {"startTick", 0}, {"durationTick", 240}, {"velocity", 90}}}}}),
        with(clip("mj2", "m3", 1000, 1000, "midi"), {{"inPointMs", 0}, {"outPointMs", 1000},
            {"notes", QJsonArray{QJsonObject{{"id", "k2"}, {"pitch", 64}, {"startTick", 0}, {"durationTick", 240}, {"velocity", 90}}}}}),
        with(clip("lnkA", "a1", 40000, 2000, "audio"), {{"linkId", "L1"}, {"sourceType", "imported"}, {"inPointMs", 0}, {"outPointMs", 2000}}),
        with(clip("lnkV", "v1", 40000, 2000, "video"), {{"linkId", "L1"}, {"sourceType", "imported"}, {"inPointMs", 0}, {"outPointMs", 2000}}),
        clip("grp", "v1", 50000, 4000, "group"),
        with(clip("grpc", "v1", 50000, 2000, "video"), {{"parentId", "grp"}, {"inPointMs", 0}, {"outPointMs", 2000}}),
        with(clip("grpc2", "v1", 52000, 2000, "video"), {{"parentId", "grp"}, {"inPointMs", 0}, {"outPointMs", 2000}}),
        with(clip("tk", "v1", 70000, 2000, "video"), {{"currentAssetId", "vx"}, {"activeTakeId", "tv1"}, {"inPointMs", 0}, {"outPointMs", 2000}, {"sourceType", "imported"},
            {"versions", QJsonArray{
                with(take("tv1", "vx", false), {{"durationMs", 5000}, {"sourceMapping", QJsonObject{{"inPointMs", 0}, {"outPointMs", 2000}}}}),
                with(take("tv2", "vy", false), {{"durationMs", 5000}, {"sourceMapping", QJsonObject{{"inPointMs", 1000}, {"outPointMs", 3000}}}}),
                with(take("tv3", "vz", false), {{"durationMs", 5000}, {"sourceMapping", QJsonObject{{"inPointMs", 1000}, {"outPointMs", 9000}}}}),
                with(take("tv4", "vw", false), {{"durationMs", 1000}}),
                with(take("tv5", "vv", false), {{"durationMs", 5000}}),
                with(take("tv6", "vu", false), {{"status", "failed"}, {"durationMs", 5000}}),
                with(take("tv7", "vt", false), {{"source", "extended"}, {"durationMs", 5000}}),
                with(take("tv8", "vs", false), {{"durationMs", 5000}, {"paramOverridesSnapshot", QJsonObject{{"a", 1}}}, {"dependencyHash", "h"}})}}}),
        with(clip("txt", "v1", 60000, 2000, "text"), {{"textStyle", QJsonObject{{"text", "hi"}, {"fontSizePx", 48}, {"color", "#FFFFFF"}}}}),
    };
    QJsonArray tracks{with(track("a1", "audio"), {{"musicRole", "drums"}}), track("a2", "audio", true), track("a3", "audio"),
                      track("m1", "midi"), track("m2", "midi", true), track("m3", "midi"), track("a4", "audio"), track("v1", "video")};
    return {{"id", "doc"}, {"name", "doc"}, {"fps", 30}, {"width", 1920}, {"height", 1080}, {"durationMs", 32000},
            {"tempo", QJsonObject{{"bpm", 100}, {"offsetMs", 120},
                                  {"timeSignature", QJsonObject{{"beatsPerBar", 4}, {"beatUnit", 4}}},
                                  {"key", QJsonObject{{"tonic", "C"}, {"mode", "major"}}}}},
            {"music", QJsonObject{{"promptHistory", QJsonArray{"first", "second", "third"}}, {"autoCrossfadeMs", 10}}},
            {"tracks", tracks}, {"clips", clips}, {"markers", QJsonArray()}};
}

// Fixture 1: no music object, no tempo, no audio clip.
QJsonObject bareFixture() {
    return {{"id", "doc"}, {"name", "doc"}, {"fps", 30}, {"width", 1920}, {"height", 1080}, {"durationMs", 0},
            {"tracks", QJsonArray{track("a1", "audio"), track("m1", "midi")}},
            {"clips", QJsonArray{with(clip("midi", "m1", 0, 2000, "midi"), {{"inPointMs", 0}, {"outPointMs", 2000}})}},
            {"markers", QJsonArray()}};
}

QJsonObject note(const QString& id, int pitch, int start, int duration, const QJsonObject& extra = {}) {
    QJsonObject n{{"id", id}, {"pitch", pitch}, {"velocity", 90}, {"startTick", start}, {"durationTick", duration}};
    for (auto it = extra.begin(); it != extra.end(); ++it) { n.insert(it.key(), it.value()); }
    return n;
}

QJsonObject stepPattern(bool shuffle) {
    QJsonArray steps;
    for (int i = 0; i < 16; ++i) { steps.append(QJsonObject{{"on", i % 4 == 0 || (shuffle && i % 3 == 0)}}); }
    QJsonObject row{{"id", "r1"}, {"assignment", QJsonObject{{"type", "note"}, {"pitch", 36}}}, {"steps", steps}, {"stepRate", "1/16"}};
    if (shuffle) { row.insert("playback", "shuffle"); }
    return QJsonObject{{"rows", QJsonArray{row}}, {"seed", 7}};
}

// Fixture 2: a section project. Chords, automation lanes, markers, a media
// track with a reframe and a binding, captions, animations, curves, loops,
// MIDI notes with expression, controller lanes, step patterns, a link, a group
// and locked clips and tracks.
QJsonObject sectionFixture() {
    const auto mixer = [](const char* param) { return QJsonObject{{"kind", "mixer"}, {"param", param}}; };
    const auto point = [](double t, double v, const char* easing = nullptr) {
        QJsonObject out{{"timeMs", t}, {"value", v}};
        if (easing) { out.insert("easing", easing); }
        return out;
    };
    const auto chord = [](const char* id, int start, int duration, int root) {
        return QJsonObject{{"id", id}, {"startTick", start}, {"durationTick", duration}, {"root", root}, {"quality", "maj"}, {"inversion", 0}};
    };
    QJsonArray tracks{
        track("a1", "audio"), track("a2", "audio", true),
        with(track("m1", "midi"), {{"chords", QJsonArray{chord("ch1", 0, 3840, 0), chord("ch2", 3840, 3840, 5)}},
                                   {"automation", QJsonArray{
                                       QJsonObject{{"id", "al1"}, {"target", mixer("volumeDb")},
                                                   {"points", QJsonArray{point(0, 0), point(6000, -6, "easeIn"), point(12000, -3)}}},
                                       QJsonObject{{"id", "al2"}, {"target", mixer("pan")}, {"enabled", false},
                                                   {"points", QJsonArray{point(9000, -0.5), point(3000, 0.5, "hold")}}}}}}),
        with(track("m2", "midi", true), {{"chords", QJsonArray{chord("ch3", 46080, 960, 2)}}}),
        track("v1", "video"), track("g1", "video"),
        with(track("0123456789abcdef0123456789abcdef", "midi"), {{"name", "hex"}})};
    const QJsonObject expression{{"pitch", QJsonArray{QJsonObject{{"tick", 0}, {"value", 0}}, QJsonObject{{"tick", 1900}, {"value", 1}}}}};
    QJsonArray clips{
        with(clip("au1", "a1", 0, 6000, "audio"), {{"sourceType", "imported"}, {"currentAssetId", "assetA"}, {"inPointMs", 0},
                                                   {"outPointMs", 6000}, {"fadeInMs", 100}, {"fadeOutMs", 200}, {"linkId", "L1"}, {"volumeDb", -3}}),
        with(clip("au2", "a1", 6000, 1000, "audio"), {{"sourceType", "imported"}, {"currentAssetId", "assetA"}, {"inPointMs", 6000},
                                                      {"outPointMs", 7000}, {"volumeDb", -3}, {"fadeOutMs", 50}}),
        with(clip("vi1", "v1", 0, 6000, "video"),
             {{"sourceType", "imported"}, {"inPointMs", 0}, {"outPointMs", 6000}, {"linkId", "L1"},
              {"reframe", QJsonObject{{"mode", "track"}, {"trackId", "mt1"}}},
              {"animations", QJsonArray{
                  QJsonObject{{"id", "an1"}, {"role", "in"}, {"preset", "fade"}, {"durationMs", 300}},
                  QJsonObject{{"id", "an2"}, {"role", "out"}, {"preset", "fade"}, {"durationMs", 300}},
                  QJsonObject{{"id", "an3"}, {"role", "emphasis"}, {"preset", "pulse"}, {"durationMs", 500}, {"delayMs", 3500}},
                  QJsonObject{{"id", "an4"}, {"role", "loop"}, {"preset", "kenBurns"}, {"durationMs", 6000}}}},
              {"paramCurves", QJsonArray{QJsonObject{{"property", "opacity"}, {"keyframes", QJsonArray{
                  QJsonObject{{"t", 0}, {"value", 0}}, QJsonObject{{"t", 0.5}, {"value", 1}, {"easing", "easeInOut"}},
                  QJsonObject{{"t", 1}, {"value", 0.2}}}}}}}}),
        with(clip("ov1", "v1", 7000, 2000, "text"), {{"trackBinding", QJsonObject{{"trackId", "mt1"}, {"mode", "position"}}},
                                                     {"textStyle", QJsonObject{{"text", "hi"}, {"fontSizePx", 40}, {"color", "#FFFFFF"}}}}),
        with(clip("cap", "v1", 9000, 4000, "text"), {{"textStyle", QJsonObject{{"text", "cap"}, {"fontSizePx", 40}, {"color", "#FFFFFF"}}},
            {"caption", QJsonObject{{"words", QJsonArray{QJsonObject{{"word", "one"}, {"startMs", 0}, {"endMs", 1000}},
                                                         QJsonObject{{"word", "two"}, {"startMs", 1500}, {"endMs", 2500}},
                                                         QJsonObject{{"word", "three"}, {"startMs", 3000}, {"endMs", 4000}}}},
                                    {"style", QJsonObject{{"color", "#FFFFFF"}}}}}}),
        with(clip("loop1", "a1", 7000, 6000, "audio"), {{"sourceType", "imported"}, {"currentAssetId", "assetB"}, {"inPointMs", 0},
                                                        {"outPointMs", 2000}, {"loopLengthMs", 2000}}),
        with(clip("mid1", "m1", 1000, 8000, "midi"),
             {{"inPointMs", 0}, {"outPointMs", 4000}, {"loopLengthMs", 4000}, {"transpose", 2},
              {"quantize", QJsonObject{{"grid", "1/16"}, {"strength", 50}}},
              {"notes", QJsonArray{note("n1", 60, 0, 1900, {{"expression", expression}}), note("n2", 64, 1000, 960), note("n3", 67, 3000, 2000)}},
              {"controllers", QJsonArray{
                  QJsonObject{{"id", "cl1"}, {"kind", "cc"}, {"cc", 1}, {"points", QJsonArray{
                      QJsonObject{{"id", "p1"}, {"tick", 0}, {"value", 0}}, QJsonObject{{"id", "p2"}, {"tick", 3000}, {"value", 127}}}}},
                  QJsonObject{{"id", "cl2"}, {"kind", "cc"}, {"cc", 64}, {"interpolation", "step"}, {"points", QJsonArray{
                      QJsonObject{{"id", "p3"}, {"tick", 500}, {"value", 127}}, QJsonObject{{"id", "p4"}, {"tick", 2500}, {"value", 0}}}}}}}}),
        with(clip("pat1", "m1", 10000, 4000, "midi"), {{"inPointMs", 0}, {"loopLengthMs", 2000}, {"pattern", stepPattern(false)}}),
        with(clip("pat3", "m1", 14000, 2000, "midi"), {{"inPointMs", 0}, {"pattern", stepPattern(false)}}),
        with(clip("pat2", "m1", 16000, 2000, "midi"), {{"inPointMs", 0}, {"loopLengthMs", 1000}, {"pattern", stepPattern(true)}}),
        clip("grp", "g1", 14000, 6000, "group"),
        with(clip("gc1", "g1", 14000, 2000, "video"), {{"parentId", "grp"}, {"inPointMs", 0}, {"outPointMs", 2000}}),
        with(clip("gc2", "g1", 17000, 3000, "video"), {{"parentId", "grp"}, {"inPointMs", 0}, {"outPointMs", 3000}}),
        with(clip("lockc", "a1", 20000, 1000, "audio"), {{"locked", true}}),
        clip("lk", "m2", 24000, 1000, "midi"),
    };
    QJsonArray samples{QJsonObject{{"sourceMs", 0}, {"x", 0}, {"y", 0}, {"width", 0.5}, {"height", 0.5}},
                       QJsonObject{{"sourceMs", 3000}, {"x", 0.2}, {"y", 0.1}, {"width", 0.5}, {"height", 0.5}},
                       QJsonObject{{"sourceMs", 6000}, {"x", 0.4}, {"y", 0.2}, {"width", 0.4}, {"height", 0.4}}};
    QJsonArray media{QJsonObject{{"id", "mt1"}, {"clipId", "vi1"}, {"sourceAssetId", "assetV"}, {"name", "face"}, {"kind", "box"},
                                 {"sourceStartMs", 0}, {"sourceEndMs", 6000}, {"status", "ready"}, {"samples", samples}}};
    QJsonArray markers{QJsonObject{{"id", "mk1"}, {"timeMs", 1000}, {"label", "A"}},
                       QJsonObject{{"id", "mk2"}, {"timeMs", 4000}, {"label", "B"}, {"durationMs", 4000}},
                       QJsonObject{{"id", "mk3"}, {"timeMs", 15000}, {"label", "C"}}};
    return {{"id", "doc"}, {"name", "doc"}, {"fps", 30}, {"width", 1920}, {"height", 1080}, {"durationMs", 30000},
            {"tempo", QJsonObject{{"bpm", 120}, {"offsetMs", 500}, {"timeSignature", QJsonObject{{"beatsPerBar", 4}, {"beatUnit", 4}}}}},
            {"music", QJsonObject{{"promptHistory", QJsonArray()}}},
            {"tracks", tracks}, {"clips", clips}, {"markers", markers}, {"mediaTracks", media}};
}

// Fixture 3: the bare fixture with no markers and no media tracks key.
QJsonObject fixtureDoc(int fixture) {
    if (fixture == 3) { auto raw = bareFixture(); raw.remove(QStringLiteral("markers")); return raw; }
    return fixture == 0 ? musicFixture() : fixture == 1 ? bareFixture() : sectionFixture();
}

// Single quotes stand for double quotes: moc does not read raw strings.
QJsonObject payloadOf(QString json) { return QJsonDocument::fromJson(json.replace(QLatin1Char('\''), QLatin1Char('"')).toUtf8()).object(); }

QString jsonError(const std::function<QJsonObject()>& run, QJsonObject& out) {
    try {
        out = run();
    } catch (const edit::OpError& error) {
        return QString::fromUtf8(error.what());
    }
    return {};
}

QString typedError(const std::function<app::EditResult()>& run, app::EditResult& out) {
    try {
        out = run();
    } catch (const edit::OpError& error) {
        return QString::fromUtf8(error.what());
    }
    return {};
}

// The JSON edit that music.createMidiClip replaced (from git history).
QJsonObject findTrack(const QJsonObject& raw, const QString& trackId) {
    for (const auto& value : raw.value(u"tracks").toArray()) {
        const auto track = value.toObject();
        if (track.value(u"id").toString() == trackId) { return track; }
    }
    return {};
}
using music::msToFrame;
QJsonObject createMidiClipOracle(QJsonObject raw, const QJsonObject& payload) {
    const auto trackId = payload.value(u"trackId").toString();
    const double startMs = payload.value(u"startMs").toDouble(std::nan(""));
    const double durationMs = payload.value(u"durationMs").toDouble(std::nan(""));
    if (trackId.isEmpty() || !std::isfinite(startMs) || startMs < 0 || !std::isfinite(durationMs) || durationMs <= 0) {
        return raw;
    }
    const auto track = findTrack(raw, trackId);
    if (track.isEmpty() || track.value(u"type").toString() != u"midi" || track.value(u"locked").toBool()) {
        return raw;
    }
    const auto clips = raw.value(u"clips").toArray();
    const auto startFrame = msToFrame(startMs);
    const auto endFrame = startFrame + msToFrame(durationMs);
    for (const auto& value : clips) {
        const auto other = value.toObject();
        if (other.value(u"trackId").toString() != trackId) {
            continue;
        }
        const auto otherStart = msToFrame(other.value(u"startMs").toDouble());
        const auto otherEnd = otherStart + msToFrame(other.value(u"durationMs").toDouble());
        if (otherStart < endFrame && otherEnd > startFrame) {
            return raw;
        }
    }
    const auto name = payload.value(u"name").toString().trimmed();
    auto clipId = payload.value(u"id").toString();
    if (clipId.isEmpty()) {
        clipId = QUuid::createUuid().toString(QUuid::Id128);
    }
    QJsonObject clip{{"id", clipId},
                     {"trackId", trackId},
                     {"name", name.isEmpty() ? QStringLiteral("MIDI clip") : name},
                     {"startMs", startMs},
                     {"durationMs", durationMs},
                     {"inPointMs", 0.0},
                     {"outPointMs", durationMs},
                     {"mediaType", "midi"},
                     {"sourceType", "generated"},
                     {"status", "generated"},
                     {"versions", QJsonArray{}},
                     {"locked", false},
                     {"notes", QJsonArray{}}};
    auto nextClips = clips;
    nextClips.append(clip);
    raw.insert("clips", nextClips);
    const double endMs = startMs + durationMs;
    if (endMs > raw.value(u"durationMs").toDouble()) {
        raw.insert("durationMs", endMs);
    }
    return raw;
}


QString expectedPath() { return QStringLiteral(NT_FIXTURES_DIR "/music-edits-expected.json"); }
bool writing() { return qEnvironmentVariableIsSet("NT_WRITE_EXPECTED"); }

QJsonObject& expectedRows() {
    // native-rules #14: a test-only cache of the expected rows
    static QJsonObject rows = [] {
        QFile file(expectedPath());
        if (writing() || !file.open(QIODevice::ReadOnly)) { return QJsonObject(); }
        return QJsonDocument::fromJson(file.readAll()).object();
    }();
    return rows;
}

// The rows of `after` (clips or tracks) that differ from `before`, by id, and the order of the ids when it changed.
QJsonObject rowDiff(const QJsonArray& before, const QJsonArray& after) {
    QHash<QString, QJsonValue> old;
    QStringList oldOrder;
    QStringList order;
    for (const auto& value : before) {
        old.insert(value.toObject().value(u"id").toString(), value);
        oldOrder.append(value.toObject().value(u"id").toString());
    }
    QJsonObject changed;
    for (const auto& value : after) {
        const auto id = value.toObject().value(u"id").toString();
        order.append(id);
        if (!old.contains(id) || old.value(id) != value) { changed.insert(id, value); }
    }
    QJsonObject out;
    if (!changed.isEmpty()) { out.insert("changed", changed); }
    if (order != oldOrder) { out.insert("order", QJsonArray::fromStringList(order)); }
    return out;
}

// One row: the error text, "unchanged", or what differs from the fixture.
QJsonObject outcome(const schema::Root& root, const app::EditResult& result, const QString& error) {
    if (!error.isEmpty()) { return {{"error", error}}; }
    if (!result.root) { return {{"unchanged", true}}; }
    const auto before = root->toJson();
    const auto after = result.root->toJson();
    QJsonObject out;
    for (const auto* key : {"clips", "tracks"}) {
        if (const auto diff = rowDiff(before.value(QLatin1String(key)).toArray(), after.value(QLatin1String(key)).toArray()); !diff.isEmpty()) {
            out.insert(QLatin1String(key), diff);
        }
    }
    QJsonObject top;
    for (auto it = after.begin(); it != after.end(); ++it) {
        if (it.key() != u"clips" && it.key() != u"tracks" && before.value(it.key()) != it.value()) { top.insert(it.key(), it.value()); }
    }
    for (auto it = before.begin(); it != before.end(); ++it) {
        if (!after.contains(it.key())) { top.insert(it.key(), QJsonValue::Null); }
    }
    if (!top.isEmpty()) { out.insert("top", top); }
    return out;
}

struct Edit {
    std::function<QJsonObject(QJsonObject, const QJsonObject&)> legacy;
    app::TypedEdit typed;
};

Edit editFor(const QString& name) {
    using namespace nt::music;
    if (name == u"loop_clip") { return {{}, edit::loopClipEdit}; }
    if (name == u"split_clip") { return {{}, edit::splitClipEdit}; }
    if (name == u"set_tempo") { return {{}, edit::setTempoEdit}; }
    if (name == u"music.setAutoCrossfade") { return {{}, edit::setAutoCrossfadeEdit}; }
    if (name == u"music.insertPlaceholder") { return {insertPlaceholder, insertPlaceholderEdit}; }
    if (name == u"music.applyResult") { return {applyResult, applyResultEdit}; }
    if (name == u"music.recordPrompt") { return {recordPrompt, recordPromptEdit}; }
    if (name == u"music.selectTake") { return {selectTake, selectTakeEdit}; }
    if (name == u"music.deleteTake") { return {deleteTake, deleteTakeEdit}; }
    if (name == u"music.createMidiClip") { return {createMidiClipOracle, music::createMidiClipEdit}; }
    if (name == u"music.removeTakes") { return {removeTakes, removeTakesEdit}; }
    if (name == u"join_clips") { return {{}, edit::joinClipsEdit}; }
    if (name == u"duplicate_clip") { return {{}, edit::duplicateClipEdit}; }
    if (name == u"set_clip_params") { return {{}, edit::setClipParamsEdit}; }
    if (name == u"music.setKey") { return {setTempoKey, setTempoKeyEdit}; }
    if (name == u"music.setTrackRole") { return {setTrackRole, setTrackRoleEdit}; }
    if (name == u"insert_time") { return {{}, edit::section::insertTimeEdit}; }
    if (name == u"delete_time") { return {{}, edit::section::deleteTimeEdit}; }
    if (name == u"duplicate_range") { return {{}, edit::section::duplicateRangeEdit}; }
    if (name == u"paste_range") { return {{}, edit::section::pasteRangeEdit}; }
    return {};
}

QJsonObject placeholder(const QString& id, const QString& track, double start, double duration) {
    return music::placeholderClip(id, track, music::msToFrame(start), music::msToFrame(start) + music::msToFrame(duration), "p", "acestep", "turbo");
}

QJsonObject result(const QString& clipId, const QString& task, const QString& requestId, const QString& asset,
                   const QJsonObject& extra = {}) {
    QJsonObject record{{"task", task}, {"backend", "acestep.cpp@07abf07"}, {"provider", "acestep"}, {"model", "turbo"}, {"bpm", 100}, {"beatsPerBar", 4},
                       {"beatUnit", 4}, {"seed", 1}, {"candidateIndex", 0}, {"segmentIndex", 0},
                       {"targetStartFrame", 96000}, {"targetEndFrame", 192000}, {"requestFrames", 480000}};
    if (task == u"repaint") {
        record.insert("splice", QJsonObject{{"parentAssetId", "assetA"}, {"startFrame", 96000}, {"endFrame", 192000}, {"crossfadeFrames", 960}});
    }
    QJsonObject p{{"clipId", clipId}, {"task", task}, {"requestId", requestId}, {"jobId", requestId}, {"provider", "acestep"},
                  {"model", "turbo"}, {"prompt", "brighter"}, {"createdAt", "2026-11-12T00:00:00.000Z"},
                  {"takes", QJsonArray{QJsonObject{{"assetId", asset}, {"candidate", 0}, {"segment", 0}, {"record", record}}}}};
    for (auto it = extra.begin(); it != extra.end(); ++it) { p.insert(it.key(), it.value()); }
    return p;
}

// The clipboard content of a section of fixture 2, with ids from a counter.
QJsonObject sectionContent(const QJsonObject& range) {
    int counter = 0;
    edit::setIdGenerator([&counter] { return QStringLiteral("c%1").arg(++counter); });
    const auto root = std::make_shared<const schema::Document>(schema::Document::fromJson(sectionFixture()));
    auto content = edit::section::readSectionContent(*root, range);
    edit::setIdGenerator({});
    return content;
}

}  // namespace

class TestMusicTypedEdits : public QObject {
    Q_OBJECT

private:
    static void addRow(const char* name, int fixture, const QString& edit, const QJsonObject& payload) {
        QTest::newRow(name) << fixture << edit << payload;
    }

private slots:
    void parity_data() {
        QTest::addColumn<int>("fixture");
        QTest::addColumn<QString>("name");
        QTest::addColumn<QJsonObject>("payload");
        // loop_clip
        addRow("loop times", 0, "loop_clip", payloadOf("{'clipId':'midi','times':3}"));
        addRow("loop audio length", 0, "loop_clip", payloadOf("{'clipId':'aud','loopLengthMs':1000,'times':4}"));
        addRow("loop audio length only", 0, "loop_clip", payloadOf("{'clipId':'aud','loopLengthMs':1000}"));
        addRow("loop until ms", 0, "loop_clip", payloadOf("{'clipId':'aud','loopLengthMs':1000,'untilMs':6000}"));
        addRow("loop until bar", 0, "loop_clip", payloadOf("{'clipId':'midi','untilBar':4}"));
        addRow("loop until bad bar", 0, "loop_clip", payloadOf("{'clipId':'midi','untilBar':0}"));
        addRow("loop remove", 0, "loop_clip", payloadOf("{'clipId':'audLoop','loopLengthMs':null}"));
        addRow("loop remove midi", 0, "loop_clip", payloadOf("{'clipId':'midi','loopLengthMs':null}"));
        addRow("loop remove none", 0, "loop_clip", payloadOf("{'clipId':'midi2','loopLengthMs':null}"));
        addRow("loop remove with end", 0, "loop_clip", payloadOf("{'clipId':'midi','loopLengthMs':null,'times':2}"));
        addRow("loop two ends", 0, "loop_clip", payloadOf("{'clipId':'midi','times':2,'untilMs':9000}"));
        addRow("loop no end", 0, "loop_clip", payloadOf("{'clipId':'midi2'}"));
        addRow("loop zero window", 0, "loop_clip", payloadOf("{'clipId':'midi2','loopLengthMs':0,'times':2}"));
        addRow("loop zero times", 0, "loop_clip", payloadOf("{'clipId':'midi2','loopLengthMs':500,'times':0}"));
        addRow("loop end before start", 0, "loop_clip", payloadOf("{'clipId':'midi2','loopLengthMs':500,'untilMs':100}"));
        addRow("loop remap", 0, "loop_clip", payloadOf("{'clipId':'remap','loopLengthMs':500,'times':2}"));
        addRow("loop video", 0, "loop_clip", payloadOf("{'clipId':'vid','loopLengthMs':500,'times':2}"));
        addRow("loop locked clip", 0, "loop_clip", payloadOf("{'clipId':'audLocked','loopLengthMs':500,'times':2}"));
        addRow("loop locked track", 0, "loop_clip", payloadOf("{'clipId':'midiLocked','loopLengthMs':500,'times':2}"));
        addRow("loop source limit", 0, "loop_clip", payloadOf("{'clipId':'imp','loopLengthMs':1000,'times':5,'maxSourceDurationMs':3000}"));
        addRow("loop source ok", 0, "loop_clip", payloadOf("{'clipId':'imp','loopLengthMs':1000,'times':5,'maxSourceDurationMs':30000}"));
        addRow("loop missing", 0, "loop_clip", payloadOf("{'clipId':'nope','times':2}"));
        addRow("loop by name", 0, "loop_clip", payloadOf("{'clip':'clip midi2','loopLengthMs':500,'times':2}"));
        addRow("loop same", 0, "loop_clip", payloadOf("{'clipId':'audLoop','loopLengthMs':1000,'times':4}"));
        addRow("loop bare", 1, "loop_clip", payloadOf("{'clipId':'midi','times':2}"));
        // split_clip
        addRow("split ms", 0, "split_clip", payloadOf("{'clipId':'aud','atMs':1500}"));
        addRow("split bar", 0, "split_clip", payloadOf("{'clipId':'aud','atBar':1,'beat':2}"));
        addRow("split loop", 0, "split_clip", payloadOf("{'clipId':'audLoop','atMs':6500}"));
        addRow("split midi", 0, "split_clip", payloadOf("{'clipId':'midi','atMs':1000}"));
        addRow("split midi crossing", 0, "split_clip", payloadOf("{'clipId':'midi','atMs':1000,'crossing':'keep'}"));
        addRow("split edge", 0, "split_clip", payloadOf("{'clipId':'aud','atMs':0}"));
        addRow("split outside", 0, "split_clip", payloadOf("{'clipId':'aud','atMs':9000}"));
        addRow("split locked", 0, "split_clip", payloadOf("{'clipId':'audLocked','atMs':11000}"));
        addRow("split locked track", 0, "split_clip", payloadOf("{'clipId':'midiLocked','atMs':1000}"));
        addRow("split no time", 0, "split_clip", payloadOf("{'clipId':'aud'}"));
        addRow("split both", 0, "split_clip", payloadOf("{'clipId':'aud','atMs':100,'atBar':1}"));
        addRow("split missing", 0, "split_clip", payloadOf("{'clipId':'nope','atMs':100}"));
        addRow("split bare", 1, "split_clip", payloadOf("{'clipId':'midi','atMs':500}"));
        // set_tempo
        addRow("tempo bpm", 1, "set_tempo", payloadOf("{'bpm':60}"));
        addRow("tempo bpm midi", 1, "set_tempo", payloadOf("{'bpm':240,'offset_ms':100}"));
        addRow("tempo same", 1, "set_tempo", payloadOf("{'bpm':120}"));
        addRow("tempo signature", 1, "set_tempo", payloadOf("{'beats_per_bar':3,'beat_unit':8}"));
        addRow("tempo locked", 0, "set_tempo", payloadOf("{'bpm':60}"));
        addRow("tempo key only", 0, "set_tempo", payloadOf("{'key':{'tonic':'D','mode':'minor'}}"));
        addRow("tempo key null", 0, "set_tempo", payloadOf("{'key':null}"));
        addRow("tempo key bad", 0, "set_tempo", payloadOf("{'key':{'tonic':'H','mode':'minor'}}"));
        addRow("tempo key not object", 0, "set_tempo", payloadOf("{'key':'C'}"));
        addRow("tempo bad bpm", 0, "set_tempo", payloadOf("{'bpm':0}"));
        addRow("tempo bad offset", 0, "set_tempo", payloadOf("{'offset_ms':-1}"));
        addRow("tempo bad bar", 0, "set_tempo", payloadOf("{'beats_per_bar':2.5}"));
        addRow("tempo nothing", 0, "set_tempo", payloadOf("{}"));
        addRow("tempo crossfade only", 0, "set_tempo", payloadOf("{'auto_crossfade_ms':50}"));
        addRow("tempo crossfade same", 0, "set_tempo", payloadOf("{'auto_crossfade_ms':10}"));
        addRow("tempo crossfade bad", 0, "set_tempo", payloadOf("{'auto_crossfade_ms':2000}"));
        addRow("tempo crossfade no music", 1, "set_tempo", payloadOf("{'auto_crossfade_ms':50}"));
        addRow("tempo offset move", 0, "set_tempo", payloadOf("{'offset_ms':120}"));
        addRow("tempo all", 1, "set_tempo", payloadOf("{'bpm':90,'offset_ms':0,'key':{'tonic':'G','mode':'major'}}"));
        // music.setAutoCrossfade
        addRow("fade set", 0, "music.setAutoCrossfade", payloadOf("{'autoCrossfadeMs':0}"));
        addRow("fade same", 0, "music.setAutoCrossfade", payloadOf("{'autoCrossfadeMs':10}"));
        addRow("fade high", 0, "music.setAutoCrossfade", payloadOf("{'autoCrossfadeMs':1000}"));
        addRow("fade too high", 0, "music.setAutoCrossfade", payloadOf("{'autoCrossfadeMs':1001}"));
        addRow("fade text", 0, "music.setAutoCrossfade", payloadOf("{'autoCrossfadeMs':'5'}"));
        addRow("fade no music", 1, "music.setAutoCrossfade", payloadOf("{'autoCrossfadeMs':5}"));
        // music.setKey and music.setTrackRole
        addRow("key set", 0, "music.setKey", payloadOf("{'tonic':'F#','mode':'minor'}"));
        addRow("key same", 0, "music.setKey", payloadOf("{'tonic':'C','mode':'major'}"));
        addRow("key clear", 0, "music.setKey", payloadOf("{'tonic':''}"));
        addRow("key clear none", 1, "music.setKey", payloadOf("{}"));
        addRow("key bad tonic", 0, "music.setKey", payloadOf("{'tonic':'H','mode':'minor'}"));
        addRow("key bad mode", 0, "music.setKey", payloadOf("{'tonic':'C','mode':'dorian'}"));
        addRow("key no tempo", 1, "music.setKey", payloadOf("{'tonic':'C','mode':'major'}"));
        addRow("role set", 0, "music.setTrackRole", payloadOf("{'trackId':'a3','role':'bass'}"));
        addRow("role change", 0, "music.setTrackRole", payloadOf("{'trackId':'a1','role':'vocals'}"));
        addRow("role same", 0, "music.setTrackRole", payloadOf("{'trackId':'a1','role':'drums'}"));
        addRow("role clear", 0, "music.setTrackRole", payloadOf("{'trackId':'a1','role':''}"));
        addRow("role clear none", 0, "music.setTrackRole", payloadOf("{'trackId':'a3','role':''}"));
        addRow("role bad", 0, "music.setTrackRole", payloadOf("{'trackId':'a3','role':'kazoo'}"));
        addRow("role midi track", 0, "music.setTrackRole", payloadOf("{'trackId':'m1','role':'bass'}"));
        addRow("role missing", 0, "music.setTrackRole", payloadOf("{'trackId':'zz','role':'bass'}"));
        // music.recordPrompt
        addRow("prompt new", 0, "music.recordPrompt", payloadOf("{'prompt':'  fresh  '}"));
        addRow("prompt moves", 0, "music.recordPrompt", payloadOf("{'prompt':'second'}"));
        addRow("prompt same lead", 0, "music.recordPrompt", payloadOf("{'prompt':'first'}"));
        addRow("prompt empty", 0, "music.recordPrompt", payloadOf("{'prompt':'   '}"));
        addRow("prompt no music", 1, "music.recordPrompt", payloadOf("{'prompt':'x'}"));
        // music.insertPlaceholder
        addRow("place ok", 0, "music.insertPlaceholder", QJsonObject{{"clip", placeholder("ph", "a3", 1000, 2000)}});
        addRow("place overlap", 0, "music.insertPlaceholder", QJsonObject{{"clip", placeholder("ph", "a1", 1000, 2000)}});
        addRow("place touching", 0, "music.insertPlaceholder", QJsonObject{{"clip", placeholder("ph", "a1", 4000, 500)}});
        addRow("place locked track", 0, "music.insertPlaceholder", QJsonObject{{"clip", placeholder("ph", "a2", 5000, 2000)}});
        addRow("place midi track", 0, "music.insertPlaceholder", QJsonObject{{"clip", placeholder("ph", "m1", 9000, 2000)}});
        addRow("place missing track", 0, "music.insertPlaceholder", QJsonObject{{"clip", placeholder("ph", "zz", 1000, 2000)}});
        addRow("place taken id", 0, "music.insertPlaceholder", QJsonObject{{"clip", placeholder("aud", "a3", 1000, 2000)}});
        addRow("place bad time", 0, "music.insertPlaceholder", QJsonObject{{"clip", with(placeholder("ph", "a3", 1000, 2000), {{"durationMs", 0}})}});
        addRow("place video", 0, "music.insertPlaceholder", QJsonObject{{"clip", with(placeholder("ph", "a3", 1000, 2000), {{"mediaType", "video"}})}});
        // music.createMidiClip
        addRow("midi ok", 0, "music.createMidiClip", payloadOf("{'trackId':'m1','startMs':10000,'durationMs':1000,'id':'newm'}"));
        addRow("midi extends", 0, "music.createMidiClip", payloadOf("{'trackId':'m1','startMs':40000,'durationMs':1000,'id':'newm','name':'  riff '}"));
        addRow("midi overlap", 0, "music.createMidiClip", payloadOf("{'trackId':'m1','startMs':1000,'durationMs':1000,'id':'newm'}"));
        addRow("midi locked", 0, "music.createMidiClip", payloadOf("{'trackId':'m2','startMs':9000,'durationMs':1000,'id':'newm'}"));
        addRow("midi audio track", 0, "music.createMidiClip", payloadOf("{'trackId':'a3','startMs':9000,'durationMs':1000,'id':'newm'}"));
        addRow("midi bad", 0, "music.createMidiClip", payloadOf("{'trackId':'m1','startMs':-1,'durationMs':1000,'id':'newm'}"));
        addRow("midi bare", 1, "music.createMidiClip", payloadOf("{'trackId':'m1','startMs':5000,'durationMs':1000,'id':'newm'}"));
        // takes
        addRow("select take", 0, "music.selectTake", payloadOf("{'clipId':'aud','takeId':'t2'}"));
        addRow("select active", 0, "music.selectTake", payloadOf("{'clipId':'aud','takeId':'t1'}"));
        addRow("select missing take", 0, "music.selectTake", payloadOf("{'clipId':'aud','takeId':'zz'}"));
        addRow("select locked track", 0, "music.selectTake", payloadOf("{'clipId':'audOnLocked','takeId':'t4'}"));
        addRow("select missing clip", 0, "music.selectTake", payloadOf("{'clipId':'zz','takeId':'t1'}"));
        addRow("delete take", 0, "music.deleteTake", payloadOf("{'clipId':'aud','takeId':'t2'}"));
        addRow("delete active", 0, "music.deleteTake", payloadOf("{'clipId':'aud','takeId':'t1'}"));
        addRow("delete locked", 0, "music.deleteTake", payloadOf("{'clipId':'audOnLocked','takeId':'t4'}"));
        addRow("select video tv1", 0, "music.selectTake", payloadOf("{'clipId':'tk','takeId':'tv1'}"));
        addRow("select video tv2", 0, "music.selectTake", payloadOf("{'clipId':'tk','takeId':'tv2'}"));
        addRow("select video tv3", 0, "music.selectTake", payloadOf("{'clipId':'tk','takeId':'tv3'}"));
        addRow("select video tv4", 0, "music.selectTake", payloadOf("{'clipId':'tk','takeId':'tv4'}"));
        addRow("select video tv5", 0, "music.selectTake", payloadOf("{'clipId':'tk','takeId':'tv5'}"));
        addRow("select video tv6", 0, "music.selectTake", payloadOf("{'clipId':'tk','takeId':'tv6'}"));
        addRow("select video tv7", 0, "music.selectTake", payloadOf("{'clipId':'tk','takeId':'tv7'}"));
        addRow("select video tv8", 0, "music.selectTake", payloadOf("{'clipId':'tk','takeId':'tv8'}"));
        addRow("select video zz", 0, "music.selectTake", payloadOf("{'clipId':'tk','takeId':'zz'}"));
        addRow("delete video take", 0, "music.deleteTake", payloadOf("{'clipId':'tk','takeId':'tv5'}"));
        addRow("delete video active", 0, "music.deleteTake", payloadOf("{'clipId':'tk','takeId':'tv1'}"));
        // applyResult
        addRow("result text2music", 0, "music.applyResult", result("aud", "text2music", "r1", "assetNew"));
        addRow("result repaint", 0, "music.applyResult", result("aud", "repaint", "r2", "assetNew"));
        addRow("result lego", 0, "music.applyResult", result("aud", "lego", "r3", "assetNew"));
        addRow("result held", 0, "music.applyResult", result("aud", "text2music", "r1", "assetB"));
        addRow("result bad task", 0, "music.applyResult", result("aud", "edit", "r1", "assetNew"));
        addRow("result no request", 0, "music.applyResult", result("aud", "text2music", "", "assetNew"));
        addRow("result locked", 0, "music.applyResult", result("audLocked", "text2music", "r1", "assetNew"));
        addRow("result on locked track", 0, "music.applyResult", result("audOnLocked", "text2music", "r1", "assetNew"));
        addRow("result video", 0, "music.applyResult", result("vid", "text2music", "r1", "assetNew"));
        addRow("result no asset", 0, "music.applyResult", result("aud", "text2music", "r1", ""));
        addRow("result orphan", 0, "music.applyResult",
               result("ph", "text2music", "r1", "assetNew", {{"insertClip", placeholder("ph", "a3", 1000, 2000)}}));
        addRow("result orphan blocked", 0, "music.applyResult",
               result("ph", "text2music", "r1", "assetNew", {{"insertClip", placeholder("ph", "a1", 1000, 2000)}}));
        addRow("result orphan repaint", 0, "music.applyResult",
               result("ph", "repaint", "r1", "assetNew", {{"insertClip", placeholder("ph", "a3", 1000, 2000)}}));
        addRow("result missing", 0, "music.applyResult", result("zz", "text2music", "r1", "assetNew"));
        addRow("result repaint no tempo", 1, "music.applyResult", result("midi", "repaint", "r1", "assetNew"));
        // join_clips
        addRow("join audio", 0, "join_clips", payloadOf("{'clips':['j1','j2']}"));
        addRow("join audio by name", 0, "join_clips", payloadOf("{'selectedClipIds':['clip j1','j2']}"));
        addRow("join midi", 0, "join_clips", payloadOf("{'clips':['mj1','mj2']}"));
        addRow("join midi looped", 0, "join_clips", payloadOf("{'clips':['midi','midi2']}"));
        addRow("join one", 0, "join_clips", payloadOf("{'clips':['j1']}"));
        addRow("join none", 0, "join_clips", payloadOf("{}"));
        addRow("join gap audio", 0, "join_clips", payloadOf("{'clips':['j1','j3']}"));
        addRow("join mixed tracks", 0, "join_clips", payloadOf("{'clips':['j1','mj1']}"));
        addRow("join video", 0, "join_clips", payloadOf("{'clips':['vid','lnkV']}"));
        addRow("join locked", 0, "join_clips", payloadOf("{'clips':['audLocked','aud']}"));
        addRow("join missing", 0, "join_clips", payloadOf("{'clips':['j1','zz']}"));
        addRow("join generated audio", 0, "join_clips", payloadOf("{'clips':['aud','audLoop']}"));
        // duplicate_clip
        addRow("dup", 0, "duplicate_clip", payloadOf("{'clipId':'aud'}"));
        addRow("dup count", 0, "duplicate_clip", payloadOf("{'clipId':'midi2','count':3,'gapMs':500}"));
        addRow("dup at ms", 0, "duplicate_clip", payloadOf("{'clipId':'midi2','atMs':20000}"));
        addRow("dup at bar", 0, "duplicate_clip", payloadOf("{'clipId':'midi2','atBar':20}"));
        addRow("dup midi notes", 0, "duplicate_clip", payloadOf("{'clipId':'mj1','count':2}"));
        addRow("dup linked", 0, "duplicate_clip", payloadOf("{'clipId':'lnkA'}"));
        addRow("dup group", 0, "duplicate_clip", payloadOf("{'clipId':'grp','count':2}"));
        addRow("dup count zero", 0, "duplicate_clip", payloadOf("{'clipId':'aud','count':0}"));
        addRow("dup count text", 0, "duplicate_clip", payloadOf("{'clipId':'aud','count':'2'}"));
        addRow("dup count big", 0, "duplicate_clip", payloadOf("{'clipId':'aud','count':65}"));
        addRow("dup before zero", 0, "duplicate_clip", payloadOf("{'clipId':'midi2','gapMs':-5000,'count':2}"));
        addRow("dup missing", 0, "duplicate_clip", payloadOf("{'clipId':'zz'}"));
        addRow("dup locked clip", 0, "duplicate_clip", payloadOf("{'clipId':'audLocked'}"));
        addRow("dup onto locked track", 0, "duplicate_clip", payloadOf("{'clipId':'midiLocked'}"));
        addRow("dup bare", 1, "duplicate_clip", payloadOf("{'clipId':'midi'}"));
        // set_clip_params
        addRow("params name", 0, "set_clip_params", payloadOf("{'clipId':'aud','name':'renamed'}"));
        addRow("params target patch", 0, "set_clip_params", payloadOf("{'target':'clip aud','patch':{'volumeDb':-6,'muted':true}}"));
        addRow("params color", 0, "set_clip_params", payloadOf("{'clipId':'aud','labelColor':'#ff0000'}"));
        addRow("params color bad", 0, "set_clip_params", payloadOf("{'clipId':'aud','labelColor':''}"));
        addRow("params color null", 0, "set_clip_params", payloadOf("{'clipId':'aud','labelColor':null}"));
        addRow("params opacity", 0, "set_clip_params", payloadOf("{'clipId':'vid','opacity':0.5,'blendMode':'screen','borderRadius':4}"));
        addRow("params opacity bad", 0, "set_clip_params", payloadOf("{'clipId':'vid','opacity':2}"));
        addRow("params crop", 0, "set_clip_params", payloadOf("{'clipId':'vid','crop':{'left':0.1,'right':0.1,'top':0,'bottom':0}}"));
        addRow("params fade", 0, "set_clip_params", payloadOf("{'clipId':'aud','fadeInMs':100,'fadeInShape':'sCurve'}"));
        addRow("params fade bad", 0, "set_clip_params", payloadOf("{'clipId':'aud','fadeInShape':'zigzag'}"));
        addRow("params transpose", 0, "set_clip_params", payloadOf("{'clipId':'midi','transpose':5,'velocityOffset':-10}"));
        addRow("params transpose zero", 0, "set_clip_params", payloadOf("{'clipId':'midi','transpose':0}"));
        addRow("params transpose audio", 0, "set_clip_params", payloadOf("{'clipId':'aud','transpose':5}"));
        addRow("params transpose bad", 0, "set_clip_params", payloadOf("{'clipId':'midi','transpose':49}"));
        addRow("params quantize", 0, "set_clip_params", payloadOf("{'clipId':'midi','quantize':{'grid':'1/8','strength':50}}"));
        addRow("params quantize bad", 0, "set_clip_params", payloadOf("{'clipId':'midi','quantize':{'grid':'1/3','strength':50}}"));
        addRow("params locked", 0, "set_clip_params", payloadOf("{'clipId':'audLocked','name':'x'}"));
        addRow("params unlock", 0, "set_clip_params", payloadOf("{'clipId':'audLocked','locked':false}"));
        addRow("params lock", 0, "set_clip_params", payloadOf("{'clipId':'aud','locked':true}"));
        addRow("params locked track", 0, "set_clip_params", payloadOf("{'clipId':'midiLocked','name':'x'}"));
        addRow("params unsupported", 0, "set_clip_params", payloadOf("{'clipId':'aud','bogus':1}"));
        addRow("params bad state", 0, "set_clip_params", payloadOf("{'clipId':'aud','muted':'yes'}"));
        addRow("params move", 0, "set_clip_params", payloadOf("{'clipId':'midi2','startMs':20000}"));
        addRow("params move track", 0, "set_clip_params", payloadOf("{'clipId':'midi2','trackId':'m3'}"));
        addRow("params move linked", 0, "set_clip_params", payloadOf("{'clipId':'lnkA','startMs':41000}"));
        addRow("params move group", 0, "set_clip_params", payloadOf("{'clipId':'grp','startMs':70000}"));
        addRow("params duration", 0, "set_clip_params", payloadOf("{'clipId':'imp','durationMs':1000}"));
        addRow("params duration linked", 0, "set_clip_params", payloadOf("{'clipId':'lnkA','durationMs':1000}"));
        addRow("params duration unlinked", 0, "set_clip_params", payloadOf("{'clipId':'lnkA','durationMs':1000,'linked':false}"));
        addRow("params duration group", 0, "set_clip_params", payloadOf("{'clipId':'grp','durationMs':3000}"));
        addRow("params duration zero", 0, "set_clip_params", payloadOf("{'clipId':'imp','durationMs':0}"));
        addRow("params duration remap", 0, "set_clip_params", payloadOf("{'clipId':'remap','durationMs':1000}"));
        addRow("params in point", 0, "set_clip_params", payloadOf("{'clipId':'imp','inPointMs':1000}"));
        addRow("params in point linked", 0, "set_clip_params", payloadOf("{'clipId':'lnkA','inPointMs':300}"));
        addRow("params in point group", 0, "set_clip_params", payloadOf("{'clipId':'grp','inPointMs':300}"));
        addRow("params out point", 0, "set_clip_params", payloadOf("{'clipId':'imp','outPointMs':2000}"));
        addRow("params out below in", 0, "set_clip_params", payloadOf("{'clipId':'imp','outPointMs':100}"));
        addRow("params source limit", 0, "set_clip_params", payloadOf("{'clipId':'imp','outPointMs':9000,'maxSourceDurationMs':3000}"));
        addRow("params source limit bad", 0, "set_clip_params", payloadOf("{'clipId':'imp','outPointMs':900,'maxSourceDurationMs':-1}"));
        addRow("params speed", 0, "set_clip_params", payloadOf("{'clipId':'imp','speedMultiplier':2}"));
        addRow("params speed linked", 0, "set_clip_params", payloadOf("{'clipId':'lnkA','speedMultiplier':2}"));
        addRow("params speed remap", 0, "set_clip_params", payloadOf("{'clipId':'remap','speedMultiplier':2}"));
        addRow("params speed bad", 0, "set_clip_params", payloadOf("{'clipId':'imp','speedMultiplier':0}"));
        addRow("params font size", 0, "set_clip_params", payloadOf("{'clipId':'txt','fontSizePx':72}"));
        addRow("params font size none", 0, "set_clip_params", payloadOf("{'clipId':'vid','fontSizePx':72}"));
        addRow("params text style", 0, "set_clip_params", payloadOf("{'clipId':'txt','textStyle':{'color':'#000000','align':'center'}}"));
        addRow("params text style bad", 0, "set_clip_params", payloadOf("{'clipId':'txt','textStyle':{'align':'diagonal'}}"));
        addRow("params transform", 0, "set_clip_params", payloadOf("{'clipId':'vid','transform':{'rotation':10,'position':{'x':5}}}"));
        addRow("params audio effects", 0, "set_clip_params", payloadOf("{'clipId':'aud','audioEffects':[{'id':'g','type':'gain','enabled':true,'gainDb':3}]}"));
        addRow("params audio effects bad", 0, "set_clip_params", payloadOf("{'clipId':'aud','audioEffects':[{'id':'g','type':'gain','enabled':true}]}"));
        addRow("params missing", 0, "set_clip_params", payloadOf("{'clipId':'zz','name':'x'}"));
        addRow("params same", 0, "set_clip_params", payloadOf("{'clipId':'aud','name':'clip aud'}"));
        addRow("params bare", 1, "set_clip_params", payloadOf("{'clipId':'midi','name':'riff'}"));
        // removeTakes
        addRow("remove unused", 0, "music.removeTakes", payloadOf("{'takes':[{'clipId':'aud','takeId':'t2'}]}"));
        addRow("remove active", 0, "music.removeTakes", payloadOf("{'takes':[{'clipId':'aud','takeId':'t1'}]}"));
        addRow("remove plain take", 0, "music.removeTakes", payloadOf("{'takes':[{'clipId':'aud','takeId':'t3'}]}"));
        addRow("remove locked track", 0, "music.removeTakes", payloadOf("{'takes':[{'clipId':'audOnLocked','takeId':'t4'}]}"));
        addRow("remove several", 0, "music.removeTakes", payloadOf("{'takes':[{'clipId':'aud','takeId':'t2'},{'clipId':'aud','takeId':'t3'},{'clipId':'nope','takeId':'x'}]}"));
        addRow("remove none", 0, "music.removeTakes", payloadOf("{'takes':[]}"));
        sectionRows();
    }

private:
    static void sectionRows() {
        // insert_time
        addRow("ins ms", 2, "insert_time", payloadOf("{'atMs':3000,'ms':1000}"));
        addRow("ins bars", 2, "insert_time", payloadOf("{'atBar':2,'bars':1}"));
        addRow("ins beat", 2, "insert_time", payloadOf("{'atBar':2,'beat':3,'ms':500}"));
        addRow("ins tracks", 2, "insert_time", payloadOf("{'atMs':3000,'ms':1000,'trackIds':['m1','a1']}"));
        addRow("ins hex track", 2, "insert_time", payloadOf("{'atMs':3000,'ms':1000,'trackIds':['0123456789ab']}"));
        addRow("ins group", 2, "insert_time", payloadOf("{'atMs':16500,'ms':1000}"));
        addRow("ins loop", 2, "insert_time", payloadOf("{'atMs':10000,'ms':700}"));
        addRow("ins pattern loop", 2, "insert_time", payloadOf("{'atMs':16500,'ms':250,'trackIds':['m1']}"));
        addRow("ins caption", 2, "insert_time", payloadOf("{'atMs':10200,'ms':300}"));
        addRow("ins locked", 2, "insert_time", payloadOf("{'atMs':24500,'ms':500}"));
        addRow("ins end", 2, "insert_time", payloadOf("{'atMs':40000,'ms':1000}"));
        addRow("ins both lengths", 2, "insert_time", payloadOf("{'atMs':0,'ms':1,'bars':1}"));
        addRow("ins no length", 2, "insert_time", payloadOf("{'atMs':0}"));
        addRow("ins zero", 2, "insert_time", payloadOf("{'atMs':0,'ms':0}"));
        addRow("ins both positions", 2, "insert_time", payloadOf("{'atMs':0,'atBar':1,'ms':10}"));
        addRow("ins beat no bar", 2, "insert_time", payloadOf("{'atMs':0,'beat':2,'ms':10}"));
        addRow("ins bad bar", 2, "insert_time", payloadOf("{'atBar':0,'ms':10}"));
        addRow("ins bad beat", 2, "insert_time", payloadOf("{'atBar':1,'beat':0,'ms':10}"));
        addRow("ins negative", 2, "insert_time", payloadOf("{'atMs':-1,'ms':10}"));
        addRow("ins tracks not array", 2, "insert_time", payloadOf("{'atMs':0,'ms':10,'trackIds':'a1'}"));
        addRow("ins missing track", 2, "insert_time", payloadOf("{'atMs':0,'ms':10,'trackIds':['zz']}"));
        addRow("ins music fixture", 0, "insert_time", payloadOf("{'atMs':1000,'ms':500}"));
        addRow("ins bare", 1, "insert_time", payloadOf("{'atBar':1,'beat':2,'bars':1}"));
        // delete_time
        addRow("del ms", 2, "delete_time", payloadOf("{'fromMs':2000,'toMs':4000}"));
        addRow("del bars", 2, "delete_time", payloadOf("{'fromBar':2,'toBar':3}"));
        addRow("del origin", 2, "delete_time", payloadOf("{'fromMs':0,'toMs':1000}"));
        addRow("del origin inside", 2, "delete_time", payloadOf("{'fromMs':200,'toMs':400}"));
        addRow("del tracks origin", 2, "delete_time", payloadOf("{'fromMs':0,'toMs':1000,'trackIds':['m1']}"));
        addRow("del tracks", 2, "delete_time", payloadOf("{'fromMs':2500,'toMs':5000,'trackIds':['m1','a1']}"));
        addRow("del group", 2, "delete_time", payloadOf("{'fromMs':15000,'toMs':18000}"));
        addRow("del whole group", 2, "delete_time", payloadOf("{'fromMs':14000,'toMs':20000,'trackIds':['g1']}"));
        addRow("del media", 2, "delete_time", payloadOf("{'fromMs':0,'toMs':6000,'trackIds':['v1']}"));
        addRow("del marker", 2, "delete_time", payloadOf("{'fromMs':900,'toMs':1100}"));
        addRow("del caption", 2, "delete_time", payloadOf("{'fromMs':10000,'toMs':11000}"));
        addRow("del pattern", 2, "delete_time", payloadOf("{'fromMs':11000,'toMs':16500,'trackIds':['m1']}"));
        addRow("del lanes", 2, "delete_time", payloadOf("{'fromMs':5000,'toMs':13000,'trackIds':['m1']}"));
        addRow("del locked clip", 2, "delete_time", payloadOf("{'fromMs':20500,'toMs':22000}"));
        addRow("del locked chords", 2, "delete_time", payloadOf("{'fromMs':24300,'toMs':24800,'trackIds':['m2']}"));
        addRow("del reversed", 2, "delete_time", payloadOf("{'fromMs':2000,'toMs':1000}"));
        addRow("del mixed", 2, "delete_time", payloadOf("{'fromMs':0,'toBar':2}"));
        addRow("del no time", 2, "delete_time", payloadOf("{}"));
        addRow("del empty range", 2, "delete_time", payloadOf("{'fromMs':40000,'toMs':41000}"));
        addRow("del music fixture", 0, "delete_time", payloadOf("{'fromMs':1000,'toMs':2500}"));
        addRow("del bare", 1, "delete_time", payloadOf("{'fromMs':500,'toMs':1000}"));
        // duplicate_range
        addRow("dup range", 2, "duplicate_range", payloadOf("{'fromMs':2000,'toMs':6000}"));
        addRow("dup range bars", 2, "duplicate_range", payloadOf("{'fromBar':1,'toBar':3}"));
        addRow("dup range linked", 2, "duplicate_range", payloadOf("{'fromMs':0,'toMs':6000,'trackIds':['a1','v1']}"));
        addRow("dup range one link", 2, "duplicate_range", payloadOf("{'fromMs':0,'toMs':6000,'trackIds':['a1']}"));
        addRow("dup range pattern", 2, "duplicate_range", payloadOf("{'fromMs':10000,'toMs':18000,'trackIds':['m1']}"));
        addRow("dup range group", 2, "duplicate_range", payloadOf("{'fromMs':13000,'toMs':21000}"));
        addRow("dup range locked", 2, "duplicate_range", payloadOf("{'fromMs':24000,'toMs':26000}"));
        addRow("dup range bad", 2, "duplicate_range", payloadOf("{'fromMs':6000,'toMs':6000}"));
        addRow("dup range music fixture", 0, "duplicate_range", payloadOf("{'fromMs':0,'toMs':4000,'trackIds':['m1']}"));
        // paste_range
        const auto whole = sectionContent(payloadOf("{'fromMs':0,'toMs':6000}"));
        const auto midi = sectionContent(payloadOf("{'fromMs':1000,'toMs':5000,'trackIds':['m1']}"));
        const auto group = sectionContent(payloadOf("{'fromMs':13000,'toMs':21000,'trackIds':['g1','a1']}"));
        addRow("paste insert", 2, "paste_range", QJsonObject{{"atMs", 2000}, {"content", whole}});
        addRow("paste overwrite", 2, "paste_range", QJsonObject{{"atMs", 2000}, {"mode", "overwrite"}, {"content", whole}});
        addRow("paste midi insert", 2, "paste_range", QJsonObject{{"atBar", 5}, {"content", midi}});
        addRow("paste midi overwrite", 2, "paste_range", QJsonObject{{"atMs", 9000}, {"mode", "overwrite"}, {"content", midi}});
        addRow("paste group", 2, "paste_range", QJsonObject{{"atMs", 26000}, {"content", group}});
        addRow("paste bad mode", 2, "paste_range", QJsonObject{{"atMs", 0}, {"mode", "merge"}, {"content", midi}});
        addRow("paste empty", 2, "paste_range", QJsonObject{{"atMs", 0}, {"content", QJsonObject{{"lengthMs", 0}}}});
        addRow("paste no position", 2, "paste_range", QJsonObject{{"content", midi}});
        addRow("paste hex track", 2, "paste_range", payloadOf(
            "{'atMs':1000,'mode':'overwrite','content':{'lengthMs':1000,"
            "'clips':[{'id':'x1','trackId':'0123456789ab','mediaType':'midi','startMs':0,'durationMs':500,'name':'x',"
            "'notes':[{'id':'q1','pitch':60,'velocity':90,'startTick':0,'durationTick':100}]}],"
            "'chords':[{'trackId':'0123456789ab','chords':[{'id':'k1','startTick':0,'durationTick':960,'root':0,'quality':'min','inversion':0}]}],"
            "'automation':[{'trackId':'0123456789ab','laneId':'nl','target':{'kind':'mixer','param':'volumeDb'},'enabled':false,"
            "'points':[{'timeMs':0,'value':1},{'timeMs':1000,'value':0}]}]}}"));
        addRow("paste lane merge", 2, "paste_range", payloadOf(
            "{'atMs':4000,'mode':'overwrite','content':{'lengthMs':2000,"
            "'automation':[{'trackId':'m1','laneId':'other','target':{'kind':'mixer','param':'volumeDb'},"
            "'points':[{'timeMs':0,'value':-6},{'timeMs':2000,'value':-1}]}]}}"));
        addRow("paste missing track", 2, "paste_range", payloadOf(
            "{'atMs':0,'content':{'lengthMs':500,'clips':[{'id':'x1','trackId':'zz','mediaType':'midi','startMs':0,'durationMs':500}]}}"));
        addRow("paste locked", 2, "paste_range", payloadOf(
            "{'atMs':0,'content':{'lengthMs':500,'clips':[{'id':'x1','trackId':'m2','mediaType':'midi','startMs':0,'durationMs':500}]}}"));
        addRow("paste bare markers", 3, "paste_range", payloadOf(
            "{'atMs':500,'content':{'lengthMs':1000,'markers':[{'id':'k','timeMs':200,'label':'m'}],"
            "'mediaTracks':[{'id':'mtx','kind':'reframe','samples':[]}]}}"));
        addRow("paste ambiguous hex", 2, "paste_range", payloadOf(
            "{'atMs':0,'content':{'lengthMs':500,'chords':[{'trackId':'abcdefabcdef','chords':[]}]}}"));
        // split_clip, join_clips, duplicate_clip and set_clip_params on fixture 2
        addRow("split linked rich", 2, "split_clip", payloadOf("{'clipId':'au1','atMs':3000}"));
        addRow("split media", 2, "split_clip", payloadOf("{'clipId':'vi1','atMs':3000}"));
        addRow("split caption", 2, "split_clip", payloadOf("{'clipId':'cap','atMs':10500}"));
        addRow("split midi loop", 2, "split_clip", payloadOf("{'clipId':'mid1','atMs':6000,'crossing':'split'}"));
        addRow("split midi expression", 2, "split_clip", payloadOf("{'clipId':'mid1','atMs':1500,'crossing':'split'}"));
        addRow("split pattern", 2, "split_clip", payloadOf("{'clipId':'pat1','atMs':11000}"));
        addRow("split pattern shuffle", 2, "split_clip", payloadOf("{'clipId':'pat2','atMs':17500}"));
        addRow("split group", 2, "split_clip", payloadOf("{'clipId':'grp','atMs':15000}"));
        addRow("join loop and pattern", 2, "join_clips", payloadOf("{'clips':['mid1','pat1']}"));
        addRow("join patterns kept", 2, "join_clips", payloadOf("{'clips':['pat1','pat3']}"));
        addRow("join patterns shuffle", 2, "join_clips", payloadOf("{'clips':['pat3','pat2']}"));
        addRow("join audio linked", 2, "join_clips", payloadOf("{'clips':['au1','au2']}"));
        addRow("join group", 2, "join_clips", payloadOf("{'clips':['gc1','gc2']}"));
        addRow("dup group rich", 2, "duplicate_clip", payloadOf("{'clipId':'grp'}"));
        addRow("dup linked rich", 2, "duplicate_clip", payloadOf("{'clipId':'au1','atMs':30000}"));
        addRow("dup midi rich", 2, "duplicate_clip", payloadOf("{'clipId':'mid1','count':2}"));
        addRow("dup media rich", 2, "duplicate_clip", payloadOf("{'clipId':'vi1','atBar':20}"));
        addRow("dup locked track rich", 2, "duplicate_clip", payloadOf("{'clipId':'lk'}"));
        addRow("params caption style", 2, "set_clip_params", payloadOf("{'clipId':'cap','captionStyle':{'color':'#ff0000','fontSizeFrac':0.1}}"));
        addRow("params caption style bad", 2, "set_clip_params", payloadOf("{'clipId':'cap','captionStyle':{'fontSizeFrac':2}}"));
        addRow("params caption none", 2, "set_clip_params", payloadOf("{'clipId':'ov1','captionStyle':{'color':'#ff0000'}}"));
        addRow("params in linked media", 2, "set_clip_params", payloadOf("{'clipId':'au1','inPointMs':500}"));
        addRow("params duration media", 2, "set_clip_params", payloadOf("{'clipId':'vi1','durationMs':3000}"));
        addRow("params in animations", 2, "set_clip_params", payloadOf("{'clipId':'vi1','inPointMs':1000,'linked':false}"));
        addRow("params in caption", 2, "set_clip_params", payloadOf("{'clipId':'cap','inPointMs':500}"));
        addRow("params in pattern", 2, "set_clip_params", payloadOf("{'clipId':'pat1','inPointMs':500}"));
        addRow("params duration group rich", 2, "set_clip_params", payloadOf("{'clipId':'grp','durationMs':5000}"));
        addRow("params start group rich", 2, "set_clip_params", payloadOf("{'clipId':'grp','startMs':30000,'name':'moved'}"));
        addRow("params group source", 2, "set_clip_params", payloadOf("{'clipId':'grp','inPointMs':10}"));
        addRow("params shape", 2, "set_clip_params", payloadOf("{'clipId':'ov1','shapeStyle':{'kind':'rect'}}"));
        addRow("params shape line", 2, "set_clip_params", payloadOf("{'clipId':'ov1','shapeStyle':{'kind':'line','dash':[2,3]}}"));
        addRow("params shape bad", 2, "set_clip_params", payloadOf("{'clipId':'ov1','shapeStyle':{'kind':'blob'}}"));
        addRow("params text style rich", 2, "set_clip_params", payloadOf("{'clipId':'ov1','textStyle':{'fontWeight':600,'align':'left','text':'yo'},'fontSizePx':30}"));
        addRow("params text clear", 2, "set_clip_params", payloadOf("{'clipId':'ov1','textStyle':{'fontWeight':600}}"));
        addRow("params text remove", 2, "set_clip_params", payloadOf("{'clipId':'cap','textStyle':{'align':null}}"));
        addRow("params caption decorations", 2, "set_clip_params", payloadOf("{'clipId':'cap','captionStyle':{'outline':{'color':'#000000','widthPx':2},'background':{'color':'#111111','paddingPx':4,'radiusPx':2},'activeColor':'#00ff00','fontFamily':'Inter','bottomMarginFrac':0.2}}"));
        addRow("params caption extra keys", 2, "set_clip_params", payloadOf("{'clipId':'cap','captionStyle':{'glowPx':3,'outline':{'color':'#000000','widthPx':1,'blur':2}}}"));
        addRow("params text decorations", 2, "set_clip_params", payloadOf("{'clipId':'ov1','textStyle':{'stroke':{'color':'#000000','widthPx':2},'shadow':{'color':'#000000','blurPx':4,'offsetX':1,'offsetY':-2},'background':{'color':'#222222','paddingPx':3,'radiusPx':1},'strikethrough':true,'verticalAlign':'top','fontStyle':'italic','letterSpacingPx':1,'lineHeight':1.2,'maxWidthFrac':0.5,'path':'M0 0','fontFamily':'Inter'}}"));
        addRow("params text fill solid", 2, "set_clip_params", payloadOf("{'clipId':'ov1','textStyle':{'fill':{'type':'solid','color':'#ff0000'},'glow':2}}"));
        addRow("params text fill gradient", 2, "set_clip_params", payloadOf("{'clipId':'cap','textStyle':{'fill':{'type':'linear','angle':90,'stops':[{'offset':0,'color':'#000000'},{'offset':1,'color':'#ffffff'}]}}}"));
        addRow("params text remove many", 2, "set_clip_params", payloadOf("{'clipId':'cap','textStyle':{'fontWeight':null,'path':null,'stroke':null,'glow':null,'text':'new'}}"));
        addRow("params text null required", 2, "set_clip_params", payloadOf("{'clipId':'cap','textStyle':{'color':null}}"));
        addRow("params text size only", 2, "set_clip_params", payloadOf("{'clipId':'cap','fontSizePx':22}"));
        addRow("params text size no text", 2, "set_clip_params", payloadOf("{'clipId':'vi1','fontSizePx':22}"));
        addRow("params text new style", 2, "set_clip_params", payloadOf("{'clipId':'vi1','textStyle':{'text':'new','fontSizePx':20}}"));
        addRow("params text new no text", 2, "set_clip_params", payloadOf("{'clipId':'vi1','textStyle':{'fontSizePx':20}}"));
        addRow("params quantize clear", 2, "set_clip_params", payloadOf("{'clipId':'mid1','quantize':null}"));
        addRow("params transpose clear", 2, "set_clip_params", payloadOf("{'clipId':'mid1','transpose':0,'velocityOffset':3}"));
        addRow("params blend null", 2, "set_clip_params", payloadOf("{'clipId':'vi1','blendMode':null,'crop':null,'hidden':true}"));
        addRow("params fades", 2, "set_clip_params", payloadOf("{'clipId':'au1','fadeOutMs':0,'fadeOutShape':'minus3dB','volumeDb':0}"));
        addRow("params transform rich", 2, "set_clip_params", payloadOf("{'clipId':'vi1','transform':{'scale':{'x':2},'anchor':{'y':0.25},'perspective':800}}"));
        addRow("params transform bad", 2, "set_clip_params", payloadOf("{'clipId':'vi1','transform':{'skew':1}}"));
        addRow("params speed rich", 2, "set_clip_params", payloadOf("{'clipId':'au2','speedMultiplier':0.5}"));
        addRow("params locked rich", 2, "set_clip_params", payloadOf("{'clipId':'lockc','locked':false}"));
    }

private slots:
    void readSection_data() {
        QTest::addColumn<QJsonObject>("range");
        QTest::newRow("read all") << payloadOf("{'fromMs':0,'toMs':30000}");
        QTest::newRow("read cut") << payloadOf("{'fromMs':2000,'toMs':5500}");
        QTest::newRow("read tracks") << payloadOf("{'fromMs':1000,'toMs':17000,'trackIds':['m1','g1']}");
        QTest::newRow("read bars") << payloadOf("{'fromBar':2,'toBar':5}");
    }
    // readSectionContent on the typed document against the fixed expected content.
    void readSection() {
        QFETCH(QJsonObject, range);
        const auto typed = sectionContent(range);
        const auto key = "read " + QString::fromLatin1(QTest::currentDataTag());
        if (writing()) {
            expectedRows().insert(key, typed);
        } else {
            QVERIFY2(expectedRows().contains(key), qPrintable("no expected row " + key));
            QCOMPARE(typed, expectedRows().value(key).toObject());
        }
    }


    // A local benchmark, run with NT_MUSIC_BENCH=1: delete_time and paste_range
    // 20 times each on the stress document (2000 clips, 20000 notes, 500 markers)
    // through the registered edit.
    void benchmark_data() {
        QTest::addColumn<QString>("name");
        QTest::newRow("delete_time") << QStringLiteral("delete_time");
        QTest::newRow("paste_range") << QStringLiteral("paste_range");
    }
    void benchmark() {
        if (!qEnvironmentVariableIsSet("NT_MUSIC_BENCH")) { QSKIP("Set NT_MUSIC_BENCH=1 to run the benchmark."); }
        QFETCH(QString, name);
        StressStats stats;
        const auto raw = buildStressDocument(stats);
        const auto root = std::make_shared<const schema::Document>(app::parseAndNormalizeDocument(raw));
        QJsonObject payload{{"fromMs", 60000}, {"toMs", 70000}};
        if (name == u"paste_range") {
            const auto content = edit::section::readSectionContent(*root, {{"fromMs", 10000}, {"toMs", 20000}});
            payload = {{"atMs", 30000}, {"content", content}};
        }
        const auto edit = app::findEdit(name);
        std::vector<double> times;
        for (int i = 0; i < 20; ++i) {
            QElapsedTimer timer;
            timer.start();
            const auto next = edit(root, payload).root;
            times.push_back(double(timer.nsecsElapsed()) / 1e6);
            QVERIFY(next);
        }
        std::sort(times.begin(), times.end());
        qInfo().noquote() << name << "p50" << times[times.size() / 2] << "ms max" << times.back() << "ms";
    }

    void cleanupTestCase() {
        if (!writing()) { return; }
        QFile file(expectedPath());
        QVERIFY(file.open(QIODevice::WriteOnly | QIODevice::Truncate));
        file.write(QJsonDocument(expectedRows()).toJson(QJsonDocument::Indented));
    }

    void parity() {
        QFETCH(int, fixture);
        QFETCH(QString, name);
        QFETCH(QJsonObject, payload);
        const auto root = std::make_shared<const schema::Document>(schema::Document::fromJson(fixtureDoc(fixture)));
        const auto before = root->toJson();
        const auto functions = editFor(name);
        QVERIFY(functions.typed);
        int counter = 0;
        edit::setIdGenerator([&counter] { return QStringLiteral("%1").arg(++counter, 32, 16, QLatin1Char('0')); });
        QJsonObject jsonResult;
        QString jsonText;
        if (functions.legacy) { jsonText = jsonError([&] { return functions.legacy(before, payload); }, jsonResult); }
        counter = 0;
        app::EditResult typedResult;
        const auto typedText = typedError([&] { return functions.typed(root, payload); }, typedResult);
        edit::setIdGenerator({});
        const auto key = QString::fromLatin1(QTest::currentDataTag());
        const auto got = outcome(root, typedResult, typedText);
        if (writing()) {
            expectedRows().insert(key, got);
        } else {
            QVERIFY2(expectedRows().contains(key), qPrintable("no expected row " + key));
            QVERIFY2(got == expectedRows().value(key).toObject(),
                     qPrintable(QString::fromUtf8(QJsonDocument(got).toJson(QJsonDocument::Compact)) + "\nwant: " +
                                QString::fromUtf8(QJsonDocument(expectedRows().value(key).toObject()).toJson(QJsonDocument::Compact))));
        }
        if (!functions.legacy) { return; }
        QCOMPARE(typedText, jsonText);
        if (!jsonText.isEmpty()) {
            QVERIFY(!typedResult.root);
            return;
        }
        const auto expected = schema::Document::fromJson(jsonResult).toJson();
        const auto actual = (typedResult.root ? typedResult.root : root)->toJson();
        if (actual != expected) {
            qWarning().noquote() << "expected" << QJsonDocument(expected).toJson(QJsonDocument::Compact);
            qWarning().noquote() << "actual  " << QJsonDocument(actual).toJson(QJsonDocument::Compact);
        }
        QVERIFY(actual == expected);
        QCOMPARE(bool(typedResult.root), expected != before);
        if (typedResult.root) {
            for (std::size_t i = 0; i < root->clips.size() && i < typedResult.root->clips.size(); ++i) {
                if (root->clips[i].get() == typedResult.root->clips[i].get()) {
                    QVERIFY2(&root->clips[i].get() == &typedResult.root->clips[i].get(), "an unchanged clip keeps its box");
                }
            }
        }
    }
};

QTEST_GUILESS_MAIN(TestMusicTypedEdits)
#include "tst_musictypededits.moc"
