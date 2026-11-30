// The mixer, master, automation, track effect and audio role edits on the typed
// document (src/edit/ChannelEdits.h). Each row runs one edit on one fixture
// document and compares the result with the expected values in
// fixtures/channel-edits-expected.json. A parity test against the JSON edits
// produced those values (190 rows, 30 refusals, 58 no-ops), and the JSON edits
// are gone now. A no-op and a refusal have rows too: they return no root.
//
// Run with NT_WRITE_EXPECTED=1 to write the file again from the typed
// results, after a change that is meant to change them. Read the diff.
#include "app/EditRegistry.h"
#include "edit/ChannelEdits.h"
#include "edit/audioroles/AudioRoleJson.h"
#include "model/DocumentEdit.h"

#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QRegularExpression>
#include <QSet>
#include <QTest>
#include <QUuid>

#include <map>
#include <stdexcept>

using namespace nt::edit;

namespace {

QJsonObject testReferenceValue() {
    return {{"defaults", QJsonObject{{"gain", QJsonObject{{"type", "gain"}, {"enabled", true}, {"gainDb", 0}}},
                                     {"filter", QJsonObject{{"type", "filter"}, {"enabled", true}, {"mode", "lowpass"}, {"frequency", 1000}, {"q", 1}}}}},
            {"fableDefaults", QJsonObject{{"eq", QJsonObject{{"type", "fable"}, {"enabled", true}, {"kind", "eq"}, {"params", QJsonObject{{"a", 1}}}}}}}};
}

QJsonObject point(double t, double v) { return {{"timeMs", t}, {"value", v}}; }
QJsonObject lane(const QString& id, QJsonObject target, QJsonArray points) {
    return {{"id", id}, {"target", target}, {"points", points}};
}
QJsonObject mixerTarget(const QString& param) { return {{"kind", "mixer"}, {"param", param}}; }
QJsonObject deviceTarget(const QString& id, const QString& param) { return {{"kind", "device"}, {"deviceId", id}, {"param", param}}; }

constexpr auto kLongId = "0123456789abcdef0123456789abcdef";

QJsonObject clip(const QString& id, const QString& track, const QString& mediaType, QJsonObject extra = {}) {
    QJsonObject c{{"id", id}, {"trackId", track}, {"name", id}, {"startMs", 0}, {"durationMs", 1000}, {"mediaType", mediaType},
                  {"sourceType", "imported"}, {"status", "generated"}, {"versions", QJsonArray()}};
    for (auto it = extra.begin(); it != extra.end(); ++it) { c.insert(it.key(), it.value()); }
    return c;
}

QJsonObject fixture(bool withMaster = true) {
    QJsonArray tracks;
    tracks.append(QJsonObject{
        {"id", "a1"}, {"name", "a1"}, {"type", "audio"}, {"index", 0}, {"visible", true}, {"locked", false},
        {"volumeDb", -6}, {"pan", 0.2},
        {"effects", QJsonArray{QJsonObject{{"id", "e1"}, {"type", "gain"}, {"enabled", true}, {"gainDb", 3}},
                               QJsonObject{{"id", kLongId}, {"type", "filter"}, {"enabled", true}, {"mode", "lowpass"}, {"frequency", 1000}, {"q", 1}},
                               QJsonObject{{"id", "e3"}, {"type", "fable"}, {"enabled", true}, {"kind", "eq"}, {"params", QJsonObject{{"a", 1}}}},
                               QJsonObject{{"type", "gain"}, {"enabled", true}, {"gainDb", 1}},
                               QJsonObject{{"id", "e5"}, {"type", "mystery"}, {"foo", 1}}}},
        {"automation", QJsonArray{lane("L1", mixerTarget("volumeDb"), {point(0, -10), QJsonObject{{"timeMs", 1000}, {"value", -5}, {"easing", "easeIn"}}, point(2000, 0)}),
                                  QJsonObject{{"id", "L2"}, {"target", mixerTarget("pan")}, {"points", QJsonArray{point(0, 0.5)}}, {"enabled", false}},
                                  lane("L3", deviceTarget("e1", "gainDb"), {point(0, 1), point(500, 2)}),
                                  lane("L4", deviceTarget("orphan0000aa", "gainDb"), {point(0, 1)})}},
        {"custom", 12}});
    tracks.append(QJsonObject{{"id", "a2"}, {"name", "a2"}, {"type", "audio"}, {"index", 1}, {"visible", true}, {"locked", true},
                              {"automationMode", "touch"},
                              {"effects", QJsonArray{QJsonObject{{"id", "l1"}, {"type", "gain"}, {"enabled", true}, {"gainDb", 0}}}},
                              {"automation", QJsonArray{lane("LL", mixerTarget("volumeDb"), {point(0, 0)})}}});
    tracks.append(QJsonObject{{"id", "m1"}, {"name", "m1"}, {"type", "midi"}, {"index", 2}, {"visible", true}, {"locked", false},
                              {"automationMode", "write"}, {"instrument", QJsonObject{{"type", "drum"}}}});
    tracks.append(QJsonObject{{"id", "v1"}, {"name", "v1"}, {"type", "video"}, {"index", 3}, {"visible", true}, {"locked", false},
                              {"effects", QJsonArray{QJsonObject{{"id", "c1"}, {"type", "colorCorrection"}, {"enabled", true}, {"brightness", 0},
                                                                 {"contrast", 1}, {"saturation", 1}, {"hue", 0}, {"temperature", 0}, {"tint", 0},
                                                                 {"shadows", 0}, {"highlights", 0}}}}});
    tracks.append(QJsonObject{{"id", "a3"}, {"name", "a3"}, {"type", "audio"}, {"index", 4}, {"visible", true}, {"locked", false}});
    tracks.append(QJsonObject{{"id", "a1"}, {"name", "dup"}, {"type", "audio"}, {"index", 5}, {"visible", true}, {"locked", false},
                              {"effects", QJsonArray{QJsonObject{{"id", "e1"}, {"type", "gain"}, {"enabled", true}, {"gainDb", 7}}}}});
    QJsonArray clips{
        clip("ca", "a1", "audio", {{"audioRole", "music"}, {"volumeDb", -3}}),
        clip("cb", "a1", "audio"),
        clip("cc", "v1", "video", {{"volumeDb", 0}}),
        clip("cd", "a2", "audio"),
        clip("ce", "a3", "audio", {{"locked", true}}),
        clip("cf", "v1", "image"),
        clip("cg", "a3", "audio", {{"audioRole", "dialogue"}}),
        clip("ch", "a3", "audio", {{"audioRole", "bogus"}}),
        clip("ci", "a3", "audio", {{"volumeDb", 5}}),
        clip("cj", "a3", "video", {{"bindingKind", "text-to-music"}}),
    };
    QJsonObject doc{{"id", "doc"}, {"name", "doc"}, {"fps", 25}, {"tracks", tracks}, {"clips", clips}};
    if (withMaster) {
        doc.insert("master", QJsonObject{{"volumeDb", -3}, {"effects", QJsonArray{QJsonObject{{"id", "mg1"}, {"type", "gain"}, {"enabled", true}, {"gainDb", 2}},
                                                                                  QJsonObject{{"id", "mg2"}, {"type", "gain"}, {"enabled", true}, {"gainDb", 4}}}}});
    }
    return doc;
}

QSet<QString> fixtureIds() {
    QSet<QString> ids;
    const auto text = QString::fromUtf8(QJsonDocument(fixture()).toJson(QJsonDocument::Compact));
    auto it = QRegularExpression(QStringLiteral("[0-9a-f]{32}")).globalMatch(text);
    while (it.hasNext()) { ids.insert(it.next().captured()); }
    return ids;
}

// A new id is random. Name every one NEW.
QString stable(const QJsonObject& doc) {
    static const auto known = fixtureIds();
    auto text = QString::fromUtf8(QJsonDocument(doc).toJson(QJsonDocument::Indented));
    static const QRegularExpression pattern(QStringLiteral("\"[0-9a-f]{32}\""));
    qsizetype from = 0;
    for (auto match = pattern.match(text, from); match.hasMatch(); match = pattern.match(text, from)) {
        const auto id = match.captured().mid(1, 32);
        if (known.contains(id)) { from = match.capturedEnd(); continue; }
        text.replace(match.capturedStart(), match.capturedLength(), QStringLiteral("\"NEW\""));
        from = match.capturedStart() + 5;
    }
    return text;
}

nt::app::EditResult typedRun(const QString& name, const nt::schema::Root& root, const QJsonObject& p) {
    if (name == u"addTrackEffect" || name == u"updateTrackEffect" || name == u"removeTrackEffect" || name == u"moveTrackEffect") {
        return channel::editTrackEffects(name, root, p, testReferenceValue());
    }
    if (name == u"setClipsAudioRole") { return channel::setClipsAudioRole(root, p); }
    if (name == u"setClipsVolumeDb") { return channel::setClipsVolumeDb(root, p); }
    if (name == u"applyDucking") { return channel::applyDucking(root, p); }
    return channel::editMixer(name, root, p);
}

QString expectedPath() { return QStringLiteral(NT_FIXTURES_DIR "/channel-edits-expected.json"); }
bool writing() { return qEnvironmentVariableIsSet("NT_WRITE_EXPECTED"); }

QJsonObject& expectedRows() {
    static QJsonObject rows = [] {
        QFile file(expectedPath());
        if (writing() || !file.open(QIODevice::ReadOnly)) { return QJsonObject(); }
        return QJsonDocument::fromJson(file.readAll()).object();
    }();
    return rows;
}

// One row: the error text, or the tracks, the master and the clips that differ from the fixture.
QJsonObject outcome(const nt::schema::Root& before, const nt::app::EditResult& result, const QString& error) {
    if (!error.isEmpty()) { return {{"error", error}}; }
    if (!result.error.isEmpty()) { return {{"error", result.error}}; }
    if (!result.root) { return {{"unchanged", true}}; }
    const auto old = before->toJson();
    const auto now = QJsonDocument::fromJson(stable(result.root->toJson()).toUtf8()).object();
    QJsonObject changed;
    for (const char* key : {"tracks", "clips"}) {
        const auto a = old.value(key).toArray();
        const auto b = now.value(key).toArray();
        QJsonObject rows;
        for (qsizetype i = 0; i < b.size(); ++i) {
            if (i >= a.size() || a[i] != b[i]) { rows.insert(QString::number(i), b[i]); }
        }
        changed.insert(key, rows);
    }
    changed.insert("master", now.value("master"));
    return changed;
}

void check(const QString& name, const QJsonObject& payload, bool withMaster) {
    const auto raw = fixture(withMaster);
    const auto root = std::make_shared<const nt::schema::Document>(nt::app::parseAndNormalizeDocument(raw));
    QString error;
    nt::app::EditResult result;
    try { result = typedRun(name, root, payload); } catch (const std::exception& thrown) { error = QString::fromUtf8(thrown.what()); }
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
}

void rows() {
    QTest::addColumn<QString>("name");
    QTest::addColumn<QJsonObject>("payload");
    QTest::addColumn<bool>("master");
    const auto row = [](const char* label, const char* name, QJsonObject payload, bool master = true) {
        QTest::newRow(label) << QString::fromLatin1(name) << payload << master;
    };
    const auto pts = [](std::initializer_list<QJsonObject> list) { QJsonArray a; for (const auto& p : list) { a.append(p); } return a; };
    // volume, pan
    row("volume", "setTrackVolume", {{"trackId", "a1"}, {"db", -12}});
    row("volume clamp high", "setTrackVolume", {{"trackId", "a1"}, {"db", 99}});
    row("volume clamp low", "setTrackVolume", {{"trackId", "a1"}, {"db", -999}});
    row("volume same", "setTrackVolume", {{"trackId", "a1"}, {"db", -6}});
    row("volume missing db", "setTrackVolume", {{"trackId", "a1"}});
    row("volume string db", "setTrackVolume", {{"trackId", "a1"}, {"db", "5"}});
    row("volume new field", "setTrackVolume", {{"trackId", "a3"}, {"db", 0}});
    row("volume locked", "setTrackVolume", {{"trackId", "a2"}, {"db", -3}});
    row("volume no track", "setTrackVolume", {{"trackId", "nope"}, {"db", -3}});
    row("volume no id", "setTrackVolume", {{"db", -3}});
    row("pan", "setTrackPan", {{"trackId", "a1"}, {"pan", -8}});
    row("pan same", "setTrackPan", {{"trackId", "a1"}, {"pan", 0.2}});
    row("pan missing", "setTrackPan", {{"trackId", "a3"}});
    row("pan half", "setTrackPan", {{"trackId", "a3"}, {"pan", 0.5}});
    row("master volume", "setMasterVolume", {{"db", -200}});
    row("master volume same", "setMasterVolume", {{"db", -3}});
    row("master volume no master", "setMasterVolume", {{"db", -3}}, false);
    row("master volume zero no master", "setMasterVolume", {}, false);
    row("limiter on", "setMasterLimiter", {{"enabled", true}});
    row("limiter off", "setMasterLimiter", {{"enabled", false}});
    row("limiter no master", "setMasterLimiter", {{"enabled", false}}, false);
    row("limiter missing", "setMasterLimiter", {}, false);
    row("limiter string", "setMasterLimiter", {{"enabled", "false"}});
    // master effects
    row("master add object", "addMasterEffect", {{"effect", QJsonObject{{"id", "kept"}, {"type", "gain"}, {"gainDb", 3}}}});
    row("master add string", "addMasterEffect", {{"effect", "filter"}});
    row("master add fable", "addMasterEffect", {{"effect", "fable:eq"}});
    row("master add vst", "addMasterEffect", {{"effect", "vst"}});
    row("master add unknown", "addMasterEffect", {{"effect", "nonsense"}});
    row("master add no master", "addMasterEffect", {{"effect", QJsonObject{{"id", "kept"}, {"type", "gain"}}}}, false);
    row("master add empty", "addMasterEffect", {{"effect", QJsonObject{}}});
    row("master add none", "addMasterEffect", {});
    row("master update", "updateMasterEffect", {{"effectId", "mg1"}, {"patch", QJsonObject{{"enabled", false}}}});
    row("master update same", "updateMasterEffect", {{"effectId", "mg1"}, {"patch", QJsonObject{{"enabled", true}}}});
    row("master update missing", "updateMasterEffect", {{"effectId", "nope"}, {"patch", QJsonObject{{"enabled", false}}}});
    row("master update bad value", "updateMasterEffect", {{"effectId", "mg1"}, {"patch", QJsonObject{{"gainDb", "loud"}}}});
    row("master remove", "removeMasterEffect", {{"effectId", "mg1"}});
    row("master remove missing", "removeMasterEffect", {{"effectId", "nope"}});
    row("master remove no master", "removeMasterEffect", {{"effectId", "mg1"}}, false);
    // automation mode and lanes
    row("mode write", "setTrackAutomationMode", {{"trackId", "a1"}, {"mode", "write"}});
    row("mode same", "setTrackAutomationMode", {{"trackId", "m1"}, {"mode", "write"}});
    row("mode invalid", "setTrackAutomationMode", {{"trackId", "a1"}, {"mode", "bogus"}});
    row("mode locked", "setTrackAutomationMode", {{"trackId", "a2"}, {"mode", "off"}});
    row("mode extra key", "setTrackAutomationMode", {{"trackId", "a1"}, {"mode", "off"}, {"x", 1}});
    row("mode no track", "setTrackAutomationMode", {{"trackId", "nope"}, {"mode", "off"}});
    row("mode duplicate id", "setTrackAutomationMode", {{"trackId", "a1"}, {"mode", "latch"}});
    row("set automation", "setTrackAutomation", {{"trackId", "a3"}, {"automation", QJsonArray{lane("N", mixerTarget("pan"), pts({point(0, 1)}))}}});
    row("set automation clear", "setTrackAutomation", {{"trackId", "a1"}, {"automation", QJsonArray{}}});
    row("set automation missing", "setTrackAutomation", {{"trackId", "a1"}});
    row("set automation locked", "setTrackAutomation", {{"trackId", "a2"}, {"automation", QJsonArray{}}});
    row("set automation same", "setTrackAutomation", {{"trackId", "a3"}, {"automation", QJsonArray{}}});
    row("add points", "automation.addPoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"points", pts({point(500, -20), point(3000, 4)})}});
    row("add points clamp", "automation.addPoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"points", pts({point(-10, 100)})}});
    row("add points replace near", "automation.addPoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"points", pts({point(1000.2, -1)})}});
    row("add points keep easing", "automation.addPoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"points", pts({point(1000, -1)})}});
    row("add points easing", "automation.addPoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"points", pts({QJsonObject{{"timeMs", 100}, {"value", 1}, {"easing", "hold"}}})}});
    row("add points bad easing", "automation.addPoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"points", pts({QJsonObject{{"timeMs", 100}, {"value", 1}, {"easing", "nope"}}})}});
    row("add points new lane", "automation.addPoints", {{"trackId", "a3"}, {"target", mixerTarget("pan")}, {"points", pts({point(0, 0.3)})}});
    row("add points midi", "automation.addPoints", {{"trackId", "m1"}, {"target", mixerTarget("volumeDb")}, {"points", pts({point(0, 0)})}});
    row("add points video mixer", "automation.addPoints", {{"trackId", "v1"}, {"target", mixerTarget("volumeDb")}, {"points", pts({point(0, 0)})}});
    row("add points clip", "automation.addPoints", {{"trackId", "v1"}, {"target", QJsonObject{{"kind", "clip"}, {"property", "opacity"}}}, {"points", pts({point(0, 0.5)})}});
    row("add points clip unknown", "automation.addPoints", {{"trackId", "v1"}, {"target", QJsonObject{{"kind", "clip"}, {"property", "nope"}}}, {"points", pts({point(0, 0.5)})}});
    row("add points device", "automation.addPoints", {{"trackId", "a1"}, {"target", deviceTarget("e1", "gainDb")}, {"points", pts({point(900, 5)})}});
    row("add points device prefix", "automation.addPoints", {{"trackId", "a1"}, {"target", deviceTarget("0123456789ab", "frequency")}, {"points", pts({point(10, 500)})}});
    row("add points device missing", "automation.addPoints", {{"trackId", "a1"}, {"target", deviceTarget("zzzzzzzzzzzz", "gainDb")}, {"points", pts({point(10, 5)})}});
    row("add points device orphan", "automation.addPoints", {{"trackId", "a1"}, {"target", deviceTarget("orphan0000aa", "gainDb")}, {"points", pts({point(10, 5)})}});
    row("add points device bad param", "automation.addPoints", {{"trackId", "a1"}, {"target", deviceTarget("e1", "nope")}, {"points", pts({point(10, 5)})}});
    row("add points instrument drum", "automation.addPoints", {{"trackId", "m1"}, {"target", deviceTarget("instrument", "master.swing")}, {"points", pts({point(10, 0.2)})}});
    row("add points drum pad", "automation.addPoints", {{"trackId", "m1"}, {"target", deviceTarget("instrument", "pad3.oscA.level")}, {"points", pts({point(10, 0.2)})}});
    row("add points drum pad range", "automation.addPoints", {{"trackId", "m1"}, {"target", deviceTarget("instrument", "pad99.oscA.level")}, {"points", pts({point(10, 0.2)})}});
    row("add points instrument audio", "automation.addPoints", {{"trackId", "a1"}, {"target", deviceTarget("instrument", "master.swing")}, {"points", pts({point(10, 0.2)})}});
    row("add points empty", "automation.addPoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"points", QJsonArray{}}});
    row("add points extra key", "automation.addPoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"points", pts({QJsonObject{{"timeMs", 1}, {"value", 1}, {"x", 2}}})}});
    row("add points string", "automation.addPoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"points", pts({QJsonObject{{"timeMs", "1"}, {"value", 1}}})}});
    row("add points far", "automation.addPoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"points", pts({point(2e12, 1)})}});
    row("add points locked", "automation.addPoints", {{"trackId", "a2"}, {"target", mixerTarget("volumeDb")}, {"points", pts({point(1, 1)})}});
    row("add points bad target", "automation.addPoints", {{"trackId", "a1"}, {"target", QJsonObject{{"kind", "mixer"}, {"param", "gain"}}}, {"points", pts({point(1, 1)})}});
    row("add points target extra", "automation.addPoints", {{"trackId", "a1"}, {"target", QJsonObject{{"kind", "mixer"}, {"param", "pan"}, {"x", 1}}}, {"points", pts({point(1, 1)})}});
    row("add points no track", "automation.addPoints", {{"trackId", "nope"}, {"target", mixerTarget("pan")}, {"points", pts({point(1, 1)})}});
    row("add points disabled lane", "automation.addPoints", {{"trackId", "a1"}, {"target", mixerTarget("pan")}, {"points", pts({point(100, 0)})}});
    row("move points", "automation.movePoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"fromMs", 0}, {"toMs", 1000}, {"deltaMs", 500}, {"deltaValue", 3}});
    row("move points merge", "automation.movePoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"fromMs", 0}, {"toMs", 0}, {"deltaMs", 1000}, {"deltaValue", 0}});
    row("move points clamp", "automation.movePoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"fromMs", 0}, {"toMs", 2000}, {"deltaMs", -5000}, {"deltaValue", 100}});
    row("move points none", "automation.movePoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"fromMs", 5000}, {"toMs", 6000}, {"deltaMs", 1}, {"deltaValue", 1}});
    row("move points zero", "automation.movePoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"fromMs", 0}, {"toMs", 2000}, {"deltaMs", 0}, {"deltaValue", 0}});
    row("move points no lane", "automation.movePoints", {{"trackId", "a3"}, {"target", mixerTarget("volumeDb")}, {"fromMs", 0}, {"toMs", 1}, {"deltaMs", 0}, {"deltaValue", 0}});
    row("move points bad range", "automation.movePoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"fromMs", 10}, {"toMs", 1}, {"deltaMs", 0}, {"deltaValue", 0}});
    row("move points negative", "automation.movePoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"fromMs", -1}, {"toMs", 1}, {"deltaMs", 0}, {"deltaValue", 0}});
    row("move points no delta", "automation.movePoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"fromMs", 0}, {"toMs", 1}});
    row("move points overflow", "automation.movePoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"fromMs", 0}, {"toMs", 1}, {"deltaMs", 1e12}, {"deltaValue", 0}});
    row("move points device", "automation.movePoints", {{"trackId", "a1"}, {"target", deviceTarget("e1", "gainDb")}, {"fromMs", 0}, {"toMs", 500}, {"deltaMs", 10}, {"deltaValue", 1}});
    row("delete points", "automation.deletePoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"fromMs", 500}, {"toMs", 1500}});
    row("delete points all", "automation.deletePoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"fromMs", 0}, {"toMs", 5000}});
    row("delete points none", "automation.deletePoints", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"fromMs", 5000}, {"toMs", 6000}});
    row("delete points orphan", "automation.deletePoints", {{"trackId", "a1"}, {"target", deviceTarget("orphan0000aa", "gainDb")}, {"fromMs", 0}, {"toMs", 5000}});
    row("delete points orphan prefix", "automation.deletePoints", {{"trackId", "a1"}, {"target", deviceTarget("orphan0000aa", "gainDb")}, {"fromMs", 0}, {"toMs", 1}});
    row("delete points missing lane", "automation.deletePoints", {{"trackId", "a1"}, {"target", mixerTarget("pan")}, {"fromMs", 0}, {"toMs", 1}});
    row("clear lane", "automation.clearLane", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}});
    row("clear lane orphan", "automation.clearLane", {{"trackId", "a1"}, {"target", deviceTarget("orphan0000aa", "gainDb")}});
    row("clear lane device", "automation.clearLane", {{"trackId", "a1"}, {"target", deviceTarget("e1", "gainDb")}});
    row("clear lane missing", "automation.clearLane", {{"trackId", "a3"}, {"target", mixerTarget("pan")}});
    row("clear lane locked", "automation.clearLane", {{"trackId", "a2"}, {"target", mixerTarget("volumeDb")}});
    row("clear lane last", "automation.clearLane", {{"trackId", "a2"}, {"target", mixerTarget("volumeDb")}});
    row("clear lane device unknown", "automation.clearLane", {{"trackId", "a1"}, {"target", deviceTarget("0123456789ab", "frequency")}});
    row("clear lane device bad", "automation.clearLane", {{"trackId", "a1"}, {"target", deviceTarget("zzzzzzzzzzzz", "frequency")}});
    row("lane off", "automation.setLaneEnabled", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"enabled", false}});
    row("lane on", "automation.setLaneEnabled", {{"trackId", "a1"}, {"target", mixerTarget("pan")}, {"enabled", true}});
    row("lane on already", "automation.setLaneEnabled", {{"trackId", "a1"}, {"target", mixerTarget("volumeDb")}, {"enabled", true}});
    row("lane off already", "automation.setLaneEnabled", {{"trackId", "a1"}, {"target", mixerTarget("pan")}, {"enabled", false}});
    row("lane enabled string", "automation.setLaneEnabled", {{"trackId", "a1"}, {"target", mixerTarget("pan")}, {"enabled", "yes"}});
    row("lane enabled missing lane", "automation.setLaneEnabled", {{"trackId", "a3"}, {"target", mixerTarget("pan")}, {"enabled", true}});
    row("unknown action", "automation.typo", {{"trackId", "a1"}, {"target", mixerTarget("pan")}});
    // recording pass
    const QJsonObject pass{{"startMs", 400}, {"endMs", 1200},
                           {"samples", QJsonArray{point(400, -8), point(600, -7), point(800, -3), point(1000, -2), point(1200, -1)}}};
    row("pass", "writeTrackAutomationPass", {{"trackId", "a1"}, {"param", "volumeDb"}, {"pass", pass}});
    row("pass pan new lane", "writeTrackAutomationPass", {{"trackId", "a3"}, {"param", "pan"}, {"pass", pass}, {"base", 0.1}});
    row("pass latch", "writeTrackAutomationPass", {{"trackId", "m1"}, {"param", "volumeDb"}, {"pass", pass}, {"wasWrite", true}});
    row("pass no latch", "writeTrackAutomationPass", {{"trackId", "a1"}, {"param", "volumeDb"}, {"pass", pass}, {"wasWrite", true}});
    row("pass device", "writeTrackAutomationPass", {{"trackId", "a1"}, {"target", deviceTarget("e1", "gainDb")}, {"param", "gainDb"}, {"pass", pass}});
    row("pass enables lane", "writeTrackAutomationPass", {{"trackId", "a1"}, {"param", "pan"}, {"pass", pass}});
    row("pass wrong param", "writeTrackAutomationPass", {{"trackId", "a1"}, {"param", "other"}, {"pass", pass}});
    row("pass locked", "writeTrackAutomationPass", {{"trackId", "a2"}, {"param", "volumeDb"}, {"pass", pass}});
    row("pass empty", "writeTrackAutomationPass", {{"trackId", "a3"}, {"param", "volumeDb"}, {"pass", QJsonObject{{"startMs", 0}, {"endMs", 100}}}});
    row("pass no track", "writeTrackAutomationPass", {{"trackId", "nope"}, {"param", "volumeDb"}, {"pass", pass}});
    // track effects
    row("fx add string", "addTrackEffect", {{"trackId", "a1"}, {"effect", "filter"}});
    row("fx add fable", "addTrackEffect", {{"trackId", "a3"}, {"effect", "fable:eq"}});
    row("fx add unknown", "addTrackEffect", {{"trackId", "a1"}, {"effect", "nonsense"}});
    row("fx add object", "addTrackEffect", {{"trackId", "a3"}, {"effect", QJsonObject{{"id", "x1"}, {"type", "gain"}, {"enabled", true}, {"gainDb", 2}}}});
    row("fx add empty object", "addTrackEffect", {{"trackId", "a3"}, {"effect", QJsonObject{}}});
    row("fx add none", "addTrackEffect", {{"trackId", "a3"}});
    row("fx add no track", "addTrackEffect", {{"trackId", "nope"}, {"effect", "gain"}});
    row("fx add duplicate track", "addTrackEffect", {{"trackId", "a1"}, {"effect", QJsonObject{{"id", "x1"}, {"type", "gain"}}}});
    row("fx update", "updateTrackEffect", {{"trackId", "a1"}, {"effectId", "e1"}, {"patch", QJsonObject{{"gainDb", 9}}}});
    row("fx update same", "updateTrackEffect", {{"trackId", "a1"}, {"effectId", "e1"}, {"patch", QJsonObject{{"gainDb", 3}}}});
    row("fx update empty patch", "updateTrackEffect", {{"trackId", "a1"}, {"effectId", "e1"}, {"patch", QJsonObject{}}});
    row("fx update missing effect", "updateTrackEffect", {{"trackId", "a1"}, {"effectId", "zz"}, {"patch", QJsonObject{{"gainDb", 9}}}});
    row("fx update new key", "updateTrackEffect", {{"trackId", "a1"}, {"effectId", "e1"}, {"patch", QJsonObject{{"extra", 1}}}});
    row("fx type change", "updateTrackEffect", {{"trackId", "a1"}, {"effectId", "e1"}, {"patch", QJsonObject{{"type", "filter"}}}});
    row("fx type change with fields", "updateTrackEffect", {{"trackId", "a1"}, {"effectId", "e1"}, {"patch", QJsonObject{{"type", "videoBlur"}, {"radius", 4}}}});
    row("fx type change to unknown", "updateTrackEffect", {{"trackId", "a1"}, {"effectId", "e1"}, {"patch", QJsonObject{{"type", "mystery"}}}});
    row("fx type change from unknown", "updateTrackEffect", {{"trackId", "a1"}, {"effectId", "e5"}, {"patch", QJsonObject{{"type", "gain"}}}});
    row("fx type same", "updateTrackEffect", {{"trackId", "a1"}, {"effectId", "e1"}, {"patch", QJsonObject{{"type", "gain"}}}});
    row("master type change", "updateMasterEffect", {{"effectId", "mg1"}, {"patch", QJsonObject{{"type", "filter"}, {"frequency", 300}}}});
    row("fx update fable params", "updateTrackEffect", {{"trackId", "a1"}, {"effectId", "e3"}, {"patch", QJsonObject{{"params", QJsonObject{{"a", 2}}}}}});
    row("fx update bad type value", "updateTrackEffect", {{"trackId", "a1"}, {"effectId", "e1"}, {"patch", QJsonObject{{"gainDb", "loud"}}}});
    row("fx update unknown kind", "updateTrackEffect", {{"trackId", "a1"}, {"effectId", "e5"}, {"patch", QJsonObject{{"foo", 2}}}});
    row("fx update video", "updateTrackEffect", {{"trackId", "v1"}, {"effectId", "c1"}, {"patch", QJsonObject{{"brightness", 0.3}}}});
    row("fx update no effect id", "updateTrackEffect", {{"trackId", "a1"}, {"patch", QJsonObject{{"gainDb", 9}}}});
    row("fx update no track", "updateTrackEffect", {{"trackId", "nope"}, {"effectId", "e1"}, {"patch", QJsonObject{{"gainDb", 9}}}});
    row("fx update track without effects", "updateTrackEffect", {{"trackId", "a3"}, {"effectId", "e1"}, {"patch", QJsonObject{{"gainDb", 9}}}});
    row("fx remove", "removeTrackEffect", {{"trackId", "a1"}, {"effectId", "e1"}});
    row("fx remove missing", "removeTrackEffect", {{"trackId", "a1"}, {"effectId", "zz"}});
    row("fx remove track without effects", "removeTrackEffect", {{"trackId", "a3"}, {"effectId", "zz"}});
    row("fx remove no effect id", "removeTrackEffect", {{"trackId", "a1"}});
    row("fx remove last", "removeTrackEffect", {{"trackId", "v1"}, {"effectId", "c1"}});
    row("fx move", "moveTrackEffect", {{"trackId", "a1"}, {"oldIndex", 0}, {"newIndex", 2}});
    row("fx move back", "moveTrackEffect", {{"trackId", "a1"}, {"oldIndex", 3}, {"newIndex", 0}});
    row("fx move same", "moveTrackEffect", {{"trackId", "a1"}, {"oldIndex", 1}, {"newIndex", 1}});
    row("fx move fraction", "moveTrackEffect", {{"trackId", "a1"}, {"oldIndex", 1.5}, {"newIndex", 2.5}});
    row("fx move range", "moveTrackEffect", {{"trackId", "a1"}, {"oldIndex", 0}, {"newIndex", 9}});
    row("fx move negative", "moveTrackEffect", {{"trackId", "a1"}, {"oldIndex", -1}, {"newIndex", 0}});
    row("fx move missing", "moveTrackEffect", {{"trackId", "a1"}});
    // audio roles
    row("role set", "setClipsAudioRole", {{"selectedIds", QJsonArray{"cb", "cc"}}, {"role", "sfx"}});
    row("role same", "setClipsAudioRole", {{"selectedIds", QJsonArray{"ca"}}, {"role", "music"}});
    row("role clear", "setClipsAudioRole", {{"selectedIds", QJsonArray{"ca", "cb"}}, {"role", ""}});
    row("role clear none", "setClipsAudioRole", {{"selectedIds", QJsonArray{"cb"}}});
    row("role clear bogus", "setClipsAudioRole", {{"selectedIds", QJsonArray{"ch"}}});
    row("role replace bogus", "setClipsAudioRole", {{"selectedIds", QJsonArray{"ch"}}, {"role", "dialogue"}});
    row("role invalid", "setClipsAudioRole", {{"selectedIds", QJsonArray{"cb"}}, {"role", "bogus"}});
    row("role locked clip", "setClipsAudioRole", {{"selectedIds", QJsonArray{"ce"}}, {"role", "music"}});
    row("role locked track", "setClipsAudioRole", {{"selectedIds", QJsonArray{"cd"}}, {"role", "music"}});
    row("role image", "setClipsAudioRole", {{"selectedIds", QJsonArray{"cf"}}, {"role", "music"}});
    row("role video", "setClipsAudioRole", {{"selectedIds", QJsonArray{"cj"}}, {"role", "ambience"}});
    row("role none selected", "setClipsAudioRole", {{"role", "music"}});
    row("volumes", "setClipsVolumeDb", {{"volumes", QJsonObject{{"ca", -9}, {"cb", 4}}}});
    row("volumes clamp", "setClipsVolumeDb", {{"volumes", QJsonObject{{"ca", -999}, {"cb", 999}}}});
    row("volumes same", "setClipsVolumeDb", {{"volumes", QJsonObject{{"ca", -3}}}});
    row("volumes zero new", "setClipsVolumeDb", {{"volumes", QJsonObject{{"cb", 0}}}});
    row("volumes zero explicit", "setClipsVolumeDb", {{"volumes", QJsonObject{{"cc", 0}}}});
    row("volumes zero over", "setClipsVolumeDb", {{"volumes", QJsonObject{{"ci", 0}}}});
    row("volumes string", "setClipsVolumeDb", {{"volumes", QJsonObject{{"ca", "loud"}}}});
    row("volumes locked", "setClipsVolumeDb", {{"volumes", QJsonObject{{"ce", -3}, {"cd", -3}, {"cf", -3}}}});
    row("volumes unknown", "setClipsVolumeDb", {{"volumes", QJsonObject{{"nope", -3}}}});
    row("volumes none", "setClipsVolumeDb", {});
    // ducking
    const auto duck = [&](double from, double to, QJsonArray points, double base = 0, const char* track = "a1") {
        return QJsonObject{{"entries", QJsonArray{QJsonObject{{"trackId", track}, {"fromMs", from}, {"toMs", to}, {"points", points}, {"baseDb", base}}}}};
    };
    row("duck", "applyDucking", duck(500, 1800, QJsonArray{point(600, -12), point(1500, -12)}));
    row("duck existing lane", "applyDucking", duck(100, 900, QJsonArray{point(200, -9), point(800, -9)}));
    row("duck new lane", "applyDucking", duck(100, 900, QJsonArray{point(200, -9), point(800, -9)}, 0, "a3"));
    row("duck at start", "applyDucking", duck(0, 900, QJsonArray{point(0, -9), point(800, -9)}, 0, "a3"));
    row("duck midi", "applyDucking", duck(100, 900, QJsonArray{point(200, -9)}, 0, "m1"));
    row("duck video track", "applyDucking", duck(100, 900, QJsonArray{point(200, -9)}, 0, "v1"));
    row("duck locked", "applyDucking", duck(100, 900, QJsonArray{point(200, -9)}, 0, "a2"));
    row("duck nothing", "applyDucking", duck(100, 900, QJsonArray{}, 0, "a3"));
    row("duck nothing near", "applyDucking", duck(500, 1500, QJsonArray{}));
    row("duck flat", "applyDucking", duck(2500, 3500, QJsonArray{}));
    row("duck same", "applyDucking", duck(1500, 1500, QJsonArray{}));
    row("duck disabled lane", "applyDucking", {{"entries", QJsonArray{QJsonObject{{"trackId", "a1"}, {"fromMs", 0}, {"toMs", 500}, {"points", QJsonArray{point(100, -9)}}, {"baseDb", 0}}}}});
    row("duck bad points", "applyDucking", duck(100, 900, QJsonArray{QJsonObject{{"timeMs", -1}, {"value", 1}}, QJsonObject{{"timeMs", "x"}, {"value", 1}}}, 0, "a3"));
    row("duck two entries", "applyDucking", {{"entries", QJsonArray{
        QJsonObject{{"trackId", "a3"}, {"fromMs", 0}, {"toMs", 900}, {"points", QJsonArray{point(100, -9)}}, {"baseDb", 0}},
        QJsonObject{{"trackId", "a3"}, {"fromMs", 2000}, {"toMs", 2900}, {"points", QJsonArray{point(2100, -6)}}, {"baseDb", 0}}}}});
    row("duck no entries", "applyDucking", {});
}

}  // namespace

class TestChannelEdits : public QObject {
    Q_OBJECT
private slots:
    void cleanupTestCase() {
        if (!writing()) { return; }
        QFile file(expectedPath());
        QVERIFY(file.open(QIODevice::WriteOnly | QIODevice::Truncate));
        file.write(QJsonDocument(expectedRows()).toJson(QJsonDocument::Indented));
    }
    void edits_data() { rows(); }
    // Switching the type and back gives the old values again.
    void typeChangeAndBack() {
        const auto root = std::make_shared<const nt::schema::Document>(nt::app::parseAndNormalizeDocument(fixture()));
        const auto change = [](const nt::schema::Root& from, const QString& type) {
            const auto result = channel::editTrackEffects("updateTrackEffect", from,
                {{"trackId", "a1"}, {"effectId", "e1"}, {"patch", QJsonObject{{"type", type}}}}, testReferenceValue());
            return result.root ? result.root : from;
        };
        const auto filter = change(root, "filter");
        QVERIFY(filter != root);
        QCOMPARE(filter->tracks[0]->toJson().value("effects").toArray()[0].toObject().value("gainDb").toDouble(), 3.0);
        const auto back = change(filter, "gain");
        QCOMPARE(back->tracks[0]->toJson(), root->tracks[0]->toJson());
    }
    void edits() {
        QFETCH(QString, name);
        QFETCH(QJsonObject, payload);
        QFETCH(bool, master);
        check(name, payload, master);
    }
};

QTEST_GUILESS_MAIN(TestChannelEdits)
#include "tst_channeledits.moc"
