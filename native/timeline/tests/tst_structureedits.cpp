// The structure edits on the typed document (group 1 of the typed conversion):
// splits, deletes, drops, ranges, groups, the clipboard, frame holds, tracks,
// the keyboard actions, project settings, recovery, asset drops and external
// units. Each row runs one edit on one fixture document and compares the
// result with the expected values in fixtures/structure-edits-expected.json:
// the changed keys, the error text and the clipboard. A parity test against
// the JSON edits produced those values, and the JSON edits are gone now. A
// no-op must return a null root, and an unchanged clip must keep its box (D5).
//
// Run with NT_WRITE_EXPECTED=1 to write the file again from the typed
// results, after a change that is meant to change them. Read the diff.
#include "app/EditRegistry.h"
#include "edit/ClipOps.h"
#include "edit/EditActions.h"
#include "edit/clipboard/RawDocument.h"
#include "edit/StructureEdits.h"
#include "edit/clipboard/ClipboardOps.h"
#include "model/DocumentEdit.h"
#include "server/sync/DocumentApplier.h"

#include <QElapsedTimer>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QTest>

#include <algorithm>

using namespace nt::edit;
namespace st = nt::edit::structural;

namespace {
// ── Fixture ──

QJsonObject clip(const QString& id, const QString& track, double start, double duration, const QString& type = "video") {
    return {{"id", id}, {"trackId", track}, {"name", id}, {"startMs", start}, {"durationMs", duration},
            {"mediaType", type}, {"sourceType", "imported"}, {"status", "generated"}, {"versions", QJsonArray()}};
}
QJsonObject with(QJsonObject object, std::initializer_list<std::pair<QString, QJsonValue>> fields) {
    for (const auto& [key, value] : fields) { object.insert(key, value); }
    return object;
}
QJsonObject track(const QString& id, const QString& type, int index, bool locked = false) {
    return {{"id", id}, {"name", id}, {"type", type}, {"index", index}, {"visible", true}, {"locked", locked}};
}
QJsonArray notes() {
    return {QJsonObject{{"id", "n1"}, {"pitch", 60}, {"startTick", 0}, {"durationTick", 960}, {"velocity", 100}},
            QJsonObject{{"id", "n2"}, {"pitch", 62}, {"startTick", 1500}, {"durationTick", 960}, {"velocity", 90},
                        {"expression", QJsonObject{{"pitch", QJsonArray{QJsonObject{{"tick", 0}, {"value", 0}},
                                                                        QJsonObject{{"tick", 900}, {"value", 50}}}}}}},
            QJsonObject{{"id", "n3"}, {"pitch", 64}, {"startTick", 4000}, {"durationTick", 500}, {"velocity", 80}}};
}
// Tracks: v1, a1, v2, a locked track lk, a midi track m1 and an empty audio track a2.
// Clips: a link pair a/b, plain clips c and d, a locked clip k, an empty link e,
// a group g with children g1 and g2, a clip x on the locked track, a hold h,
// a curve remap r, a midi clip mid, a looped midi clip loop, a clip o that owns a
// media track, adjacent audio clips au1 and au2, and a caption clip cap.
QJsonObject fixture() {
    const auto words = QJsonArray{QJsonObject{{"text", "one"}, {"startMs", 0}, {"endMs", 400}},
                                  QJsonObject{{"text", "two"}, {"startMs", 600}, {"endMs", 1200}}};
    const QJsonArray clips{
        with(clip("a", "v1", 0, 2000), {{"linkId", "L"}, {"inPointMs", 0}, {"fadeInMs", 100}, {"fadeOutMs", 200}}),
        with(clip("b", "a1", 0, 2000, "audio"), {{"linkId", "L"}, {"volumeDb", -3}}),
        with(clip("c", "v1", 2000, 2000), {{"inPointMs", 500}, {"opacity", 0.5}, {"custom", "keep"},
                                           {"transform", QJsonObject{{"x", 10}, {"y", 20}}}}),
        clip("d", "v1", 6000, 1000),
        with(clip("k", "v1", 9000, 500), {{"locked", true}}),
        with(clip("e", "a1", 3000, 1000, "audio"), {{"linkId", ""}}),
        with(clip("g", "v2", 10000, 3000, "group"), {}),
        with(clip("g1", "v2", 10000, 1000), {{"parentId", "g"}}),
        with(clip("g2", "v2", 11500, 1500), {{"parentId", "g"}}),
        clip("x", "lk", 0, 5000),
        with(clip("h", "v2", 14000, 2000), {{"timeRemap", QJsonObject{{"keyframes", QJsonArray{
            QJsonObject{{"t", 0}, {"sourceMs", 700}}, QJsonObject{{"t", 1}, {"sourceMs", 700}}}}}}}),
        with(clip("r", "v2", 17000, 2000), {{"timeRemap", QJsonObject{{"keyframes", QJsonArray{
            QJsonObject{{"t", 0}, {"sourceMs", 0}}, QJsonObject{{"t", 1}, {"sourceMs", 4000}}}}}}}),
        with(clip("mid", "m1", 0, 4000, "midi"), {{"notes", notes()}, {"inPointMs", 0}}),
        with(clip("loop", "m1", 5000, 4000, "midi"), {{"notes", notes()}, {"loopLengthMs", 1000}, {"inPointMs", 0}}),
        with(clip("o", "v1", 12000, 2000), {{"inPointMs", 1000}}),
        with(clip("au1", "a2", 5000, 1000, "audio"), {{"inPointMs", 0}}),
        with(clip("au2", "a2", 6000, 1000, "audio"), {{"inPointMs", 0}}),
        with(clip("cap", "v1", 15000, 2000, "text"), {{"caption", QJsonObject{{"words", words}}},
            {"animations", QJsonArray{QJsonObject{{"id", "an1"}, {"role", "in"}, {"preset", "fade"}, {"durationMs", 300}}}}}),
    };
    const QJsonArray media{QJsonObject{{"id", "mt1"}, {"clipId", "o"}, {"sourceAssetId", "asset-o"}, {"name", "face"},
        {"kind", "point"}, {"sourceStartMs", 0}, {"sourceEndMs", 6000}, {"status", "ready"},
        {"samples", QJsonArray{QJsonObject{{"tMs", 0}, {"x", 0.1}, {"y", 0.2}}, QJsonObject{{"tMs", 2000}, {"x", 0.3}, {"y", 0.4}},
                               QJsonObject{{"tMs", 4000}, {"x", 0.5}, {"y", 0.6}}}}}};
    return {{"id", "s"}, {"projectId", "p"}, {"name", "seq"}, {"fps", 30}, {"width", 1920}, {"height", 1080},
            {"durationMs", 20000}, {"createdAt", "2026-01-01"}, {"updatedAt", "2026-01-02"},
            {"tempo", QJsonObject{{"bpm", 120}, {"offsetMs", 0}, {"timeSignature", QJsonObject{{"beatsPerBar", 4}, {"beatUnit", 4}}}}},
            {"markers", QJsonArray{QJsonObject{{"id", "mk"}, {"timeMs", 100}, {"label", "m"}}}},
            {"clips", clips},
            {"tracks", QJsonArray{track("v1", "video", 0), track("a1", "audio", 1), track("v2", "video", 2),
                                  track("lk", "video", 3, true), track("m1", "midi", 4), track("a2", "audio", 5)}},
            {"mediaTracks", media}, {"custom", "preserve"}};
}
QJsonObject withoutMedia() {
    auto raw = fixture();
    raw.insert("mediaTracks", QJsonArray{});
    return raw;
}
QJsonObject withoutTempoOrAudio() {
    auto raw = fixture();
    raw.remove("tempo");
    QJsonArray clips;
    for (const auto& value : raw.value("clips").toArray()) {
        if (value.toObject().value("mediaType") != "audio") { clips.append(value); }
    }
    raw.insert("clips", clips);
    return raw;
}

// ── The edit of a row ──

nt::app::EditResult typedEdit(const QString& name, const nt::schema::Root& root, const QJsonObject& p) {
    if (name.startsWith("builtin:")) { return nt::app::edits().value(name.mid(8))(root, p); }
    if (name == "changeAudioTrackHeights") { return st::changeAudioTrackHeights(root, p); }
    if (name == "clearAllMarkers") { return st::clearAllMarkers(root, p); }
    if (name == "applyDefaultAudioTransition") { return st::applyDefaultAudioTransition(root, p); }
    if (name == "setProjectSettings") { return st::setProjectSettings(root, p); }
    if (name == "acceptExternalUnit") { return nt::server::sync::acceptExternalUnit(root, p); }
    const auto edit = nt::app::findEdit(name);
    return edit ? edit(root, p) : nt::app::EditResult{};
}

// ── Comparison ──

// A fresh id from the test generator ("gen-<n>") reads as "new-<k>", k in order of first appearance.
QJsonValue stable(const QJsonValue& value, QHash<QString, QString>& names) {
    if (value.isString()) {
        const auto text = value.toString();
        if (!text.startsWith("gen-")) { return value; }
        if (!names.contains(text)) { names.insert(text, QStringLiteral("new-%1").arg(names.size())); }
        return names.value(text);
    }
    if (value.isArray()) {
        QJsonArray out;
        for (const auto& item : value.toArray()) { out.append(stable(item, names)); }
        return out;
    }
    if (value.isObject()) {
        QJsonObject out;
        const auto object = value.toObject();
        // The id first, so a clip's own id names it before its links do.
        for (const auto* key : {"id", "clipId"}) {
            if (object.contains(QLatin1String(key))) { out.insert(QLatin1String(key), stable(object.value(QLatin1String(key)), names)); }
        }
        for (auto it = object.begin(); it != object.end(); ++it) {
            if (!out.contains(it.key())) { out.insert(it.key(), stable(it.value(), names)); }
        }
        return out;
    }
    return value;
}
QJsonObject stableIds(const QJsonObject& doc) {
    QHash<QString, QString> names;
    QJsonObject out = doc;
    for (const auto* key : {"tracks", "clips", "mediaTracks", "markers"}) {
        if (doc.contains(QLatin1String(key))) { out.insert(QLatin1String(key), stable(doc.value(QLatin1String(key)), names)); }
    }
    for (auto it = doc.begin(); it != doc.end(); ++it) {
        const QString key = it.key();
        if (key != "tracks" && key != "clips" && key != "mediaTracks" && key != "markers") { out.insert(key, stable(it.value(), names)); }
    }
    return out;
}
QString expectedPath() { return QStringLiteral(NT_FIXTURES_DIR "/structure-edits-expected.json"); }
bool writing() { return qEnvironmentVariableIsSet("NT_WRITE_EXPECTED"); }
QJsonObject& expectedRows() {
    static QJsonObject rows = [] {
        QFile file(expectedPath());
        if (writing() || !file.open(QIODevice::ReadOnly)) { return QJsonObject(); }
        return QJsonDocument::fromJson(file.readAll()).object();
    }();
    return rows;
}
// One row: the clipboard, and the error text, or "unchanged", or each top-level key that
// changed. A changed list of units holds its order of ids and the units that differ, by id.
QJsonObject outcome(const QJsonObject& raw, const nt::app::EditResult& result, const QString& error, const QString& clipboard) {
    QJsonObject out{{"clipboard", clipboard}};
    if (!error.isEmpty() || !result.error.isEmpty()) {
        out.insert("error", error.isEmpty() ? result.error : error);
        return out;
    }
    if (!result.root) {
        out.insert("unchanged", true);
        return out;
    }
    const auto before = stableIds(raw);
    const auto after = stableIds(result.root->toJson());
    QJsonObject changed;
    for (auto it = after.begin(); it != after.end(); ++it) {
        const auto old = before.value(it.key());
        if (old == it.value()) { continue; }
        const auto keyed = [](const QJsonValue& list) {
            const auto items = list.toArray();
            return list.isArray() && std::all_of(items.begin(), items.end(), [](const auto& item) { return item.toObject().value("id").isString(); });
        };
        if (!keyed(it.value()) || !keyed(old)) {
            changed.insert(it.key(), it.value());
            continue;
        }
        // A list of units: the new order of ids, and each unit that is new or changed, by id.
        QHash<QString, QJsonValue> was;
        for (const auto& item : old.toArray()) { was.insert(item.toObject().value("id").toString(), item); }
        QJsonArray order;
        QJsonObject items;
        for (const auto& item : it.value().toArray()) {
            const auto id = item.toObject().value("id").toString();
            order.append(id);
            if (was.value(id) != item) { items.insert(id, item); }
        }
        changed.insert(it.key(), QJsonObject{{"order", order}, {"items", items}});
    }
    QJsonArray removed;
    for (auto it = before.begin(); it != before.end(); ++it) {
        if (!after.contains(it.key())) { removed.append(it.key()); }
    }
    out.insert("changed", changed);
    if (!removed.isEmpty()) { out.insert("removed", removed); }
    return out;
}

int idCounter = 0;
void resetIds() {
    idCounter = 0;
    setIdGenerator([] { return QStringLiteral("gen-%1").arg(++idCounter); });
}
void prepareClipboard(const QJsonObject& raw) {
    ClipList clips;
    for (const auto& value : raw.value("clips").toArray()) {
        const auto id = clipId(value.toObject());
        if (id == "c" || id == "d" || id == "b") { clips.push_back(value.toObject()); }
    }
    clipboard::copyClipsToClipboard(clips);
}
QString clipboardState() {
    const auto first = clipboard::firstClipboardClip();
    QHash<QString, QString> names;
    return QString::number(clipboard::clipboardClipCount()) + " " +
           (first ? QJsonDocument(stable(*first, names).toObject()).toJson(QJsonDocument::Compact) : QByteArray());
}
}  // namespace

class TestStructureEdits : public QObject {
    Q_OBJECT
private slots:
    void edits_data() {
        QTest::addColumn<QString>("name");
        QTest::addColumn<QJsonObject>("payload");
        QTest::addColumn<QString>("doc");
        const auto row = [](const QString& label, const QString& name, const QJsonObject& p, const QString& doc = "fixture") {
            QTest::newRow(qPrintable(label)) << name << p << doc;
        };
        const auto sel = [](std::initializer_list<const char*> ids) {
            QJsonArray out;
            for (const auto* id : ids) { out.append(id); }
            return out;
        };
        // ── Splits ──
        row("split/plain", "splitClipAtTime", {{"clipId", "c"}, {"atMs", 3000}});
        row("split/linked", "splitClipAtTime", {{"clipId", "a"}, {"atMs", 1000}});
        row("split/emptyLink", "splitClipAtTime", {{"clipId", "e"}, {"atMs", 3500}});
        row("split/locked", "splitClipAtTime", {{"clipId", "k"}, {"atMs", 9200}});
        row("split/lockedTrack", "splitClipAtTime", {{"clipId", "x"}, {"atMs", 1000}});
        row("split/group", "splitClipAtTime", {{"clipId", "g"}, {"atMs", 11000}});
        row("split/groupChild", "splitClipAtTime", {{"clipId", "g2"}, {"atMs", 12000}});
        row("split/hold", "splitClipAtTime", {{"clipId", "h"}, {"atMs", 15000}});
        row("split/curveRemap", "splitClipAtTime", {{"clipId", "r"}, {"atMs", 18000}});
        row("split/midi", "splitClipAtTime", {{"clipId", "mid"}, {"atMs", 1100}});
        row("split/midiSplitNotes", "splitClipAtTime", {{"clipId", "mid"}, {"atMs", 1100}, {"crossing", "split"}});
        row("split/loop", "splitClipAtTime", {{"clipId", "loop"}, {"atMs", 6500}});
        row("split/mediaOwner", "splitClipAtTime", {{"clipId", "o"}, {"atMs", 13000}});
        row("split/caption", "splitClipAtTime", {{"clipId", "cap"}, {"atMs", 15500}});
        row("split/atEdge", "splitClipAtTime", {{"clipId", "c"}, {"atMs", 2000}});
        row("split/missing", "splitClipAtTime", {{"clipId", "zz"}, {"atMs", 3000}});
        row("playhead/selection", "splitSelectedAtPlayhead", {{"timeMs", 1000}, {"selectedIds", sel({"a", "x"})}});
        row("playhead/all", "splitSelectedAtPlayhead", {{"timeMs", 1000}});
        row("playhead/midi", "splitSelectedAtPlayhead", {{"timeMs", 7000}, {"selectedIds", sel({"loop"})}});
        row("playhead/none", "splitSelectedAtPlayhead", {{"timeMs", 4500}, {"selectedIds", sel({"c"})}});
        // ── Deletes ──
        row("delete/plain", "deleteSelected", {{"selectedIds", sel({"c", "d"})}});
        row("delete/linked", "deleteSelected", {{"selectedIds", sel({"a"})}});
        row("delete/emptyLink", "deleteSelected", {{"selectedIds", sel({"e"})}});
        row("delete/locked", "deleteSelected", {{"selectedIds", sel({"k"})}});
        row("delete/lockedTrack", "deleteSelected", {{"selectedIds", sel({"x"})}});
        row("delete/group", "deleteSelected", {{"selectedIds", sel({"g"})}});
        row("delete/child", "deleteSelected", {{"selectedIds", sel({"g1"})}});
        row("delete/none", "deleteSelected", {{"selectedIds", sel({"zz"})}});
        row("delete/clipId", "deleteSelected", {{"clipId", "d"}});
        row("builtinDelete/group", "builtin:deleteSelected", {{"selectedIds", sel({"g", "c"})}});
        row("builtinDelete/linked", "builtin:deleteSelected", {{"selectedIds", sel({"b"})}});
        row("ripple/plain", "rippleDeleteSelected", {{"selectedIds", sel({"c"})}, {"untargetedTrackIds", QJsonArray()}, {"syncLockOffTrackIds", QJsonArray()}});
        row("ripple/syncOff", "rippleDeleteSelected", {{"selectedIds", sel({"d"})}, {"untargetedTrackIds", QJsonArray()}, {"syncLockOffTrackIds", sel({"a1", "a2"})}});
        row("ripple/linked", "rippleDeleteSelected", {{"selectedIds", sel({"a"})}, {"untargetedTrackIds", QJsonArray()}, {"syncLockOffTrackIds", QJsonArray()}});
        row("ripple/group", "rippleDeleteSelected", {{"selectedIds", sel({"g"})}, {"untargetedTrackIds", QJsonArray()}, {"syncLockOffTrackIds", QJsonArray()}});
        row("ripple/locked", "rippleDeleteSelected", {{"selectedIds", sel({"k"})}, {"untargetedTrackIds", QJsonArray()}, {"syncLockOffTrackIds", QJsonArray()}});
        row("ripple/none", "rippleDeleteSelected", {{"selectedIds", sel({"zz"})}});
        row("builtinRipple/plain", "builtin:rippleDeleteSelected", {{"selectedIds", sel({"c", "d"})}});
        row("builtinRipple/linked", "builtin:rippleDeleteSelected", {{"selectedIds", sel({"a"})}});
        row("closeGap/v1", "closeGapAt", {{"trackId", "v1"}, {"timeMs", 5000}, {"untargetedTrackIds", QJsonArray()}, {"syncLockOffTrackIds", QJsonArray()}});
        row("closeGap/syncOff", "closeGapAt", {{"trackId", "v1"}, {"timeMs", 5000}, {"untargetedTrackIds", QJsonArray()}, {"syncLockOffTrackIds", sel({"a1", "v2", "m1", "a2"})}});
        row("closeGap/inClip", "closeGapAt", {{"trackId", "v1"}, {"timeMs", 2500}});
        row("closeGap/noGap", "closeGapAt", {{"trackId", "a2"}, {"timeMs", 100}});
        // ── Drop resolution and ranges ──
        row("drop/overwrite", "resolveDropAction", {{"selectedIds", sel({"d"})}, {"mode", "overwrite"}});
        row("drop/insert", "resolveDropAction", {{"selectedIds", sel({"d"})}, {"mode", "insert"}});
        row("drop/overlap", "resolveDropAction", {{"selectedIds", sel({"d"})}, {"mode", "overlap"}});
        row("drop/locked", "resolveDropAction", {{"selectedIds", sel({"k"})}, {"mode", "overwrite"}});
        row("drop/overMedia", "resolveDropAction", {{"selectedIds", sel({"cap"})}, {"mode", "overwrite"}});
        row("builtinDrop/overwrite", "builtin:resolveDropAction", {{"selectedIds", sel({"c"})}, {"mode", "overwrite"}});
        row("builtinDrop/insert", "builtin:resolveDropAction", {{"selectedIds", sel({"au2"})}, {"mode", "insert"}});
        row("range/remove", "removeRange", {{"startMs", 1000}, {"endMs", 3000}, {"untargetedTrackIds", QJsonArray()}});
        row("range/ripple", "removeRange", {{"startMs", 1000}, {"endMs", 3000}, {"ripple", true}, {"untargetedTrackIds", QJsonArray()}, {"syncLockOffTrackIds", QJsonArray()}});
        row("range/media", "removeRange", {{"startMs", 12500}, {"endMs", 13000}, {"untargetedTrackIds", QJsonArray()}});
        row("range/midi", "removeRange", {{"startMs", 500}, {"endMs", 6000}, {"untargetedTrackIds", sel({"v1", "a1", "v2", "a2"})}});
        row("range/empty", "removeRange", {{"startMs", 3000}, {"endMs", 3000}});
        // ── Groups ──
        row("group/two", "groupClips", {{"selectedIds", sel({"c", "d"})}});
        row("group/linked", "groupClips", {{"selectedIds", sel({"a", "d"})}});
        row("group/unlinked", "groupClips", {{"selectedIds", sel({"a", "d"})}, {"linked", false}});
        row("group/one", "groupClips", {{"selectedIds", sel({"c"})}});
        row("group/locked", "groupClips", {{"selectedIds", sel({"k", "x"})}});
        row("ungroup/group", "ungroupClips", {{"selectedIds", sel({"g"})}});
        row("ungroup/notGroup", "ungroupClips", {{"selectedIds", sel({"c"})}});
        // ── Clipboard ──
        row("copy/selection", "copy", {{"selectedIds", sel({"c", "g"})}});
        row("copy/none", "copy", {});
        row("cut/linked", "cut", {{"selectedIds", sel({"a"})}});
        row("cut/locked", "cut", {{"selectedIds", sel({"k", "d"})}});
        row("paste/overlap", "paste", {{"atMs", 4000}});
        row("paste/overwrite", "paste", {{"atMs", 2500}, {"mode", "overwrite"}});
        row("paste/untargeted", "paste", {{"atMs", 4000}, {"untargetedTrackIds", sel({"v1"})}});
        row("pasteInsert", "pasteInsert", {{"atMs", 2500}});
        row("pasteAttributes/clipboard", "pasteAttributes", {{"selectedIds", sel({"d", "b", "mid"})},
            {"groups", sel({"motion", "opacity", "volume", "effects"})}});
        row("pasteAttributes/source", "pasteClipAttributes", {{"selectedIds", sel({"d", "k"})},
            {"source", with(clip("src", "v1", 0, 10), {{"opacity", 0.2}, {"blendMode", "multiply"}, {"crop", QJsonObject{{"left", 0.1}, {"top", 0}, {"right", 0}, {"bottom", 0}}}})},
            {"groups", sel({"motion", "opacity"})}});
        row("pasteAttributes/speed", "pasteAttributes", {{"selectedIds", sel({"d", "au1"})}, {"groups", sel({"speed"})},
            {"source", with(clip("src", "v1", 0, 10), {{"speedMultiplier", 2}})}});
        row("pasteAttributes/none", "pasteAttributes", {{"selectedIds", sel({"d"})}, {"groups", sel({"motion"})},
            {"source", clip("d", "v1", 0, 10)}});
        row("duplicateSelected", "duplicateSelected", {{"selectedIds", sel({"c", "d"})}});
        row("duplicate/linked", "duplicate", {{"selectedIds", sel({"a", "b"})}, {"offsetMs", 100}, {"mode", "overlap"}});
        row("duplicate/group", "duplicate", {{"selectedIds", sel({"g"})}});
        row("duplicateWithGap", "duplicateWithGap", {{"selectedIds", sel({"d"})}});
        row("duplicate/locked", "duplicateSelected", {{"selectedIds", sel({"k"})}});
        row("altDrag/one", "altDragCopy", {{"clipId", "d"}, {"deltaMs", 3000}});
        row("altDrag/linked", "altDragCopy", {{"clipId", "a"}, {"deltaMs", 500}, {"mode", "overwrite"}});
        row("altDrag/multi", "altDragCopy", {{"clipId", "c"}, {"selectedIds", sel({"c", "d"})}, {"deltaMs", 100}});
        row("altDrag/locked", "altDragCopy", {{"clipId", "k"}, {"deltaMs", 100}});
        // ── Frame holds ──
        row("hold/add", "frameHold.add", {{"clipIds", sel({"c"})}, {"atMs", 3000}});
        row("hold/addStart", "frameHold.add", {{"clipIds", sel({"c"})}, {"atMs", 2000}});
        row("hold/addOutside", "frameHold.add", {{"clipIds", sel({"c"})}, {"atMs", 9}});
        row("hold/addLinked", "frameHold.add", {{"clipIds", sel({"a"})}, {"atMs", 1000}});
        row("hold/addCurve", "frameHold.add", {{"clipIds", sel({"r"})}, {"atMs", 18000}});
        row("hold/insert", "frameHold.insertSegment", {{"clipId", "d"}, {"atMs", 6400}, {"durationMs", 500}});
        row("hold/insertLinked", "frameHold.insertSegment", {{"clipId", "a"}, {"atMs", 500}, {"durationMs", 300}});
        row("hold/insertLocked", "frameHold.insertSegment", {{"clipId", "k"}, {"atMs", 9200}, {"durationMs", 300}});
        row("hold/options", "frameHold.options", {{"clipIds", sel({"c"})}, {"enabled", true}, {"holdOn", "in"}});
        row("hold/optionsOut", "frameHold.options", {{"clipIds", sel({"c", "h"})}, {"enabled", true}, {"holdOn", "out"}});
        row("hold/disable", "frameHold.options", {{"clipIds", sel({"h"})}, {"enabled", false}});
        row("hold/disableNone", "frameHold.options", {{"clipIds", sel({"d"})}, {"enabled", false}});
        // ── Tracks ──
        row("track/add", "addTrack", {{"type", "audio"}});
        row("track/addMidiNoTempo", "addTrack", {{"type", "midi"}}, "noTempo");
        row("track/addNamed", "addTrack", {{"type", "video"}, {"name", "Main"}});
        row("track/insert", "insertTrack", {{"type", "video"}, {"atIndex", 1}});
        row("track/insertFar", "insertTrack", {{"type", "overlay"}, {"atIndex", 99}});
        row("track/duplicate", "duplicateTrack", {{"trackId", "v1"}});
        row("track/duplicateGroup", "duplicateTrack", {{"trackId", "v2"}});
        row("track/duplicateMissing", "duplicateTrack", {{"trackId", "zz"}});
        row("track/remove", "removeTrack", {{"trackId", "a2"}});
        row("track/removeLinked", "removeTrack", {{"trackId", "a1"}});
        row("track/removeBlocked", "removeTrack", {{"trackId", "v1"}});
        row("track/removeLocked", "removeTrack", {{"trackId", "lk"}});
        row("track/removeMissing", "removeTrack", {{"trackId", "zz"}});
        row("track/removeMedia", "removeTrack", {{"trackId", "v1"}}, "unlockedK");
        row("track/reorder", "reorderTracks", {{"orderedIds", sel({"v2", "a1", "v1", "v2", "zz"})}});
        row("track/reorderSame", "reorderTracks", {{"orderedIds", sel({"v1", "a1", "v2", "lk", "m1", "a2"})}});
        row("text/onTop", "addTextOnTop", {{"atMs", 100}, {"text", "Hello"}});
        row("text/occupied", "addTextOnTop", {{"atMs", 1000}, {"durationMs", 500}, {"clipId", "a"}});
        row("text/invalid", "addTextOnTop", {{"atMs", -5}});
        // ── Keyboard actions ──
        row("keys/heights", "changeAudioTrackHeights", {{"deltaPx", 12}});
        row("keys/heightsClamp", "changeAudioTrackHeights", {{"deltaPx", -500}});
        row("keys/heightsZero", "changeAudioTrackHeights", {{"deltaPx", 0}}, "heights");
        row("keys/markers", "clearAllMarkers", {});
        row("keys/markersNone", "clearAllMarkers", {}, "noMarkers");
        row("keys/crossfade", "applyDefaultAudioTransition", {{"selectedIds", sel({"au1", "au2"})}});
        row("keys/crossfadeCap", "applyDefaultAudioTransition", {{"selectedIds", sel({"au1"})}, {"sourceCaps", QJsonObject{{"au1", 1100}}}});
        row("keys/crossfadeLinked", "applyDefaultAudioTransition", {{"selectedIds", sel({"b", "e"})}});
        row("keys/crossfadeNone", "applyDefaultAudioTransition", {{"selectedIds", sel({"c"})}});
        // ── Project settings and restore ──
        const QJsonObject tempo{{"bpm", 120}, {"offsetMs", 0}, {"timeSignature", QJsonObject{{"beatsPerBar", 4}, {"beatUnit", 4}}}};
        row("settings/size", "setProjectSettings", {{"width", 1280}, {"height", 720}, {"fps", 25}});
        row("settings/same", "setProjectSettings", {{"width", 1920}, {"height", 1080}, {"fps", 30}});
        row("settings/invalid", "setProjectSettings", {{"width", 1}, {"height", 720}, {"fps", 25}});
        row("settings/tempoSame", "setProjectSettings", {{"width", 1920}, {"height", 1080}, {"fps", 30}, {"tempo", tempo}});
        row("settings/tempoAudio", "setProjectSettings", {{"width", 1920}, {"height", 1080}, {"fps", 30}, {"tempo", with(tempo, {{"bpm", 90}})}});
        row("settings/tempoNew", "setProjectSettings", {{"width", 1920}, {"height", 1080}, {"fps", 30},
            {"tempo", with(tempo, {{"bpm", 90}, {"extra", 1}})}}, "noTempo");
        row("settings/tempoInvalid", "setProjectSettings", {{"width", 1920}, {"height", 1080}, {"fps", 30}, {"tempo", with(tempo, {{"bpm", 1000}})}});
        row("restore/document", "restoreDocument", {{"document", with(withoutMedia(), {{"id", "other"}, {"name", "x"}, {"custom", "restored"}})}});
        row("restore/noClips", "restoreDocument", {{"document", QJsonObject{{"tracks", QJsonArray()}}}});
        row("restore/none", "restoreDocument", {});
        // ── Asset drops ──
        const QJsonObject video{{"id", "asset1"}, {"name", "Shot"}, {"content_type", "video/mp4"}, {"duration", 3}};
        const QJsonObject audio{{"id", "asset2"}, {"name", "Song"}, {"content_type", "audio/wav"}, {"duration", 2}};
        row("asset/video", "assets.dropAsset", {{"asset", video}, {"trackId", "v2"}, {"startMs", 20000}});
        row("asset/videoNewTrack", "assets.dropAsset", {{"asset", video}, {"startMs", 100}});
        row("asset/audioOverwrite", "assets.dropAsset", {{"asset", audio}, {"trackId", "a2"}, {"startMs", 5500}, {"mode", "overwrite"}});
        row("asset/insert", "assets.dropAsset", {{"asset", audio}, {"trackId", "a2"}, {"startMs", 5500}, {"mode", "insert"}});
        row("asset/bar", "add_media_clip", {{"asset", audio}, {"trackId", "a2"}, {"atBar", 3}, {"beat", 2}});
        row("asset/barAndMs", "add_media_clip", {{"asset", audio}, {"trackId", "a2"}, {"atBar", 3}, {"startMs", 2}});
        row("asset/badBar", "add_media_clip", {{"asset", audio}, {"trackId", "a2"}, {"atBar", 0}});
        row("asset/lockedTrack", "assets.dropAsset", {{"asset", video}, {"trackId", "lk"}, {"startMs", 0}});
        row("asset/wrongTrack", "assets.dropAsset", {{"asset", audio}, {"trackId", "v1"}, {"startMs", 0}});
        row("asset/badMode", "assets.dropAsset", {{"asset", audio}, {"trackId", "a2"}, {"startMs", 0}, {"mode", "x"}});
        // ── External units ──
        row("accept/clipReplaced", "acceptExternalUnit", {{"kind", "clip"}, {"id", "d"}, {"reason", "edited"},
            {"external", with(clip("d", "v1", 6500, 900), {{"opacity", 0.3}})}});
        row("accept/clipAdded", "acceptExternalUnit", {{"kind", "clip"}, {"id", "n"}, {"reason", "edited"}, {"external", clip("n", "v2", 100, 100)}});
        row("accept/clipDeleted", "acceptExternalUnit", {{"kind", "clip"}, {"id", "a"}, {"reason", "deleted"}, {"external", QJsonValue::Null}});
        row("accept/groupDeleted", "acceptExternalUnit", {{"kind", "clip"}, {"id", "g"}, {"reason", "deleted"}, {"external", QJsonValue::Null}});
        row("accept/lockedDeleted", "acceptExternalUnit", {{"kind", "clip"}, {"id", "k"}, {"reason", "deleted"}, {"external", QJsonValue::Null}});
        row("accept/trackDeleted", "acceptExternalUnit", {{"kind", "track"}, {"id", "a2"}, {"reason", "deleted"}, {"external", QJsonValue::Null}});
        row("accept/trackEdited", "acceptExternalUnit", {{"kind", "track"}, {"id", "v2"}, {"reason", "edited"}, {"external", with(track("v2", "video", 2), {{"name", "B"}})}});
        row("accept/marker", "acceptExternalUnit", {{"kind", "marker"}, {"id", "mk"}, {"reason", "edited"}, {"external", QJsonObject{{"id", "mk"}, {"timeMs", 900}, {"label", "n"}}}});
        row("accept/mediaTrackGone", "acceptExternalUnit", {{"kind", "mediaTrack"}, {"id", "mt1"}, {"reason", "deleted"}, {"external", QJsonValue::Null}});
        row("accept/field", "acceptExternalUnit", {{"kind", "field"}, {"id", "fps"}, {"reason", "edited"}, {"external", 24}});
        row("accept/setupAbsent", "acceptExternalUnit", {{"kind", "field"}, {"id", "setup"}, {"reason", "edited"}, {"external", QJsonValue::Null}});
        row("accept/fieldName", "acceptExternalUnit", {{"kind", "field"}, {"id", "name"}, {"reason", "edited"}, {"external", "Renamed"}});
        row("accept/fieldMaster", "acceptExternalUnit", {{"kind", "field"}, {"id", "master"}, {"reason", "edited"},
            {"external", QJsonObject{{"volumeDb", -2}, {"muted", false}}}});
        row("accept/fieldCustom", "acceptExternalUnit", {{"kind", "field"}, {"id", "custom"}, {"reason", "edited"}, {"external", 7}});
        row("accept/fieldTempo", "acceptExternalUnit", {{"kind", "field"}, {"id", "tempo"}, {"reason", "edited"},
            {"external", QJsonObject{{"bpm", 100}, {"offsetMs", 0}}}});
        row("accept/replacedMaster", "acceptExternalUnit", {{"reason", "replaced"},
            {"external", with(fixture(), {{"master", QJsonObject{{"volumeDb", -4}}}, {"setup", QJsonValue::Null}, {"width", 1280}})}});
        row("accept/replacedNoTracks", "acceptExternalUnit", {{"reason", "replaced"}, {"external", QJsonObject{{"clips", QJsonArray()}}}});
        row("accept/transcript", "acceptExternalUnit", {{"kind", "transcript"}, {"id", "t1"}, {"reason", "edited"},
            {"external", QJsonObject{{"id", "t1"}, {"text", "hello"}, {"beatStartMs", 0}, {"clipIds", QJsonArray{"c"}}}}});
        row("accept/dangling", "acceptExternalUnit", {{"kind", "clip"}, {"id", "d"}, {"reason", "dangling"}});
        row("accept/unknownKind", "acceptExternalUnit", {{"kind", "other"}, {"id", "d"}, {"reason", "edited"}});
        row("accept/replaced", "acceptExternalUnit", {{"reason", "replaced"}, {"external", with(withoutMedia(), {{"fps", 24}, {"custom", "server"}})}});
        row("accept/folderDeleted", "acceptExternalUnit", {{"kind", "trackFolder"}, {"id", "f1"}, {"reason", "deleted"}, {"external", QJsonValue::Null}}, "folders");
    }
    void edits() {
        QFETCH(QString, name);
        QFETCH(QJsonObject, payload);
        QFETCH(QString, doc);
        auto raw = fixture();
        if (doc == "noTempo") { raw = withoutTempoOrAudio(); }
        if (doc == "noMarkers") { raw.insert("markers", QJsonArray()); }
        if (doc == "heights") {
            auto tracks = raw.value("tracks").toArray();
            for (qsizetype i = 0; i < tracks.size(); ++i) { tracks[i] = with(tracks[i].toObject(), {{"heightPx", 80}}); }
            raw.insert("tracks", tracks);
        }
        if (doc == "unlockedK") {
            auto clips = raw.value("clips").toArray();
            for (qsizetype i = 0; i < clips.size(); ++i) {
                if (clipId(clips[i].toObject()) == "k") { clips[i] = with(clips[i].toObject(), {{"locked", false}}); }
            }
            raw.insert("clips", clips);
        }
        if (doc == "folders") {
            raw.insert("trackFolders", QJsonArray{QJsonObject{{"id", "f1"}, {"name", "F"}}});
            auto tracks = raw.value("tracks").toArray();
            tracks[0] = with(tracks[0].toObject(), {{"folderId", "f1"}});
            raw.insert("tracks", tracks);
        }
        const auto root = std::make_shared<const nt::schema::Document>(nt::schema::Document::fromJson(raw));
        QCOMPARE(root->toJson(), raw);
        QString error;
        nt::app::EditResult actual;
        prepareClipboard(raw);
        resetIds();
        try { actual = typedEdit(name, root, payload); } catch (const OpError& thrown) { error = thrown.what(); }
        setIdGenerator({});
        const auto got = outcome(raw, actual, error, clipboardState());
        const auto key = QString::fromLatin1(QTest::currentDataTag());
        if (writing()) {
            expectedRows().insert(key, got);
        } else {
            QVERIFY2(expectedRows().contains(key), qPrintable("no expected row " + key));
            const auto want = expectedRows().value(key).toObject();
            QVERIFY2(got == want, qPrintable(QString::fromUtf8(QJsonDocument(got).toJson(QJsonDocument::Compact)) + "\nwant: " +
                                             QString::fromUtf8(QJsonDocument(want).toJson(QJsonDocument::Compact))));
        }
        // A no-op returns a null root, so the model records no undo step.
        if (actual.root) { QVERIFY2(!(*actual.root == *root), "a no-op returned a root"); }
        // An unchanged clip keeps its box (D5), wherever it moved.
        if (actual.root) {
            QHash<QString, const nt::schema::TimelineClip*> before;
            for (const auto& box : root->clips) { before.insert(box->id, &box.get()); }
            for (const auto& box : actual.root->clips) {
                const auto* old = before.value(box->id);
                if (old && *old == box.get()) { QVERIFY2(old == &box.get(), qPrintable(box->id)); }
            }
        }
    }
    void benchmark_data() {
        QTest::addColumn<QString>("name");
        QTest::addColumn<QJsonObject>("payload");
        QTest::newRow("splitClipAtTime") << QStringLiteral("splitClipAtTime") << QJsonObject{{"clipId", "c500"}, {"atMs", 50500}};
        QTest::newRow("paste") << QStringLiteral("paste") << QJsonObject{{"atMs", 50250}, {"mode", "overwrite"}};
        QTest::newRow("deleteSelected") << QStringLiteral("deleteSelected") << QJsonObject{{"selectedIds", QJsonArray{"c500", "c501"}}};
    }
    // 100 runs of each typed edit on one document with 1000 clips. Each run starts from the same root.
    void benchmark() {
        if (!qEnvironmentVariableIsSet("NT_STRUCTURE_BENCH")) { QSKIP("Set NT_STRUCTURE_BENCH=1 to run the benchmark."); }
        QFETCH(QString, name);
        QFETCH(QJsonObject, payload);
        QJsonArray clips;
        QJsonArray tracks;
        for (int t = 0; t < 10; ++t) { tracks.append(QJsonObject{{"id", QStringLiteral("t%1").arg(t)}, {"type", "video"}, {"index", t}}); }
        for (int i = 0; i < 1000; ++i) {
            clips.append(QJsonObject{{"id", QStringLiteral("c%1").arg(i)}, {"trackId", QStringLiteral("t%1").arg(i % 10)},
                                     {"name", "clip"}, {"startMs", (i / 10) * 1000.0}, {"durationMs", 1000}, {"inPointMs", 500},
                                     {"outPointMs", 1500}, {"mediaType", "video"}, {"sourceType", "imported"},
                                     {"status", "generated"}, {"versions", QJsonArray()}});
        }
        const QJsonObject raw{{"id", "doc"}, {"clips", clips}, {"tracks", tracks}};
        clipboard::copyClipsToClipboard({clips[0].toObject()});
        const nt::app::Edit edit = nt::app::findEdit(name);
        const auto root = std::make_shared<const nt::schema::Document>(nt::app::parseAndNormalizeDocument(raw));
        std::vector<double> times;
        std::size_t newBoxes = 0;
        for (int i = 0; i < 100; ++i) {
            QElapsedTimer timer;
            timer.start();
            const auto next = edit(root, payload).root;
            times.push_back(double(timer.nsecsElapsed()) / 1e6);
            QVERIFY(next);
            QHash<const nt::schema::TimelineClip*, bool> old;
            for (const auto& box : root->clips) { old.insert(&box.get(), true); }
            for (const auto& box : next->clips) { newBoxes += !old.contains(&box.get()); }
        }
        std::sort(times.begin(), times.end());
        qInfo().noquote() << QStringLiteral("BENCH %1 typed p50=%2ms max=%3ms newClipBoxesPerStep=%4")
                                 .arg(name).arg(times[50], 0, 'f', 3).arg(times.back(), 0, 'f', 3).arg(double(newBoxes) / 100.0);
        clipboard::clearClipClipboard();
    }
    void cleanupTestCase() {
        if (!writing()) { return; }
        QFile file(expectedPath());
        QVERIFY(file.open(QIODevice::WriteOnly | QIODevice::Truncate));
        file.write(QJsonDocument(expectedRows()).toJson(QJsonDocument::Indented));
    }
};

QTEST_GUILESS_MAIN(TestStructureEdits)
#include "tst_structureedits.moc"
