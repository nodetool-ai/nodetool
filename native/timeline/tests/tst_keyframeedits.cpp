// The keyframe edits (`keyframes.<action>`) on the typed clip, against fixed expected values
// (fixtures/keyframe-edits-expected.json). The matrix runs every action on every fixture clip:
// each (clip, action) group checks one SHA-1 over its row outcomes, and the curated rows check
// the full changed clips. A no-op must return no root, and an unchanged clip keeps its box.
// Run with NT_WRITE_EXPECTED=1 to write the file again after an intended change.
#include "edit/ClipOps.h"
#include "edit/keyframes/Keyframes.h"
#include "model/DocumentEdit.h"

#include <QHash>
#include <QSet>
#include <memory>

#include <QCryptographicHash>
#include <QElapsedTimer>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QRegularExpression>
#include <QTest>

#include <algorithm>
#include <cmath>
#include <vector>

namespace {

QJsonObject clip(const QString& id, const QString& track, double start, double duration, const QString& mediaType = QStringLiteral("video")) {
    return {{"id", id}, {"trackId", track}, {"name", id}, {"startMs", start}, {"durationMs", duration},
            {"mediaType", mediaType}, {"sourceType", "imported"}, {"status", "generated"}, {"versions", QJsonArray()}};
}
QJsonObject with(QJsonObject object, std::initializer_list<std::pair<QString, QJsonValue>> fields) {
    for (const auto& [key, value] : fields) { object.insert(key, value); }
    return object;
}
QJsonObject key(double t, double value, const QString& easing = {}) {
    QJsonObject k{{"t", t}, {"value", value}};
    if (!easing.isEmpty()) { k.insert("easing", easing); }
    return k;
}
QJsonObject curve(const QString& property, const QJsonArray& keys) { return {{"property", property}, {"keyframes", keys}}; }
QJsonObject keyAnimation(const QString& id, const QJsonArray& curves, std::initializer_list<std::pair<QString, QJsonValue>> extra = {}) {
    return with({{"id", id}, {"role", "emphasis"}, {"preset", "custom"}, {"durationMs", 4000}, {"delayMs", 0}, {"enabled", true},
                 {"params", QJsonObject{{"keyframed", true}}}, {"custom", QJsonObject{{"curves", curves}}}},
                extra);
}
QJsonObject transform(double x, double y, double scale, double rotation) {
    return {{"position", QJsonObject{{"x", x}, {"y", y}}}, {"scale", QJsonObject{{"x", scale}, {"y", scale}}}, {"rotation", rotation},
            {"anchor", QJsonObject{{"x", 0.5}, {"y", 0.5}}}};
}

// One document that holds every case the keyframe rules read.
QJsonObject fixture() {
    QJsonArray clips;
    const auto add = [&](const QJsonObject& c) { clips.append(c); };
    add(with(clip("kf", "v1", 0, 4000), {{"animations", QJsonArray{keyAnimation("anim", {
        curve("rotation", {key(0, 0), key(0.5, 45), key(1, 90)}),
        curve("opacity", {key(0, 1), key(1, 0.2, "easeIn")}),
        curve("offsetX", {key(0, 0), key(0.25, 10)}),
        curve("offsetY", {key(0.25, 5)})})}}}));
    add(with(clip("kfe", "v1", 5000, 4000), {
        {"animations", QJsonArray{keyAnimation("animE", {curve("scale", {key(0, 1), key(1, 2)}), curve("anchorX", {key(0.5, 0.5)})},
                                               {{"easing", "easeOut"}})}},
        {"paramCurves", QJsonArray{curve("volumeDb", {key(0, 0), key(0.5, -6)}), curve("perspective", {key(0, 900), key(1, 1200, "hold")}),
                                   curve("cropLeft", {key(0, 0.1)}), curve("effect:fx:radius", {key(0, 4), key(1, 10)}),
                                   curve("depthPx", {key(0, 0), key(1, 100)})}},
        {"transform", with(transform(10, 5, 2, 15), {{"rotationX", 5}})},
        {"effects", QJsonArray{QJsonObject{{"id", "fx"}, {"type", "blur"}, {"enabled", true}, {"radius", 4}}}},
        {"crop", QJsonObject{{"left", 0.1}, {"right", 0}, {"top", 0}, {"bottom", 0}}}}));
    add(with(clip("pc", "a1", 0, 4000, "audio"), {{"volumeDb", -3}, {"paramCurves", QJsonArray{curve("volumeDb", {key(0, -3), key(0.5, -12, "easeIn")})}}}));
    add(with(clip("src", "v2", 0, 4000), {{"inPointMs", 1000}, {"animations", QJsonArray{
        with(keyAnimation("animS", {curve("rotation", {with(key(0, 0), {{"sourceMs", 1000}}), with(key(0.5, 20), {{"sourceMs", 3000}})})}),
             {{"custom", QJsonObject{{"timeBase", "source"}, {"curves", QJsonArray{curve("rotation", {with(key(0, 0), {{"sourceMs", 1000}}), with(key(0.5, 20), {{"sourceMs", 3000}})})}}}}})}}}));
    add(with(clip("noT", "v2", 5000, 4000), {{"animations", QJsonArray{keyAnimation("animN", {
        curve("rotation", {QJsonObject{{"value", 5}}, QJsonObject{{"t", "x"}, {"value", 6}}, with(key(1, 7), {{"foo", 1}})}),
        QJsonObject{{"property", "offsetX"}}})}}}));
    add(with(clip("fxc", "v3", 0, 4000), {
        {"effects", QJsonArray{
            QJsonObject{{"id", "fx"}, {"type", "blur"}, {"enabled", true}, {"radius", 4}},
            QJsonObject{{"id", "dn"}, {"type", "denoise"}, {"enabled", true}, {"radius", 2}},
            QJsonObject{{"id", "db"}, {"type", "deband"}, {"enabled", true}, {"range", 16}},
            QJsonObject{{"id", "gl"}, {"type", "glow"}, {"enabled", true}, {"radius", 8}, {"intensity", 1}},
            QJsonObject{{"id", "off"}, {"type", "blur"}, {"enabled", false}, {"radius", 3}},
            QJsonObject{{"id", "fxs"}, {"type", "blur"}, {"enabled", true}, {"radius", 2}},
            QJsonObject{{"id", "sh"}, {"type", "sharpen"}, {"enabled", true}, {"amount", 0.5}},
            QJsonObject{{"id", "lv"}, {"type", "levels"}, {"enabled", true}, {"inBlack", 0}, {"inWhite", 1}},
            QJsonObject{{"id", "uk"}, {"type", "mystery"}, {"enabled", true}, {"radius", 3}}}},
        {"animations", QJsonArray{QJsonObject{{"id", "style"}, {"role", "emphasis"}, {"preset", "pulse"}, {"durationMs", 4000},
                                              {"styleTracks", QJsonArray{QJsonObject{{"target", "effect.fxs.radius"},
                                                                                     {"keyframes", QJsonArray{QJsonObject{{"t", 0}, {"value", 1}}}}}}}}}},
        {"paramCurves", QJsonArray{curve("effect:dn:radius", {key(0, 2), key(1, 4)})}}}));
    add(with(clip("m3d", "v3", 5000, 4000, "model3d"), {{"model3dStyle", QJsonObject{
        {"camera", QJsonObject{{"mode", "orbit"}, {"azimuthDeg", 30}, {"elevationDeg", 10}, {"fovDeg", 50}, {"zoom", 1.2}}},
        {"lighting", "soft"}, {"lightIntensity", 0.8}, {"background", QJsonObject{{"transparent", true}}}}}}));
    add(clip("m3dn", "v3", 10000, 4000, "model3d"));
    add(with(clip("crop", "v4", 0, 4000), {{"crop", QJsonObject{{"left", 0.1}, {"right", 0.2}, {"top", 0}, {"bottom", 0}}}}));
    add(with(clip("cropz", "v4", 5000, 4000), {{"crop", QJsonObject{{"left", 0}}}}));
    add(with(clip("byp", "v5", 0, 4000), {
        {"bypassedFixedEffects", QJsonObject{
            {"motion", QJsonObject{{"transform", transform(20, 0, 1, 30)}, {"curves", QJsonArray{curve("rotation", {key(0, 0), key(1, 30)})}}}},
            {"opacity", QJsonObject{{"opacity", 0.4}}}}},
        {"animations", QJsonArray{keyAnimation("animB", {curve("rotation", {key(0.5, 3)}), curve("scale", {key(0, 1)})})}}}));
    add(with(clip("bypv", "a2", 0, 4000, "audio"), {
        {"bypassedFixedEffects", QJsonObject{{"volume", QJsonObject{{"volumeDb", -6}, {"curves", QJsonArray{curve("volumeDb", {key(0, -6), key(1, 0)})}}}}}},
        {"paramCurves", QJsonArray{curve("volumeDb", {key(0.5, -20)}), curve("borderRadius", {key(0, 5)})}}}));
    add(with(clip("aud", "a2", 5000, 4000, "audio"), {{"volumeDb", -3}, {"fadeInMs", 200}}));
    add(with(clip("dur0", "v6", 0, 0), {{"animations", QJsonArray{keyAnimation("animZ", {curve("rotation", {key(0, 1), key(1, 2)})})}}}));
    add(with(clip("anon", "v6", 1000, 4000), {{"animations", QJsonArray{
        QJsonObject{{"id", "fade"}, {"role", "in"}, {"preset", "fadeIn"}, {"durationMs", 300}},
        QJsonObject{{"role", "emphasis"}, {"preset", "custom"}, {"durationMs", 100}, {"foo", 1}, {"easing", QJsonValue::Null},
                    {"params", QJsonObject{{"keyframed", true}, {"extra", 2}}},
                    {"custom", QJsonObject{{"curves", QJsonArray{curve("rotation", {key(0, 1), key(1, 2)})}}, {"code", "x"}}}}}}}));
    add(with(clip("dup", "v7", 0, 4000), {
        {"animations", QJsonArray{keyAnimation("animD", {curve("rotation", {key(0, 1)}), curve("rotation", {key(1, 9)})})}},
        {"paramCurves", QJsonArray{curve("volumeDb", {key(0, 1)}), curve("volumeDb", {key(1, 2)})}}}));
    add(with(clip("emptyLists", "v7", 5000, 4000), {{"animations", QJsonArray{}}, {"paramCurves", QJsonArray{}}}));
    add(clip("plain", "v8", 0, 4000));
    add(with(clip("img", "v8", 5000, 4000, "image"), {{"borderRadius", 10}, {"opacity", 0.5}}));
    QJsonArray many;
    many.append(curve("volumeDb", {key(0, 1)}));
    for (int i = 0; i < 255; ++i) { many.append(curve(QStringLiteral("custom%1").arg(i), {key(0, 1)})); }
    add(with(clip("full", "a3", 0, 4000, "audio"), {{"paramCurves", many}}));
    QJsonArray longKeys;
    for (int i = 0; i < 4096; ++i) { longKeys.append(key(i / 4096.0, i)); }
    add(with(clip("longc", "a3", 5000, 4000, "audio"), {{"paramCurves", QJsonArray{curve("volumeDb", longKeys)}}}));
    add(with(clip("near", "v9", 0, 100000), {{"animations", QJsonArray{keyAnimation("animF", {curve("rotation", {key(0.02, 1), key(0.020004, 2), key(0.5, 3)})})}}}));
    add(with(clip("locked", "v9", 200000, 4000), {{"locked", true}, {"animations", QJsonArray{keyAnimation("animL", {curve("rotation", {key(0, 1)})})}}}));
    add(with(clip("frozenC", "frozen", 0, 4000), {{"animations", QJsonArray{keyAnimation("animR", {curve("rotation", {key(0, 1)})})}}}));
    add(with(clip("twin", "v10", 0, 4000), {{"locked", true}}));
    add(with(clip("twin", "v10", 5000, 4000), {{"animations", QJsonArray{keyAnimation("animT", {curve("rotation", {key(0, 1), key(0.5, 2)})})}}}));
    QJsonArray tracks;
    for (const auto* id : {"v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9", "v10"}) { tracks.append(QJsonObject{{"id", id}, {"type", "video"}}); }
    for (const auto* id : {"a1", "a2", "a3"}) { tracks.append(QJsonObject{{"id", id}, {"type", "audio"}}); }
    tracks.append(QJsonObject{{"id", "frozen"}, {"type", "video"}, {"locked", true}});
    return {{"id", "doc"}, {"name", "doc"}, {"fps", 25}, {"clips", clips}, {"tracks", tracks}};
}

// A keyframe edit gives a new animation a random 32-digit id. Name it "generated".
QJsonObject withStableIds(QJsonObject doc) {
    static const QRegularExpression generated(QStringLiteral("^[0-9a-f]{32}$"));
    auto clips = doc.value("clips").toArray();
    for (qsizetype i = 0; i < clips.size(); ++i) {
        auto c = clips[i].toObject();
        if (!c.contains("animations")) { continue; }
        auto animations = c.value("animations").toArray();
        for (qsizetype j = 0; j < animations.size(); ++j) {
            auto a = animations[j].toObject();
            if (generated.match(a.value("id").toString()).hasMatch()) { a.insert("id", "generated"); }
            animations[j] = a;
        }
        c.insert("animations", animations);
        clips[i] = c;
    }
    doc.insert("clips", clips);
    return doc;
}

const nt::schema::Root& fixtureRoot() {
    static const auto root = std::make_shared<const nt::schema::Document>(nt::app::parseAndNormalizeDocument(fixture()));
    return root;
}

QString compact(const QJsonValue& value) {
    return QString::fromUtf8(QJsonDocument(QJsonArray{value}).toJson(QJsonDocument::Compact));
}


QString expectedPath() { return QStringLiteral(NT_FIXTURES_DIR "/keyframe-edits-expected.json"); }
bool writing() { return qEnvironmentVariableIsSet("NT_WRITE_EXPECTED"); }

// What one payload does: "no-op", or each changed clip by index, with stable animation ids.
QString outcome(const QJsonObject& payload) {
    const auto& root = fixtureRoot();
    const auto typed = nt::keyframes::editTyped(root, payload);
    if (!typed.root) { return QStringLiteral("no-op"); }
    QJsonArray changed;
    for (std::size_t i = 0; i < root->clips.size(); ++i) {
        if (&typed.root->clips[i].get() == &root->clips[i].get()) { continue; }
        changed.append(QJsonObject{{"index", static_cast<qint64>(i)}, {"clip", typed.root->clips[i]->toJson()}});
    }
    QJsonArray clips;
    for (const auto& item : changed) { clips.append(item.toObject().value("clip")); }
    const auto ids = withStableIds({{"clips", clips}}).value("clips").toArray();
    QJsonArray result;
    for (qsizetype i = 0; i < changed.size(); ++i) {
        result.append(QJsonObject{{"index", changed[i].toObject().value("index")}, {"clip", ids[i]}});
    }
    return compact(result);
}

// A changed clip differs from the fixture clip: a no-op keeps the box (D5).
void checkBoxes(const QJsonObject& payload) {
    const auto& root = fixtureRoot();
    const auto typed = nt::keyframes::editTyped(root, payload);
    if (!typed.root) { return; }
    bool any = false;
    for (std::size_t i = 0; i < root->clips.size(); ++i) {
        if (&typed.root->clips[i].get() == &root->clips[i].get()) { continue; }
        QVERIFY2(!(typed.root->clips[i].get() == root->clips[i].get()), qPrintable(root->clips[i]->id));
        any = true;
    }
    QVERIFY2(any, "a root with no changed clip");
}

QString groupOf(const QJsonObject& payload) {
    return payload.value("clipId").toString(QStringLiteral("(none)")) + u'|' + payload.value("action").toString();
}

const QStringList kClips{"kf", "kfe", "pc", "src", "noT", "fxc", "m3d", "m3dn", "crop", "cropz", "byp", "bypv", "aud", "dur0",
                         "anon", "dup", "emptyLists", "plain", "img", "full", "longc", "near", "locked", "frozenC", "twin", "nope"};
const QStringList kRows{"position", "scale", "rotation", "anchor", "rotationX", "rotationY", "perspective", "depth", "opacity",
                        "volume", "cropLeft", "cropBottom", "borderRadius", "cameraOrbit", "cameraFov", "cameraZoom",
                        "effect:fx:radius", "effect:dn:radius", "effect:db:range", "effect:gl:intensity", "effect:off:radius",
                        "effect:fxs:radius", "effect:sh:radius", "effect:lv:gamma", "effect:uk:radius", "effect:nope:radius", "bogus", ""};

std::vector<QJsonObject> allRows() {
    std::vector<QJsonObject> rows;
    QSet<QString> seen;
    const auto row = [&](const QJsonObject& payload) {
        auto tag = compact(payload);
        if (seen.contains(tag)) { return; }
        seen.insert(tag);
        rows.push_back(payload);
    };
    const auto at = [](QJsonObject payload, const QJsonValue& ms) {
        if (!ms.isUndefined()) { payload.insert("atMs", ms); }
        return payload;
    };
    for (const auto& c : kClips) {
        for (const auto& r : kRows) {
            const QJsonObject base{{"clipId", c}, {"row", r}};
            for (const QJsonValue ms : {QJsonValue(0), QJsonValue(2000), QJsonValue(QJsonValue::Undefined), QJsonValue(QJsonValue::Null), QJsonValue(4000)}) {
                row(at(with(base, {{"action", "stopwatch"}}), ms));
            }
            for (const QJsonValue ms : {QJsonValue(1000), QJsonValue(2000), QJsonValue(0), QJsonValue(QJsonValue::Undefined)}) {
                row(at(with(base, {{"action", "toggle"}}), ms));
                row(at(with(base, {{"action", "delete"}}), ms));
            }
            for (const auto& [index, value, ms] : std::vector<std::tuple<int, QJsonValue, QJsonValue>>{
                     {0, 7, 1000}, {1, 0.3, 2000}, {0, 1e9, 1000}, {0, -1e9, 0}, {0, 0, 2000}, {2, 1, 1000}, {-1, 1, 1000},
                     {0, "x", 1000}, {0, 7, QJsonValue::Undefined}, {1, 12, QJsonValue::Null}, {0, 0.9, 2000}}) {
                row(at(with(base, {{"action", "input"}, {"input", index}, {"value", value}}), ms));
            }
            for (const auto& [from, to] : std::vector<std::pair<double, double>>{{2000, 2500}, {0, 100}, {2000, 2000}, {1000, 3000}, {4000, 0}, {123, 456}}) {
                row(with(base, {{"action", "move"}, {"fromMs", from}, {"toMs", to}}));
            }
            for (const QJsonValue ms : {QJsonValue(2000), QJsonValue(4000), QJsonValue(0)}) {
                for (const auto* easing : {"hold", "easeIn", ""}) {
                    row(at(with(base, {{"action", "easing"}, {"easing", easing}}), ms));
                }
            }
        }
        const QJsonObject base{{"clipId", c}};
        const std::vector<QJsonArray> selections{
            {QJsonObject{{"row", "rotation"}, {"atMs", 2000}}},
            {QJsonObject{{"row", "rotation"}, {"atMs", 0}}, QJsonObject{{"row", "rotation"}, {"atMs", 2000}}},
            {QJsonObject{{"row", "opacity"}, {"atMs", 0}}, QJsonObject{{"row", "rotation"}, {"atMs", 4000}}},
            {QJsonObject{{"row", "volume"}, {"atMs", 2000}}, QJsonObject{{"row", "volume"}, {"atMs", 0}}},
            {QJsonObject{{"row", "position"}, {"atMs", 1000}}, QJsonObject{{"row", "scale"}, {"atMs", 0}}},
            {QJsonObject{{"row", "effect:fx:radius"}, {"atMs", 0}}, QJsonObject{{"row", "perspective"}, {"atMs", 4000}}},
            {QJsonObject{{"row", "effect:off:radius"}, {"atMs", 0}}},
            {QJsonObject{{"row", "rotation"}, {"atMs", 80}}, QJsonObject{{"row", "rotation"}, {"atMs", 2000}}},
            {QJsonObject{{"row", "rotation"}, {"atMs", "x"}}},
            {QJsonObject{{"row", "bogus"}, {"atMs", 0}}},
            {}};
        for (const auto& keys : selections) {
            for (const QJsonValue delta : {QJsonValue(300), QJsonValue(-5000), QJsonValue(0), QJsonValue(100000), QJsonValue(-20)}) {
                row(with(base, {{"action", "moveMany"}, {"keys", keys}, {"deltaMs", delta}}));
            }
            for (const QJsonValue easing : {QJsonValue("hold"), QJsonValue(5), QJsonValue("")}) {
                row(with(base, {{"action", "easingMany"}, {"keys", keys}, {"easing", easing}}));
            }
            row(with(base, {{"action", "deleteMany"}, {"keys", keys}}));
        }
        for (const auto* field : {"anchorX", "anchorY", "rotationX", "rotationY", "depthPx", "perspective", "zzz"}) {
            for (const QJsonValue value : {QJsonValue(2), QJsonValue(-1), QJsonValue(0), QJsonValue(0.5), QJsonValue("x")}) {
                row(with(base, {{"action", "field"}, {"field", field}, {"value", value}}));
            }
        }
        for (const auto* group : {"motion", "opacity", "volume", "nope"}) {
            for (const QJsonValue enabled : {QJsonValue(true), QJsonValue(false), QJsonValue("x")}) {
                row(with(base, {{"action", "bypass"}, {"group", group}, {"enabled", enabled}}));
            }
        }
        const QJsonArray animations{keyAnimation("set", {curve("rotation", {key(0, 1), key(1, 3)})}),
                                    QJsonObject{{"id", "odd"}, {"role", "bogus"}, {"preset", 5}}};
        for (const QJsonValue value : {QJsonValue(QJsonArray{}), QJsonValue(animations), QJsonValue(QJsonValue::Null),
                                       QJsonValue(QJsonValue::Undefined), QJsonValue(5)}) {
            auto payload = with(base, {{"action", "animations"}});
            if (!value.isUndefined()) { payload.insert("animations", value); }
            row(payload);
        }
        row(with(base, {{"action", "bogus"}, {"row", "rotation"}, {"atMs", 0}}));
    }
    row({{"action", "stopwatch"}, {"row", "rotation"}, {"atMs", 0}});
    return rows;
}

// The rows whose full outcome the fixture holds: keyframes.move and keyframes.input first.
std::vector<QJsonObject> curatedRows() {
    const auto p = [](std::initializer_list<std::pair<QString, QJsonValue>> fields) { return with({}, fields); };
    return {
        p({{"clipId", "kf"}, {"action", "move"}, {"row", "rotation"}, {"fromMs", 2000}, {"toMs", 2500}}),
        p({{"clipId", "kf"}, {"action", "move"}, {"row", ""}, {"fromMs", 1000}, {"toMs", 3000}}),
        p({{"clipId", "kf"}, {"action", "move"}, {"row", "rotation"}, {"fromMs", 2000}, {"toMs", 4000}}),
        p({{"clipId", "kfe"}, {"action", "move"}, {"row", "scale"}, {"fromMs", 0}, {"toMs", 100}}),
        p({{"clipId", "kfe"}, {"action", "move"}, {"row", "volume"}, {"fromMs", 2000}, {"toMs", 2500}}),
        p({{"clipId", "src"}, {"action", "move"}, {"row", "rotation"}, {"fromMs", 2000}, {"toMs", 2500}}),
        p({{"clipId", "near"}, {"action", "move"}, {"row", "rotation"}, {"fromMs", 2000}, {"toMs", 2001}}),
        p({{"clipId", "noT"}, {"action", "move"}, {"row", "rotation"}, {"fromMs", 4000}, {"toMs", 0}}),
        p({{"clipId", "kf"}, {"action", "input"}, {"row", "rotation"}, {"input", 0}, {"value", 7}, {"atMs", 1000}}),
        p({{"clipId", "kf"}, {"action", "input"}, {"row", "opacity"}, {"input", 0}, {"value", 0.5}, {"atMs", 2000}}),
        p({{"clipId", "kfe"}, {"action", "input"}, {"row", "position"}, {"input", 1}, {"value", 0.3}, {"atMs", 2000}}),
        p({{"clipId", "kfe"}, {"action", "input"}, {"row", "scale"}, {"input", 0}, {"value", 3}, {"atMs", 2000}}),
        p({{"clipId", "kfe"}, {"action", "input"}, {"row", "perspective"}, {"input", 0}, {"value", 1e9}, {"atMs", 1000}}),
        p({{"clipId", "pc"}, {"action", "input"}, {"row", "volume"}, {"input", 0}, {"value", -9}, {"atMs", 1000}}),
        p({{"clipId", "crop"}, {"action", "input"}, {"row", "cropLeft"}, {"input", 0}, {"value", 0.9}, {"atMs", 0}}),
        p({{"clipId", "m3d"}, {"action", "input"}, {"row", "cameraOrbit"}, {"input", 1}, {"value", 12}, {"atMs", 0}}),
        p({{"clipId", "m3dn"}, {"action", "input"}, {"row", "cameraZoom"}, {"input", 0}, {"value", 2}, {"atMs", 0}}),
        p({{"clipId", "fxc"}, {"action", "input"}, {"row", "effect:db:range"}, {"input", 0}, {"value", 0.9}, {"atMs", 0}}),
        p({{"clipId", "fxc"}, {"action", "input"}, {"row", "effect:dn:radius"}, {"input", 0}, {"value", 3}, {"atMs", 2000}}),
        p({{"clipId", "img"}, {"action", "input"}, {"row", "borderRadius"}, {"input", 0}, {"value", 30}, {"atMs", 0}}),
        p({{"clipId", "plain"}, {"action", "stopwatch"}, {"row", "position"}, {"atMs", 2000}}),
        p({{"clipId", "kf"}, {"action", "stopwatch"}, {"row", "rotation"}, {"atMs", 1000}}),
        p({{"clipId", "kfe"}, {"action", "toggle"}, {"row", "scale"}, {"atMs", 2000}}),
        p({{"clipId", "kf"}, {"action", "easing"}, {"row", "rotation"}, {"atMs", 2000}, {"easing", "hold"}}),
        p({{"clipId", "kf"}, {"action", "moveMany"}, {"deltaMs", 300},
           {"keys", QJsonArray{QJsonObject{{"row", "rotation"}, {"atMs", 0}}, QJsonObject{{"row", "rotation"}, {"atMs", 2000}}}}}),
        p({{"clipId", "kfe"}, {"action", "easingMany"}, {"easing", "hold"},
           {"keys", QJsonArray{QJsonObject{{"row", "scale"}, {"atMs", 0}}}}}),
        p({{"clipId", "kf"}, {"action", "deleteMany"},
           {"keys", QJsonArray{QJsonObject{{"row", "opacity"}, {"atMs", 0}}, QJsonObject{{"row", "opacity"}, {"atMs", 4000}}}}}),
        p({{"clipId", "byp"}, {"action", "bypass"}, {"group", "motion"}, {"enabled", true}}),
        p({{"clipId", "kf"}, {"action", "bypass"}, {"group", "motion"}, {"enabled", false}}),
        p({{"clipId", "bypv"}, {"action", "bypass"}, {"group", "volume"}, {"enabled", true}}),
        p({{"clipId", "kfe"}, {"action", "field"}, {"field", "anchorX"}, {"value", 2}}),
        p({{"clipId", "locked"}, {"action", "move"}, {"row", "rotation"}, {"fromMs", 0}, {"toMs", 100}}),
        p({{"clipId", "frozenC"}, {"action", "toggle"}, {"row", "rotation"}, {"atMs", 1000}}),
    };
}

}  // namespace

class TestKeyframeEdits : public QObject {
    Q_OBJECT
    QJsonObject m_expected;
    QJsonObject m_written{{"groups", QJsonObject()}, {"rows", QJsonArray()}};

private slots:
    void initTestCase() {
        if (writing()) { return; }
        QFile file(expectedPath());
        QVERIFY2(file.open(QIODevice::ReadOnly), qPrintable(expectedPath()));
        m_expected = QJsonDocument::fromJson(file.readAll()).object();
        QVERIFY(!m_expected.value("groups").toObject().isEmpty());
    }

    // Every action on every fixture clip, one digest per (clip, action) group.
    void matrix() {
        QHash<QString, QCryptographicHash*> hashes;
        QHash<QString, int> counts;
        std::vector<std::unique_ptr<QCryptographicHash>> owned;
        const auto rows = allRows();
        QVERIFY(rows.size() > 20000);
        for (const auto& payload : rows) {
            checkBoxes(payload);
            if (QTest::currentTestFailed()) { qWarning().noquote() << compact(payload); return; }
            const auto group = groupOf(payload);
            if (!hashes.contains(group)) {
                owned.push_back(std::make_unique<QCryptographicHash>(QCryptographicHash::Sha1));
                hashes.insert(group, owned.back().get());
            }
            hashes[group]->addData((compact(payload) + u'\n' + outcome(payload) + u'\n').toUtf8());
            ++counts[group];
        }
        QJsonObject groups;
        for (auto it = hashes.cbegin(); it != hashes.cend(); ++it) {
            groups.insert(it.key(), QStringLiteral("%1 %2").arg(counts.value(it.key())).arg(QString::fromLatin1(it.value()->result().toHex())));
        }
        if (writing()) {
            m_written.insert("groups", groups);
            return;
        }
        const auto expected = m_expected.value("groups").toObject();
        QStringList differ;
        for (auto it = groups.begin(); it != groups.end(); ++it) {
            if (expected.value(it.key()) != it.value()) { differ << it.key(); }
        }
        for (auto it = expected.begin(); it != expected.end(); ++it) {
            if (!groups.contains(it.key())) { differ << it.key() + QStringLiteral(" (gone)"); }
        }
        QVERIFY2(differ.isEmpty(), qPrintable(QStringLiteral("groups with other outcomes: ") + differ.join(u", ")));
    }

    // The full outcome of the curated rows.
    void curated() {
        const auto rows = curatedRows();
        const auto expected = m_expected.value("rows").toArray();
        QJsonArray written;
        for (std::size_t i = 0; i < rows.size(); ++i) {
            const auto got = outcome(rows[i]);
            written.append(QJsonObject{{"payload", rows[i]}, {"outcome", got}});
            if (writing()) { continue; }
            const auto row = expected.at(static_cast<qsizetype>(i)).toObject();
            QCOMPARE(row.value("payload").toObject(), rows[i]);
            QVERIFY2(got == row.value("outcome").toString(),
                     qPrintable(QStringLiteral("%1\\n got: %2\\nwant: %3").arg(compact(rows[i]), got, row.value("outcome").toString())));
        }
        if (writing()) { m_written.insert("rows", written); }
        else { QCOMPARE(static_cast<std::size_t>(expected.size()), rows.size()); }
    }

    void cleanupTestCase() {
        if (!writing()) { return; }
        QFile file(expectedPath());
        QVERIFY(file.open(QIODevice::WriteOnly | QIODevice::Truncate));
        file.write(QJsonDocument(m_written).toJson(QJsonDocument::Indented));
    }
};

QTEST_GUILESS_MAIN(TestKeyframeEdits)
#include "tst_keyframeedits.moc"
