// The clip chrome and effect edits of group 2 on the typed document: audio levels and
// fades, audio effects, effect apply, patchClip, keyframes, time remap, transitions and
// reframe and crop. Each row runs one edit on one fixture document and compares the result
// with fixtures/chrome-edits-expected.json. A parity test against the JSON edits produced
// those values. A no-op and a refusal have rows too: they return no root.
// Run with NT_WRITE_EXPECTED=1 to write the file again after an intended change.
#include "app/EditRegistry.h"
#include "edit/clipboard/RawDocument.h"
#include "model/DocumentEdit.h"

#include <QElapsedTimer>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QSet>
#include <QTest>
#include <algorithm>
#include <cmath>

using namespace nt::edit;


namespace {

QJsonObject clip(const QString& id, const QString& track, double start, double duration,
                 const QString& mediaType = QStringLiteral("video")) {
    return {{"id", id}, {"trackId", track}, {"name", id}, {"startMs", start}, {"durationMs", duration},
            {"mediaType", mediaType}, {"sourceType", "imported"}, {"status", "generated"}, {"versions", QJsonArray()}};
}
QJsonObject with(QJsonObject object, std::initializer_list<std::pair<QString, QJsonValue>> fields) {
    for (const auto& [key, value] : fields) { object.insert(key, value); }
    return object;
}
QJsonObject curve(const QString& property, std::initializer_list<std::pair<double, double>> keys, const QString& easing = {}) {
    QJsonArray list;
    for (const auto& [t, value] : keys) {
        QJsonObject key{{"t", t}, {"value", value}};
        if (!easing.isEmpty() && t > 0) { key.insert("easing", easing); }
        list.append(key);
    }
    return {{"property", property}, {"keyframes", list}};
}
QJsonArray keyedAnimation() {
    return {QJsonObject{{"id", "anim"}, {"role", "emphasis"}, {"preset", "custom"}, {"durationMs", 4000}, {"delayMs", 0},
                        {"params", QJsonObject{{"keyframed", true}}},
                        {"custom", QJsonObject{{"curves", QJsonArray{curve("rotation", {{0, 0}, {0.5, 45}, {1, 90}}), curve("opacity", {{0, 1}, {1, 0.2}}, "easeIn")}}}}}};
}

// One document that holds every case the rows read.
QJsonObject fixture() {
    const QJsonObject effectFx{{"id", "fx"}, {"type", "blur"}, {"enabled", true}, {"radius", 4}};
    QJsonArray clips{
        with(clip("v1c", "v1", 0, 3000), {{"inPointMs", 0}, {"outPointMs", 3000}, {"volumeDb", -3}, {"fadeInMs", 300}, {"fadeOutMs", 200},
            {"fadeInShape", "sCurve"}, {"linkId", "L"}, {"opacity", 0.8}, {"effects", QJsonArray{effectFx}},
            {"transform", QJsonObject{{"position", QJsonObject{{"x", 0}, {"y", 0}}}, {"scale", QJsonObject{{"x", 1}, {"y", 1}}}, {"rotation", 0}, {"anchor", QJsonObject{{"x", 0.5}, {"y", 0.5}}}}},
            {"paramCurves", QJsonArray{curve("opacity", {{0, 1}, {1000, 0.5}}, "easeIn")}}}),
        with(clip("v2c", "v1", 3000, 2000), {{"inPointMs", 0}, {"outPointMs", 2000},
            {"transitionIn", QJsonObject{{"type", "wipe"}, {"durationMs", 400}, {"direction", "left"}, {"softness", 0.2}, {"easing", "easeIn"}}}}),
        with(clip("a1c", "a1", 0, 3000, "audio"), {{"inPointMs", 0}, {"outPointMs", 3000}, {"linkId", "L"}, {"volumeDb", 0},
            {"audioEffects", QJsonArray{QJsonObject{{"id", "g1"}, {"type", "gain"}, {"enabled", true}, {"gainDb", 0}},
                                        QJsonObject{{"id", "f1"}, {"type", "filter"}, {"enabled", true}, {"mode", "lowpass"}, {"frequency", 1000}, {"q", 1}}}}}),
        with(clip("a2c", "a1", 3000, 2000, "audio"), {{"inPointMs", 0}, {"outPointMs", 2000}, {"fadeInMs", 100}}),
        with(clip("lockedAudio", "a2", 0, 2000, "audio"), {{"locked", true}}),
        clip("onFrozen", "frozen", 0, 2000, "audio"),
        with(clip("m", "m1", 0, 2000, "midi"), {{"volumeDb", 2}}),
        with(clip("img", "v2", 0, 2000, "image"), {{"crop", QJsonObject{{"left", 0.1}, {"right", 0}, {"top", 0}, {"bottom", 0}}}}),
        with(clip("reframed", "v2", 3000, 2000), {{"reframe", QJsonObject{{"mode", "auto"}, {"keyframes", QJsonArray{QJsonObject{{"sourceMs", 0}, {"x", 0.5}, {"y", 0.5}}}}}}}),
        with(clip("remap", "v2", 6000, 2000), {{"inPointMs", 0}, {"outPointMs", 2000}, {"timeRemap", QJsonObject{{"keyframes", QJsonArray{
            QJsonObject{{"t", 0}, {"sourceMs", 0}}, QJsonObject{{"t", 0.5}, {"sourceMs", 1000}, {"easing", "easeIn"}}, QJsonObject{{"t", 1}, {"sourceMs", 2000}}}}}}}),
        with(clip("plain", "v2", 9000, 1000), {}),
        with(clip("lockedRemap", "v2", 11000, 1000), {{"locked", true}}),
        with(clip("kf", "v3", 20000, 4000), {{"animations", keyedAnimation()}}),
        with(clip("lp", "v4", 0, 2000), {{"locked", true}, {"inPointMs", 0}, {"outPointMs", 2000}}),
        with(clip("ln", "v4", 2000, 1000), {}),
        with(clip("g1", "v5", 0, 1000), {{"inPointMs", 0}, {"outPointMs", 1000}}),
        with(clip("g2", "v5", 3000, 1000), {}),
        with(clip("taud", "a2", 3000, 1000, "audio"), {}),
        with(clip("uA", "v6", 0, 2000), {{"inPointMs", 0}, {"outPointMs", 2000}, {"linkId", "U"}}),
        with(clip("uB", "v6", 2000, 1000), {{"transitionIn", QJsonObject{{"type", "crossfade"}, {"durationMs", 0}}}}),
    };
    QJsonArray tracks;
    for (const auto* id : {"v1", "v2", "v3", "v4", "v5", "v6"}) { tracks.append(QJsonObject{{"id", id}, {"type", "video"}}); }
    for (const auto* id : {"a1", "a2"}) { tracks.append(QJsonObject{{"id", id}, {"type", "audio"}}); }
    tracks.append(QJsonObject{{"id", "m1"}, {"type", "midi"}});
    tracks.append(QJsonObject{{"id", "frozen"}, {"type", "audio"}, {"locked", true}});
    return {{"id", "doc"}, {"name", "doc"}, {"fps", 25}, {"clips", clips}, {"tracks", tracks}};
}

// A keyframe edit gives a new animation a random id. Name it "generated".
QJsonObject withStableIds(QJsonObject doc) {
    auto clips = doc.value("clips").toArray();
    for (qsizetype i = 0; i < clips.size(); ++i) {
        auto c = clips[i].toObject();
        auto animations = c.value("animations").toArray();
        for (qsizetype j = 0; j < animations.size(); ++j) {
            auto a = animations[j].toObject();
            if (a.value("id").toString() != "anim") { a.insert("id", "generated"); }
            animations[j] = a;
        }
        if (c.contains("animations")) { c.insert("animations", animations); }
        clips[i] = c;
    }
    doc.insert("clips", clips);
    return doc;
}
QJsonObject normalized(const QJsonObject& raw) { return withStableIds(nt::schema::Document::fromJson(raw).toJson()); }

QString expectedPath() { return QStringLiteral(NT_FIXTURES_DIR "/chrome-edits-expected.json"); }

bool writing() { return qEnvironmentVariableIsSet("NT_WRITE_EXPECTED"); }
QJsonObject& expectedRows() {
    static QJsonObject rows = [] {
        QFile file(expectedPath());
        if (writing() || !file.open(QIODevice::ReadOnly)) { return QJsonObject(); }
        return QJsonDocument::fromJson(file.readAll()).object();
    }();
    return rows;
}

// One row: the error text, or the clip count and the clips that differ from the fixture, by index.
QJsonObject outcome(const nt::schema::Root& before, const nt::app::EditResult& result, const QString& error) {
    if (!error.isEmpty()) { return {{"error", error}}; }
    if (!result.error.isEmpty()) { return {{"error", result.error}}; }
    if (!result.root) { return {{"unchanged", true}}; }
    const auto old = withStableIds(before->toJson()).value("clips").toArray();
    const auto now = withStableIds(result.root->toJson()).value("clips").toArray();
    QJsonObject changed;
    for (qsizetype i = 0; i < now.size(); ++i) {
        if (i >= old.size() || now[i] != old[i]) { changed.insert(QString::number(i), now[i]); }
    }
    return {{"count", now.size()}, {"clips", changed}};
}

void compare(const QString& name, const QJsonObject& payload) {
    const auto root = std::make_shared<const nt::schema::Document>(nt::app::parseAndNormalizeDocument(fixture()));
    QString error;
    nt::app::EditResult actual;
    try { actual = nt::app::findEdit(name)(root, payload); } catch (const OpError& thrown) { error = thrown.what(); }
    const auto key = QString::fromLatin1(QTest::currentDataTag());
    const auto got = outcome(root, actual, error);
    if (writing()) {
        expectedRows().insert(key, got);
    } else {
        QVERIFY2(expectedRows().contains(key), qPrintable("no expected row " + key));
        const auto want = expectedRows().value(key).toObject();
        QVERIFY2(got == want, qPrintable(QString::fromUtf8(QJsonDocument(got).toJson(QJsonDocument::Compact)) + "\nwant: " +
                                         QString::fromUtf8(QJsonDocument(want).toJson(QJsonDocument::Compact))));
    }
    // An unchanged clip keeps its box (D5).
    if (actual.root) {
        for (std::size_t i = 0; i < std::min(actual.root->clips.size(), root->clips.size()); ++i) {
            if (actual.root->clips[i]->toJson() == root->clips[i]->toJson()) {
                QVERIFY2(&actual.root->clips[i].get() == &root->clips[i].get(), qPrintable(root->clips[i]->id));
            }
        }
    }
}

void rows() {
    QTest::addColumn<QString>("name");
    QTest::addColumn<QJsonObject>("payload");
    const auto row = [](const QString& label, const char* name, QJsonObject payload) {
        QTest::newRow(qPrintable(QString(name) + ": " + label)) << QString::fromLatin1(name) << payload;
    };
    const QJsonObject all;
    // setClipAudio
    for (const auto* name : {"setClipAudio", "setClipFadeGrip"}) {
        row("volume", name, {{"clipId", "v1c"}, {"field", "volumeDb"}, {"value", -6}});
        row("volume same", name, {{"clipId", "v1c"}, {"field", "volumeDb"}, {"value", -3}});
        row("fade in", name, {{"clipId", "v1c"}, {"field", "fadeInMs"}, {"value", 500}});
        row("fade in clamp", name, {{"clipId", "v1c"}, {"field", "fadeInMs"}, {"value", 5000}});
        row("fade in negative", name, {{"clipId", "v1c"}, {"field", "fadeInMs"}, {"value", -50}});
        row("fade out", name, {{"clipId", "v1c"}, {"field", "fadeOutMs"}, {"value", 900}});
        row("fade out clamp", name, {{"clipId", "a2c"}, {"field", "fadeOutMs"}, {"value", 9000}});
        row("fade absent", name, {{"clipId", "a1c"}, {"field", "fadeOutMs"}, {"value", 0}});
        row("shape", name, {{"clipId", "v1c"}, {"field", "fadeInShape"}, {"value", "plus3dB"}});
        row("shape out", name, {{"clipId", "a1c"}, {"field", "fadeOutShape"}, {"value", "minus3dB"}});
        row("shape bogus", name, {{"clipId", "a1c"}, {"field", "fadeOutShape"}, {"value", "bogus"}});
        row("shape number", name, {{"clipId", "a1c"}, {"field", "fadeInShape"}, {"value", 4}});
        row("bad field", name, {{"clipId", "v1c"}, {"field", "opacity"}, {"value", 1}});
        row("string value", name, {{"clipId", "v1c"}, {"field", "volumeDb"}, {"value", "x"}});
        row("locked", name, {{"clipId", "lockedAudio"}, {"field", "volumeDb"}, {"value", -6}});
        row("locked track", name, {{"clipId", "onFrozen"}, {"field", "fadeInMs"}, {"value", 100}});
        row("missing", name, {{"clipId", "nope"}, {"field", "volumeDb"}, {"value", -6}});
        row("image", name, {{"clipId", "img"}, {"field", "volumeDb"}, {"value", -6}});
        row("midi", name, {{"clipId", "m"}, {"field", "volumeDb"}, {"value", 4}});
    }
    // setClipsGain
    row("set", "setClipsGain", {{"selectedIds", QJsonArray{"v1c", "a1c", "m"}}, {"mode", "set"}, {"db", 6}});
    row("adjust", "setClipsGain", {{"selectedIds", QJsonArray{"v1c", "a1c", "m"}}, {"mode", "adjust"}, {"db", -3}});
    row("clamp", "setClipsGain", {{"selectedIds", QJsonArray{"v1c", "a1c"}}, {"mode", "adjust"}, {"db", 100}});
    row("clamp low", "setClipsGain", {{"selectedIds", QJsonArray{"v1c"}}, {"mode", "set"}, {"db", -500}});
    row("zero", "setClipsGain", {{"selectedIds", QJsonArray{"v1c", "a1c"}}, {"mode", "adjust"}, {"db", 0}});
    row("mixed", "setClipsGain", {{"selectedIds", QJsonArray{"lockedAudio", "onFrozen", "img", "a2c"}}, {"mode", "set"}, {"db", -9}});
    row("bad mode", "setClipsGain", {{"selectedIds", QJsonArray{"v1c"}}, {"mode", "x"}, {"db", 1}});
    row("bad db", "setClipsGain", {{"selectedIds", QJsonArray{"v1c"}}, {"mode", "set"}, {"db", "1"}});
    row("empty selection", "setClipsGain", {{"selectedIds", QJsonArray{}}, {"mode", "set"}, {"db", 1}});
    // patchClip
    row("opacity", "patchClip", {{"clipId", "v1c"}, {"patch", QJsonObject{{"opacity", 0.5}}}});
    row("opacity same", "patchClip", {{"clipId", "v1c"}, {"patch", QJsonObject{{"opacity", 0.8}}}});
    row("opacity null", "patchClip", {{"clipId", "v1c"}, {"patch", QJsonObject{{"opacity", QJsonValue::Null}}}});
    row("name", "patchClip", {{"clipId", "v1c"}, {"patch", QJsonObject{{"name", "renamed"}}}});
    row("effects clear", "patchClip", {{"clipId", "v1c"}, {"patch", QJsonObject{{"effects", QJsonArray{}}}}});
    row("effects remove", "patchClip", {{"clipId", "v1c"}, {"patch", QJsonObject{{"effects", QJsonValue::Null}}}});
    row("transform", "patchClip", {{"clipId", "v1c"}, {"patch", QJsonObject{{"transform", QJsonObject{{"rotation", 0.5}}}}}});
    row("unknown key", "patchClip", {{"clipId", "v1c"}, {"patch", QJsonObject{{"zzz", 3}}}});
    row("text style", "patchClip", {{"clipId", "plain"}, {"patch", QJsonObject{{"textStyle", QJsonObject{{"fontSize", 40}}}}}});
    row("empty patch", "patchClip", {{"clipId", "v1c"}, {"patch", QJsonObject{}}});
    row("missing", "patchClip", {{"clipId", "nope"}, {"patch", QJsonObject{{"opacity", 0.5}}}});
    row("locked patches", "patchClip", {{"clipId", "lockedAudio"}, {"patch", QJsonObject{{"locked", false}}}});
    // keyframes
    row("stopwatch", "keyframes.stopwatch", {{"clipId", "v1c"}, {"row", "opacity"}, {"atMs", 0}});
    row("stopwatch off", "keyframes.stopwatch", {{"clipId", "kf"}, {"row", "rotation"}, {"atMs", 0}});
    row("stopwatch position", "keyframes.stopwatch", {{"clipId", "v1c"}, {"row", "position"}, {"atMs", 500}});
    row("stopwatch locked", "keyframes.stopwatch", {{"clipId", "lockedRemap"}, {"row", "opacity"}, {"atMs", 0}});
    row("stopwatch frozen", "keyframes.stopwatch", {{"clipId", "onFrozen"}, {"row", "opacity"}, {"atMs", 0}});
    row("stopwatch missing", "keyframes.stopwatch", {{"clipId", "nope"}, {"row", "opacity"}, {"atMs", 0}});
    row("toggle add", "keyframes.toggle", {{"clipId", "kf"}, {"row", "rotation"}, {"atMs", 1000}});
    row("toggle remove", "keyframes.toggle", {{"clipId", "kf"}, {"row", "rotation"}, {"atMs", 2000}});
    row("toggle param", "keyframes.toggle", {{"clipId", "v1c"}, {"row", "opacity"}, {"atMs", 1000}});
    row("input", "keyframes.input", {{"clipId", "kf"}, {"row", "rotation"}, {"input", 0}, {"value", 30}, {"atMs", 1000}});
    row("input position", "keyframes.input", {{"clipId", "v1c"}, {"row", "position"}, {"input", 1}, {"value", 12}, {"atMs", 100}});
    row("input nan", "keyframes.input", {{"clipId", "kf"}, {"row", "rotation"}, {"input", 0}, {"value", "x"}, {"atMs", 1000}});
    row("delete", "keyframes.delete", {{"clipId", "kf"}, {"row", "rotation"}, {"atMs", 2000}});
    row("delete none", "keyframes.delete", {{"clipId", "kf"}, {"row", "rotation"}, {"atMs", 1234}});
    row("move", "keyframes.move", {{"clipId", "kf"}, {"row", "rotation"}, {"fromMs", 2000}, {"toMs", 2500}});
    row("move all rows", "keyframes.move", {{"clipId", "kf"}, {"row", ""}, {"fromMs", 0}, {"toMs", 100}});
    row("move none", "keyframes.move", {{"clipId", "kf"}, {"row", "rotation"}, {"fromMs", 2000}, {"toMs", 2000}});
    row("easing", "keyframes.easing", {{"clipId", "kf"}, {"row", "rotation"}, {"atMs", 2000}, {"easing", "hold"}});
    row("easing same", "keyframes.easing", {{"clipId", "kf"}, {"row", "opacity"}, {"atMs", 4000}, {"easing", "easeIn"}});
    row("field", "keyframes.field", {{"clipId", "v1c"}, {"field", "rotationX"}, {"value", 10}});
    row("field anchor", "keyframes.field", {{"clipId", "v1c"}, {"field", "anchorX"}, {"value", 2}});
    row("field perspective", "keyframes.field", {{"clipId", "v1c"}, {"field", "perspective"}, {"value", 0}});
    row("field bad", "keyframes.field", {{"clipId", "v1c"}, {"field", "zzz"}, {"value", 1}});
    row("animations", "keyframes.animations", {{"clipId", "v1c"}, {"animations", QJsonArray{}}});
    row("animations set", "keyframes.animations", {{"clipId", "plain"}, {"animations", keyedAnimation()}});
    row("moveMany", "keyframes.moveMany", {{"clipId", "kf"}, {"keys", QJsonArray{QJsonObject{{"row", "rotation"}, {"atMs", 2000}}}}, {"deltaMs", 300}});
    row("moveMany none", "keyframes.moveMany", {{"clipId", "kf"}, {"keys", QJsonArray{}}, {"deltaMs", 300}});
    row("easingMany", "keyframes.easingMany", {{"clipId", "kf"}, {"keys", QJsonArray{QJsonObject{{"row", "rotation"}, {"atMs", 2000}}}}, {"easing", "hold"}});
    row("deleteMany", "keyframes.deleteMany", {{"clipId", "kf"}, {"keys", QJsonArray{QJsonObject{{"row", "rotation"}, {"atMs", 2000}}, QJsonObject{{"row", "rotation"}, {"atMs", 0}}}}});
    row("bypass off", "keyframes.bypass", {{"clipId", "v1c"}, {"group", "opacity"}, {"enabled", false}});
    row("bypass motion", "keyframes.bypass", {{"clipId", "kf"}, {"group", "motion"}, {"enabled", false}});
    row("bypass on none", "keyframes.bypass", {{"clipId", "kf"}, {"group", "motion"}, {"enabled", true}});
    row("bypass bad", "keyframes.bypass", {{"clipId", "kf"}, {"group", "nope"}, {"enabled", false}});
    // time remap
    row("enable", "setClipTimeRemap", {{"clipId", "plain"}, {"operation", "enable"}});
    row("enable in out", "setClipTimeRemap", {{"clipId", "v1c"}, {"operation", "enable"}});
    row("enable present", "setClipTimeRemap", {{"clipId", "remap"}, {"operation", "enable"}});
    row("disable", "setClipTimeRemap", {{"clipId", "remap"}, {"operation", "disable"}});
    row("clear", "setClipTimeRemap", {{"clipId", "remap"}, {"operation", "clear"}});
    row("clear none", "setClipTimeRemap", {{"clipId", "plain"}, {"operation", "clear"}});
    row("add", "setClipTimeRemap", {{"clipId", "remap"}, {"operation", "add"}});
    row("add empty", "setClipTimeRemap", {{"clipId", "plain"}, {"operation", "add"}});
    row("remove", "setClipTimeRemap", {{"clipId", "remap"}, {"operation", "remove"}, {"index", 1}});
    row("remove range", "setClipTimeRemap", {{"clipId", "remap"}, {"operation", "remove"}, {"index", 9}});
    row("patch t", "setClipTimeRemap", {{"clipId", "remap"}, {"operation", "patch"}, {"index", 1}, {"patch", QJsonObject{{"t", 0.25}}}});
    row("patch t string", "setClipTimeRemap", {{"clipId", "remap"}, {"operation", "patch"}, {"index", 1}, {"patch", QJsonObject{{"t", " 0.75 "}}}});
    row("patch t clash", "setClipTimeRemap", {{"clipId", "remap"}, {"operation", "patch"}, {"index", 1}, {"patch", QJsonObject{{"t", 1}}}});
    row("patch t reorder", "setClipTimeRemap", {{"clipId", "remap"}, {"operation", "patch"}, {"index", 0}, {"patch", QJsonObject{{"t", 0.9}}}});
    row("patch source", "setClipTimeRemap", {{"clipId", "remap"}, {"operation", "patch"}, {"index", 2}, {"patch", QJsonObject{{"sourceMs", -5}}}});
    row("patch bad", "setClipTimeRemap", {{"clipId", "remap"}, {"operation", "patch"}, {"index", 2}, {"patch", QJsonObject{{"sourceMs", "x"}}}});
    row("patch easing", "setClipTimeRemap", {{"clipId", "remap"}, {"operation", "patch"}, {"index", 0}, {"patch", QJsonObject{{"easing", " hold "}}}});
    row("patch easing clear", "setClipTimeRemap", {{"clipId", "remap"}, {"operation", "patch"}, {"index", 1}, {"patch", QJsonObject{{"easing", " "}}}});
    row("patch same", "setClipTimeRemap", {{"clipId", "remap"}, {"operation", "patch"}, {"index", 1}, {"patch", QJsonObject{{"t", 0.5}}}});
    row("patch index", "setClipTimeRemap", {{"clipId", "remap"}, {"operation", "patch"}, {"patch", QJsonObject{{"t", 0.5}}}});
    row("unknown op", "setClipTimeRemap", {{"clipId", "remap"}, {"operation", "x"}});
    row("remap locked", "setClipTimeRemap", {{"clipId", "lockedRemap"}, {"operation", "enable"}});
    row("remap missing", "setClipTimeRemap", {{"clipId", "nope"}, {"operation", "enable"}});
    // transitions
    row("duration", "setTransitionDuration", {{"clipId", "v2c"}, {"durationMs", 800}});
    row("duration same", "setTransitionDuration", {{"clipId", "v2c"}, {"durationMs", 400}});
    row("duration clamp", "setTransitionDuration", {{"clipId", "v2c"}, {"durationMs", 5000}});
    row("duration zero", "setTransitionDuration", {{"clipId", "v2c"}, {"durationMs", 0}});
    row("duration new", "setTransitionDuration", {{"clipId", "plain"}, {"durationMs", 500}});
    row("duration grow", "setTransitionDuration", {{"clipId", "ln"}, {"durationMs", 500}, {"sourceCaps", QJsonObject{{"lp", 9000}}}});
    row("duration grow cut", "setTransitionDuration", {{"clipId", "v2c"}, {"durationMs", 1000}, {"sourceCaps", QJsonObject{{"v1c", 9000}, {"a1c", 9000}}}});
    row("duration grow no cap", "setTransitionDuration", {{"clipId", "v2c"}, {"durationMs", 1000}});
    row("duration grow cap hit", "setTransitionDuration", {{"clipId", "v2c"}, {"durationMs", 1000}, {"sourceCaps", QJsonObject{{"v1c", 3100}, {"a1c", 9000}}}});
    row("duration locked prev", "setTransitionDuration", {{"clipId", "ln"}, {"durationMs", 500}});
    row("duration no prev", "setTransitionDuration", {{"clipId", "g2"}, {"durationMs", 500}});
    row("duration nan", "setTransitionDuration", {{"clipId", "v2c"}, {"durationMs", "x"}});
    row("duration locked", "setTransitionDuration", {{"clipId", "lockedAudio"}, {"durationMs", 100}});
    row("duration missing", "setTransitionDuration", {{"clipId", "nope"}, {"durationMs", 100}});
    row("remove", "removeTransition", {{"clipId", "v2c"}});
    row("remove none", "removeTransition", {{"clipId", "plain"}});
    row("remove locked", "removeTransition", {{"clipId", "lockedRemap"}});
    row("remove missing", "removeTransition", {{"clipId", "nope"}});
    for (const auto* mode : {"none", "crossfade", "dipToColor", "wipe", "push", "slide", "zoom", "auto", "bogus"}) {
        row(QString("mode %1").arg(mode), "setClipTransition", {{"clipId", "v2c"}, {"mode", mode}});
        row(QString("mode new %1").arg(mode), "setClipTransition", {{"clipId", "plain"}, {"mode", mode}});
    }
    row("mode grow", "setClipTransition", {{"clipId", "ln"}, {"mode", "wipe"}, {"sourceCaps", QJsonObject{{"lp", 9000}}}});
    row("mode grow cut", "setClipTransition", {{"clipId", "uB"}, {"mode", "push"}, {"sourceCaps", QJsonObject{{"uA", 9000}}}});
    row("mode cut linked", "setClipTransition", {{"clipId", "v2c"}, {"mode", "dipToColor"}, {"sourceCaps", QJsonObject{{"v1c", 9000}, {"a1c", 9000}}}});
    row("patch", "setClipTransition", {{"clipId", "v2c"}, {"patch", QJsonObject{{"softness", 0.5}, {"direction", "up"}}}});
    row("patch easing null", "setClipTransition", {{"clipId", "v2c"}, {"patch", QJsonObject{{"easing", QJsonValue::Null}}}});
    row("patch easing blank", "setClipTransition", {{"clipId", "v2c"}, {"patch", QJsonObject{{"easing", " "}}}});
    row("patch easing set", "setClipTransition", {{"clipId", "v2c"}, {"patch", QJsonObject{{"easing", "easeOut"}}}});
    row("patch same", "setClipTransition", {{"clipId", "v2c"}, {"patch", QJsonObject{{"softness", 0.2}}}});
    row("patch none", "setClipTransition", {{"clipId", "plain"}, {"patch", QJsonObject{{"softness", 0.5}}}});
    row("transition locked", "setClipTransition", {{"clipId", "lockedRemap"}, {"mode", "wipe"}});
    row("transition missing", "setClipTransition", {{"clipId", "nope"}, {"mode", "wipe"}});
    // reframe and crop
    row("crop", "setClipCropEdge", {{"clipId", "plain"}, {"edge", "left"}, {"value", 0.2}});
    row("crop zero", "setClipCropEdge", {{"clipId", "img"}, {"edge", "left"}, {"value", 0}});
    row("crop second", "setClipCropEdge", {{"clipId", "img"}, {"edge", "top"}, {"value", 0.3}});
    row("crop bad edge", "setClipCropEdge", {{"clipId", "img"}, {"edge", "middle"}, {"value", 0.3}});
    row("crop bad value", "setClipCropEdge", {{"clipId", "img"}, {"edge", "left"}, {"value", "x"}});
    row("crop locked", "setClipCropEdge", {{"clipId", "lockedRemap"}, {"edge", "left"}, {"value", 0.3}});
    row("crop frozen", "setClipCropEdge", {{"clipId", "onFrozen"}, {"edge", "left"}, {"value", 0.3}});
    row("crop missing", "setClipCropEdge", {{"clipId", "nope"}, {"edge", "left"}, {"value", 0.3}});
    row("crop empty id", "setClipCropEdge", {{"clipId", ""}, {"edge", "left"}, {"value", 0.3}});
    row("subject", "setClipReframeSubject", {{"clipId", "reframed"}, {"mode", "center"}});
    row("subject track", "setClipReframeSubject", {{"clipId", "reframed"}, {"mode", "track"}, {"trackId", "t1"}});
    row("subject new", "setClipReframeSubject", {{"clipId", "plain"}, {"mode", "auto"}});
    row("subject same", "setClipReframeSubject", {{"clipId", "reframed"}, {"mode", "auto"}});
    row("subject bad", "setClipReframeSubject", {{"clipId", "reframed"}, {"mode", "bogus"}});
    row("keyframe", "addClipReframeKeyframe", {{"clipId", "reframed"}, {"sourceMs", 500}, {"x", 0.3}, {"y", 0.4}});
    row("keyframe replace", "addClipReframeKeyframe", {{"clipId", "reframed"}, {"sourceMs", 0}, {"x", 0.3}, {"y", 0.4}, {"zoom", 1.5}});
    row("keyframe new", "addClipReframeKeyframe", {{"clipId", "plain"}, {"sourceMs", 500}, {"x", 0.3}, {"y", 0.4}});
    row("keyframe bad", "addClipReframeKeyframe", {{"clipId", "reframed"}, {"sourceMs", "x"}, {"x", 0.3}, {"y", 0.4}});
    row("keyframe bad zoom", "addClipReframeKeyframe", {{"clipId", "reframed"}, {"sourceMs", 5}, {"x", 0.3}, {"y", 0.4}, {"zoom", "z"}});
    row("clear", "clearClipReframe", {{"clipId", "reframed"}});
    row("clear none", "clearClipReframe", {{"clipId", "plain"}});
    row("clear locked", "clearClipReframe", {{"clipId", "lockedRemap"}});
    // audio effects
    row("add", "addClipAudioEffect", {{"clipId", "a1c"}, {"type", "reverb"}, {"id", "r1"}});
    for (const auto* type : {"gain", "eq3", "filter", "compressor", "echo", "reverb", "distortion"}) {
        row(QString("add %1").arg(type), "addClipAudioEffect", {{"clipId", "taud"}, {"type", type}, {"id", "n1"}});
    }
    row("add duplicate", "addClipAudioEffect", {{"clipId", "a1c"}, {"type", "gain"}, {"id", "g1"}});
    row("add bad type", "addClipAudioEffect", {{"clipId", "a1c"}, {"type", "nope"}, {"id", "x"}});
    row("add empty id", "addClipAudioEffect", {{"clipId", "a1c"}, {"type", "gain"}, {"id", ""}});
    row("add to image", "addClipAudioEffect", {{"clipId", "img"}, {"type", "gain"}, {"id", "x"}});
    row("add to midi", "addClipAudioEffect", {{"clipId", "m"}, {"type", "gain"}, {"id", "x"}});
    row("add locked", "addClipAudioEffect", {{"clipId", "lockedAudio"}, {"type", "gain"}, {"id", "x"}});
    row("add missing", "addClipAudioEffect", {{"clipId", "nope"}, {"type", "gain"}, {"id", "x"}});
    row("move down", "moveClipAudioEffect", {{"clipId", "a1c"}, {"effectId", "g1"}, {"delta", 1}});
    row("move up", "moveClipAudioEffect", {{"clipId", "a1c"}, {"effectId", "f1"}, {"delta", -1}});
    row("move edge", "moveClipAudioEffect", {{"clipId", "a1c"}, {"effectId", "g1"}, {"delta", -1}});
    row("move far", "moveClipAudioEffect", {{"clipId", "a1c"}, {"effectId", "g1"}, {"delta", 2}});
    row("move unknown", "moveClipAudioEffect", {{"clipId", "a1c"}, {"effectId", "zz"}, {"delta", 1}});
    row("move no id", "moveClipAudioEffect", {{"clipId", "a1c"}, {"delta", 1}});
    row("patch gain", "patchClipAudioEffect", {{"clipId", "a1c"}, {"effectId", "g1"}, {"patch", QJsonObject{{"gainDb", -4}}}});
    row("patch enabled", "patchClipAudioEffect", {{"clipId", "a1c"}, {"effectId", "g1"}, {"patch", QJsonObject{{"enabled", false}}}});
    row("patch mode", "patchClipAudioEffect", {{"clipId", "a1c"}, {"effectId", "f1"}, {"patch", QJsonObject{{"mode", "bandpass"}, {"q", 2}}}});
    row("patch mode bad", "patchClipAudioEffect", {{"clipId", "a1c"}, {"effectId", "f1"}, {"patch", QJsonObject{{"mode", "x"}}}});
    row("patch bad key", "patchClipAudioEffect", {{"clipId", "a1c"}, {"effectId", "g1"}, {"patch", QJsonObject{{"q", 2}}}});
    row("patch type", "patchClipAudioEffect", {{"clipId", "a1c"}, {"effectId", "g1"}, {"patch", QJsonObject{{"type", "eq3"}}}});
    row("patch nan", "patchClipAudioEffect", {{"clipId", "a1c"}, {"effectId", "g1"}, {"patch", QJsonObject{{"gainDb", "x"}}}});
    row("patch empty", "patchClipAudioEffect", {{"clipId", "a1c"}, {"effectId", "g1"}, {"patch", QJsonObject{}}});
    row("patch same", "patchClipAudioEffect", {{"clipId", "a1c"}, {"effectId", "g1"}, {"patch", QJsonObject{{"gainDb", 0}}}});
    row("patch unknown", "patchClipAudioEffect", {{"clipId", "a1c"}, {"effectId", "zz"}, {"patch", QJsonObject{{"gainDb", 1}}}});
    row("remove", "removeClipAudioEffect", {{"clipId", "a1c"}, {"effectId", "g1"}});
    row("remove unknown", "removeClipAudioEffect", {{"clipId", "a1c"}, {"effectId", "zz"}});
    row("remove none", "removeClipAudioEffect", {{"clipId", "a2c"}, {"effectId", "g1"}});
    // applyClipEffects
    const QJsonObject blur{{"id", "b1"}, {"type", "blur"}, {"enabled", true}, {"radius", 2}};
    row("apply visual", "applyClipEffects", {{"visual", QJsonArray{QJsonObject{{"clipId", "plain"}, {"effect", blur}}, QJsonObject{{"clipId", "v1c"}, {"effect", blur}}}}});
    row("apply visual twice", "applyClipEffects", {{"visual", QJsonArray{QJsonObject{{"clipId", "plain"}, {"effect", blur}}, QJsonObject{{"clipId", "plain"}, {"effect", blur}}}}});
    row("apply visual skips", "applyClipEffects", {{"visual", QJsonArray{QJsonObject{{"clipId", "lockedRemap"}, {"effect", blur}}, QJsonObject{{"clipId", "a1c"}, {"effect", blur}}, QJsonObject{{"clipId", "nope"}, {"effect", blur}}}}});
    row("apply audio", "applyClipEffects", {{"audio", QJsonArray{QJsonObject{{"clipId", "a2c"}, {"type", "gain"}, {"id", "ga"}}, QJsonObject{{"clipId", "a2c"}, {"type", "reverb"}, {"id", "re"}}, QJsonObject{{"clipId", "plain"}, {"type", "gain"}, {"id", "x"}}}}});
    row("apply audio locked", "applyClipEffects", {{"audio", QJsonArray{QJsonObject{{"clipId", "lockedAudio"}, {"type", "gain"}, {"id", "ga"}}}}});
    row("apply both", "applyClipEffects", {{"visual", QJsonArray{QJsonObject{{"clipId", "plain"}, {"effect", blur}}}}, {"audio", QJsonArray{QJsonObject{{"clipId", "a1c"}, {"type", "echo"}, {"id", "ec"}}}}});
    row("apply nothing", "applyClipEffects", all);
}

}  // namespace

class TestChromeEdits : public QObject {
    Q_OBJECT
private slots:
    void edits_data() { rows(); }
    void edits() {
        QFETCH(QString, name);
        QFETCH(QJsonObject, payload);
        compare(name, payload);
    }
    void cleanupTestCase() {
        if (!writing()) { return; }
        QFile file(expectedPath());
        QVERIFY(file.open(QIODevice::WriteOnly | QIODevice::Truncate));
        file.write(QJsonDocument(expectedRows()).toJson(QJsonDocument::Indented));
    }
};

QTEST_GUILESS_MAIN(TestChromeEdits)
#include "tst_chromeedits.moc"
