// The storyboard, transcript and assistant edits on the typed document
// (src/aiassist/StoryEdits.h). Each row runs one edit on one fixture document
// and compares the typed result with the JSON edit that it replaced.
#include "aiassist/AgentBridge.h"
#include "app/EditRegistry.h"
#include "aiassist/AssistDocument.h"
#include "aiassist/LinkedWorkflow.h"
#include "aiassist/ShotPlan.h"
#include "aiassist/StoryboardAssembly.h"
#include "aiassist/StoryEdits.h"
#include "aiassist/TranscriptBeats.h"
#include "edit/EditActions.h"
#include "edit/clipboard/RawDocument.h"
#include "model/DocumentEdit.h"
#include "remix/clip/RemixEdit.h"
#include "edit/sourceEdit/SourceEdit.h"
#include "scenedetect/SceneEditPlan.h"

#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QRegularExpression>
#include <QSet>
#include <QTest>

namespace nt::aiassist { QJsonObject assistantDraft(QJsonObject raw, const QJsonObject& payload); }

using namespace nt::aiassist;
using JsonFn = std::function<QJsonObject(QJsonObject, const QJsonObject&)>;
using TypedFn = std::function<nt::app::EditResult(const nt::schema::Root&, const QJsonObject&)>;

namespace {
const QString kHex = QStringLiteral("0123456789abcdef0123456789abcdef");

QJsonObject clip(const QString& id, const QString& track, double start, double duration, const QString& type = "audio") {
    return {{"id", id}, {"trackId", track}, {"name", id}, {"startMs", start}, {"durationMs", duration}, {"mediaType", type},
            {"sourceType", "imported"}, {"status", "generated"}, {"versions", QJsonArray()}};
}
QJsonObject with(QJsonObject o, std::initializer_list<std::pair<QString, QJsonValue>> fields) {
    for (const auto& [k, v] : fields) { o.insert(k, v); }
    return o;
}
QJsonObject words(std::initializer_list<std::tuple<const char*, double, double>> list) {
    QJsonArray array;
    for (const auto& [w, s, e] : list) { array.append(QJsonObject{{"word", w}, {"startMs", s}, {"endMs", e}}); }
    return {{"words", array}};
}
QJsonObject voice(QJsonObject o) { return with(o, {{"bindingKind", "text-to-audio"}, {"sourceType", "generated"}, {"prompt", "hello"}}); }

QJsonObject fixture() {
    QJsonArray clips{
        with(voice(clip("t1", "a1", 0, 2000)), {{"caption", words({{"hello", 0, 500}, {"um", 600, 800}, {"world", 900, 1500}})}, {"currentAssetId", "asset1"}}),
        voice(clip("t2", "a1", 2500, 1000)),
        with(voice(clip("t3", "a1", 4000, 1500)), {{"linkId", "L"}, {"caption", words({{"uh,", 0, 300}, {"fine", 400, 900}})}}),
        with(clip("tv", "v1", 4000, 1500, "video"), {{"linkId", "L"}, {"inPointMs", 0}, {"outPointMs", 1500}}),
        with(voice(clip("lk", "a1", 6000, 1000)), {{"locked", true}, {"caption", words({{"keep", 0, 400}})}}),
        with(clip(kHex, "a2", 8000, 1000), {{"caption", words({{"hex", 0, 500}})}}),
        with(clip("remap", "v1", 9500, 2000, "video"), {{"timeRemap", QJsonObject{{"keyframes", QJsonArray{
            QJsonObject{{"t", 0}, {"sourceMs", 0}}, QJsonObject{{"t", 1}, {"sourceMs", 4000}}}}}}}),
        clip("g", "v1", 12000, 3000, "group"),
        with(clip("gc", "v1", 12500, 1000, "video"), {{"parentId", "g"}, {"inPointMs", 0}, {"outPointMs", 1000}}),
        with(clip("onlocked", "frozen", 0, 1000, "video"), {{"caption", words({{"x", 0, 100}})}}),
        with(clip("gen", "v1", 16000, 1000, "video"), {{"sourceType", "generated"}, {"prompt", "old"}}),
        with(clip("sv", "v1", 17000, 2000, "video"), {{"storyboardBoardId", "bd"}, {"storyboardShotId", "sh1"}, {"linkId", "S"}, {"inPointMs", 0}, {"outPointMs", 2000},
            {"currentAssetId", "old"}, {"versions", QJsonArray{QJsonObject{{"id", "ver1"}, {"assetId", "new1"}, {"createdAt", "x"}, {"workflowUpdatedAt", "x"},
                {"jobId", ""}, {"dependencyHash", ""}, {"paramOverridesSnapshot", QJsonObject{}}, {"status", "success"}}}}}),
        with(clip("sa", "a2", 17000, 2000, "audio"), {{"storyboardBoardId", "bd"}, {"storyboardShotId", "sh1"}, {"linkId", "S"}, {"storyboardElementId", "$source-audio"},
            {"inPointMs", 500}, {"outPointMs", 2500}, {"timeRemap", QJsonObject{{"keyframes", QJsonArray{}}}}}),
        with(clip("sl", "a1", 20000, 1500, "audio"), {{"scriptId", "sc"}, {"scriptLineId", "l1"}, {"currentAssetId", "aOld"}, {"name", "Old"}}),
        with(clip("sx", "a1", 22000, 500, "audio"), {{"scriptId", "sc"}, {"scriptLineId", "gone"}}),
        with(clip("mx", "a2", 30000, 2000, "audio"), {{"currentAssetId", "ast1"}, {"activeTakeId", "tk1"}, {"versions", QJsonArray{QJsonObject{{"id", "tk1"}, {"assetId", "ast1"},
            {"createdAt", "x"}, {"workflowUpdatedAt", "x"}, {"jobId", ""}, {"dependencyHash", ""}, {"paramOverridesSnapshot", QJsonObject{}}, {"status", "success"}}}}}),
        clip("mn", "a2", 33000, 1000, "audio"),
        with(clip("mfast", "a1", 40000, 1000, "audio"), {{"currentAssetId", "ast2"}, {"speedMultiplier", 2}}),
        with(clip("mnoversion", "a1", 42000, 1000, "audio"), {{"currentAssetId", "ast3"}, {"inPointMs", 250}}),
        with(clip("mr", "a3", 0, 3000, "audio"), {{"currentAssetId", "newA"}, {"activeTakeId", "tkr"}, {"inPointMs", 0}, {"outPointMs", 3000},
            {"paramOverrides", QJsonObject{{"remix", QJsonObject{}}, {"keep", 1}}},
            {"versions", QJsonArray{QJsonObject{{"id", "tkr"}, {"assetId", "newA"}, {"createdAt", "x"}, {"workflowUpdatedAt", "x"}, {"jobId", ""}, {"dependencyHash", ""},
                {"paramOverridesSnapshot", QJsonObject{{"remix", QJsonObject{{"sourceAssetId", "ast1"}, {"sourceTakeId", "tk1"}, {"originalDurationMs", 2000}, {"originalInPointMs", 100}}}}}, {"status", "success"}}}}}),
        clip("mrn", "a3", 3500, 1000, "audio"),
        with(clip("sc1", "v1", 25000, 4000, "video"), {{"linkId", "C"}, {"inPointMs", 0}, {"outPointMs", 4000}}),
        with(clip("sc2", "a2", 25000, 4000, "audio"), {{"linkId", "C"}, {"inPointMs", 0}, {"outPointMs", 4000}}),
        with(clip("el", "v1", 23000, 500, "video"), {{"storyboardBoardId", "bd9"}, {"storyboardShotId", "shX"}, {"storyboardElementId", "e1"}}),
    };
    QJsonArray tracks;
    tracks.append(QJsonObject{{"id", "v1"}, {"type", "video"}, {"name", "V"}, {"index", 0}, {"visible", true}, {"locked", false}});
    tracks.append(QJsonObject{{"id", "a1"}, {"type", "audio"}, {"name", "Voiceover"}, {"index", 1}, {"visible", true}, {"locked", false}});
    tracks.append(QJsonObject{{"id", "a2"}, {"type", "audio"}, {"name", "Music"}, {"index", 2}, {"visible", true}, {"locked", false}});
    tracks.append(QJsonObject{{"id", "a3"}, {"type", "audio"}, {"name", "Remix"}, {"index", 4}, {"visible", true}, {"locked", false}});
    tracks.append(QJsonObject{{"id", "frozen"}, {"type", "video"}, {"name", "F"}, {"index", 3}, {"visible", true}, {"locked", true}});
    return {{"id", "doc"}, {"name", "doc"}, {"fps", 25}, {"clips", clips}, {"tracks", tracks}, {"markers", QJsonArray{QJsonObject{{"id", "m1"}, {"timeMs", 1000}, {"label", "x"}}}},
            {"setup", QJsonObject{{"stage", "review"}, {"brief", "b"}, {"beats", QJsonArray{
                QJsonObject{{"id", "b1"}, {"prompt", "one"}, {"duration_ms", 1000}, {"transition", "cut"}},
                QJsonObject{{"id", "b2"}, {"prompt", "two"}, {"duration_ms", 2000}}}}}}};
}

// The fixture as the typed document writes it back, for payloads that carry a document.
QJsonObject normalized(const QJsonObject& raw) { return nt::schema::Document::fromJson(raw).toJson(); }

// New ids are random. Name each id that the fixture does not hold by its first place in the text.
QJsonObject withStableIds(const QJsonObject& doc) {
    auto text = QString::fromUtf8(QJsonDocument(doc).toJson(QJsonDocument::Compact));
    static const QRegularExpression hex(QStringLiteral("[0-9a-f]{32}"));
    QHash<QString, QString> names;
    QString out;
    qsizetype last = 0;
    for (auto it = hex.globalMatch(text); it.hasNext();) {
        const auto m = it.next();
        out += text.mid(last, m.capturedStart() - last);
        const auto id = m.captured();
        if (id == kHex) { out += id; }
        else {
            if (!names.contains(id)) { names.insert(id, QStringLiteral("new-%1").arg(names.size())); }
            out += names.value(id);
        }
        last = m.capturedEnd();
    }
    out += text.mid(last);
    return QJsonDocument::fromJson(out.toUtf8()).object();
}


QString expectedPath() { return QStringLiteral(NT_FIXTURES_DIR "/story-edits-expected.json"); }
bool writing() { return qEnvironmentVariableIsSet("NT_WRITE_EXPECTED"); }

QJsonObject& expectedRows() {
    static QJsonObject rows = [] {
        QFile file(expectedPath());
        if (writing() || !file.open(QIODevice::ReadOnly)) { return QJsonObject(); }
        return QJsonDocument::fromJson(file.readAll()).object();
    }();
    return rows;
}

// One row: the error text, "unchanged" for a null root, or what the edit changed in the fixture:
// the top-level keys that differ, and the clips that differ by index.
QJsonObject outcome(const nt::schema::Root& before, const nt::app::EditResult& result, const QString& error) {
    if (!error.isEmpty()) { return {{"error", error}}; }
    if (!result.error.isEmpty()) { return {{"error", result.error}}; }
    if (!result.root) { return {{"unchanged", true}}; }
    const auto base = withStableIds(before->toJson());
    const auto now = withStableIds(result.root->toJson());
    if (now == base) { return {{"sameDoc", true}}; }
    QJsonObject changed;
    for (const auto& key : now.keys()) {
        if (key != u"clips" && now.value(key) != base.value(key)) { changed.insert(key, now.value(key)); }
    }
    QJsonArray removedKeys;
    for (const auto& key : base.keys()) { if (!now.contains(key)) { removedKeys.append(key); } }
    const auto oldClips = base.value("clips").toArray();
    const auto newClips = now.value("clips").toArray();
    QJsonObject clips;
    for (qsizetype i = 0; i < newClips.size(); ++i) {
        if (i >= oldClips.size() || newClips[i] != oldClips[i]) { clips.insert(QString::number(i), newClips[i]); }
    }
    return {{"keys", changed}, {"removedKeys", removedKeys}, {"count", newClips.size()}, {"clips", clips}};
}

nt::app::EditResult typedEdit(const QString& name, const nt::schema::Root& root, const QJsonObject& p) {
    if (name.startsWith(u"assistant.ui_timeline_set_clip_binding")) { return typed::setClipBinding(root, p); }
    if (name == u"assistant.ui_timeline_move_clip") { return typed::moveClip(root, p); }
    if (name == u"assistant.ui_timeline_delete_clip") { return typed::deleteClip(root, p); }
    if (name == u"assistant.ui_timeline_split_clip") { return typed::splitClip(root, p); }
    if (name.startsWith(u"plan:")) { return typed::assistantPlanning(name.mid(5), root, p); }
    if (name == u"commit") { return typed::commitBeatGeneration(root, p); }
    if (name == u"folded") { return typed::foldedCommand(root, p); }
    if (name == u"placeShot") { return typed::placeShot(root, p); }
    if (name == u"generateClip") { return typed::generateClip(root, p); }
    if (name == u"correct") { return typed::correctTranscript(root, p); }
    if (name == u"deleteRange") { return typed::deleteTranscriptRange(root, p); }
    if (name == u"fillers") { return typed::removeFillers(root, p); }
    if (name == u"transcription") { return typed::applyTranscription(root, p); }
    if (name == u"addBeat") { return typed::addBeat(root, p); }
    if (name == u"setBeatText") { return typed::setBeatText(root, p); }
    if (name == u"deleteBeat") { return typed::deleteBeat(root, p); }
    if (name == u"reorder") { return typed::reorderBeats(root, p); }
    if (name == u"beatTake") { return typed::applyBeatTake(root, p); }
    if (name == u"sceneCut") { return nt::shots::typed::cut(root, p); }
    if (name == u"sceneMarkers") { return nt::shots::typed::markers(root, p); }
    if (name == u"remix") { return nt::remix::typed::applyRemix(root, p); }
    if (name == u"revert") { return nt::remix::typed::revertRemix(root, p); }
    if (name == u"place") {
        nt::sourceedit::Placement placement;
        placement.asset = p.value("asset").toObject();
        placement.inMs = p.value("inMs").toDouble(); placement.outMs = p.value("outMs").toDouble();
        placement.videoTrackId = p.value("videoTrackId").toString(); placement.audioTrackId = p.value("audioTrackId").toString();
        placement.newVideoTrack = p.value("newVideoTrack").toBool(); placement.newAudioTrack = p.value("newAudioTrack").toBool();
        placement.startMs = p.value("startMs").toDouble(); placement.mode = p.value("mode").toString("overwrite"); placement.snapMs = p.value("snapMs").toDouble();
        placement.videoClipId = "pv"; placement.audioClipId = "pa";
        const auto placed = nt::sourceedit::placeSource(root, {}, placement);
        return {placed ? placed->root : nullptr, {}};
    }
    if (name == u"reconcile") { return typed::reconcileScript(root, p); }
    if (name == u"sync") { return typed::syncStoryboardShot(root, p); }
    if (name == u"link") { return typed::linkShot(root, p); }
    if (name == u"derived") { return typed::insertDerivedClip(root, p); }
    if (name == u"assemble") { return typed::assembleStoryboard(root, p); }
    if (name == u"insertGeneration") { return typed::insertGeneration(root, p); }
    if (name == u"insertImageVideo") { return typed::insertImageVideo(root, p); }
    return {};
}

}  // namespace

class TestStoryEdits : public QObject {
    Q_OBJECT
private:
    int m_changed = 0;
private slots:
    void cleanupTestCase() {
        qInfo("rows that change the document: %d", m_changed);
        QVERIFY(m_changed > 40);
        if (writing()) {
            QFile file(expectedPath());
            QVERIFY(file.open(QIODevice::WriteOnly | QIODevice::Truncate));
            file.write(QJsonDocument(expectedRows()).toJson(QJsonDocument::Indented));
        }
    }
    void parity_data() {
        QTest::addColumn<QString>("name");
        QTest::addColumn<QJsonObject>("payload");
        const auto row = [](const char* label, const char* name, QJsonObject payload) { QTest::newRow(label) << QString::fromLatin1(name) << payload; };
        // planning
        row("set setup stage", "plan:ui_timeline_set_setup", {{"stage", "look"}, {"brief", "new"}, {"format", "ad-15"}, {"voiceover", true}});
        row("set setup same", "plan:ui_timeline_set_setup", {{"stage", "review"}});
        row("set setup empty", "plan:ui_timeline_set_setup", {});
        row("set setup bad stage", "plan:ui_timeline_set_setup", {{"stage", "nope"}});
        row("set setup bad type", "plan:ui_timeline_set_setup", {{"brief", 5}});
        row("set setup bad voiceover", "plan:ui_timeline_set_setup", {{"voiceover", "x"}});
        row("plan beats", "plan:ui_timeline_plan_beats", {{"beats", QJsonArray{QJsonObject{{"prompt", " a "}, {"durationMs", 1500.4}, {"music", true}, {"transition", "fade"}}}}});
        row("plan beats source", "plan:ui_timeline_plan_beats", {{"beats", QJsonArray{QJsonObject{{"prompt", "a"}, {"durationMs", 1000}, {"source_clip_id", "t1"}}}}});
        row("plan beats missing source", "plan:ui_timeline_plan_beats", {{"beats", QJsonArray{QJsonObject{{"prompt", "a"}, {"durationMs", 1000}, {"source_clip_id", "zz"}}}}});
        row("plan beats empty", "plan:ui_timeline_plan_beats", {{"beats", QJsonArray{}}});
        row("plan beats bad", "plan:ui_timeline_plan_beats", {{"beats", QJsonArray{QJsonObject{{"prompt", " "}, {"durationMs", 1000}}}}});
        row("plan beats bad transition", "plan:ui_timeline_plan_beats", {{"beats", QJsonArray{QJsonObject{{"prompt", "a"}, {"durationMs", 1000}, {"transition", 1}}}}});
        row("update beat", "plan:ui_timeline_update_beat", {{"beat", "2"}, {"prompt", "x"}, {"durationMs", 2500.6}, {"voiceover", "v"}, {"music", true}});
        row("update beat by id", "plan:ui_timeline_update_beat", {{"beat", "b1"}, {"transition", QJsonValue::Null}});
        row("update beat transition", "plan:ui_timeline_update_beat", {{"beat", "b2"}, {"transition", "wipe"}});
        row("update beat bad duration", "plan:ui_timeline_update_beat", {{"beat", "b1"}, {"durationMs", -1}});
        row("update beat missing", "plan:ui_timeline_update_beat", {{"beat", "9"}, {"prompt", "x"}});
        row("update beat noop", "plan:ui_timeline_update_beat", {{"beat", "1"}});
        row("remove beat", "plan:ui_timeline_remove_beat", {{"beat", "1"}});
        row("remove beat id", "plan:ui_timeline_remove_beat", {{"beat", "b2"}});
        row("remove beat missing", "plan:ui_timeline_remove_beat", {{"beat", "zz"}});
        // replace the document
        const QJsonObject other{{"id", "doc"}, {"name", "other"}, {"clips", QJsonArray{}}, {"tracks", QJsonArray{}}};
        row("commit", "commit", {{"document", other}});
        row("commit other id", "commit", {{"document", with(other, {{"id", "x"}})}});
        row("commit same", "commit", {{"document", normalized(fixture())}});
        row("folded", "folded", {{"document", other}});
        row("folded same", "folded", {{"document", normalized(fixture())}});
        row("placeShot", "placeShot", {{"before", normalized(fixture())}, {"after", other}});
        row("placeShot stale", "placeShot", {{"before", other}, {"after", other}});
        // draft clips
        row("generate audio", "generateClip", {{"kind", "text-to-audio"}, {"prompt", "say hi"}, {"id", "n1"}, {"voice", "v"}});
        row("generate video track", "generateClip", {{"kind", "text-to-video"}, {"prompt", "fly"}, {"id", "n2"}, {"trackId", "v1"}, {"startMs", 100}, {"durationMs", 7000}, {"width", 640}});
        row("generate image overlay", "generateClip", {{"kind", "text-to-image"}, {"prompt", "pic"}, {"id", "n3"}, {"model", "m"}, {"aspectRatio", "1:1"}});
        row("generate locked track", "generateClip", {{"kind", "text-to-video"}, {"prompt", "p"}, {"id", "n4"}, {"trackId", "frozen"}});
        row("generate missing track", "generateClip", {{"kind", "text-to-video"}, {"prompt", "p"}, {"id", "n4"}, {"trackId", "zz"}});
        row("generate duplicate", "generateClip", {{"kind", "text-to-audio"}, {"prompt", "p"}, {"id", "t1"}});
        row("generate bad kind", "generateClip", {{"kind", "x"}, {"prompt", "p"}, {"id", "n"}});
        row("generate bad start", "generateClip", {{"kind", "text-to-audio"}, {"prompt", "p"}, {"id", "n"}, {"startMs", -1}});
        row("generate bad field", "generateClip", {{"kind", "text-to-audio"}, {"prompt", "p"}, {"id", "n"}, {"voice", 1}});
        row("generate music", "generateClip", {{"kind", "text-to-music"}, {"prompt", "calm piano"}, {"id", "n5"}});
        row("generate image to video asset", "generateClip", {{"kind", "image-to-video"}, {"prompt", "move"}, {"id", "n6"}, {"sourceAssetId", "img1"}, {"sourceId", "s6"}, {"startMs", 500}});
        row("generate image to image no source", "generateClip", {{"kind", "image-to-image"}, {"prompt", "p"}, {"id", "n7"}});
        row("generate image to video audio source", "generateClip", {{"kind", "image-to-video"}, {"prompt", "p"}, {"id", "n7"}, {"sourceClipId", "t1"}});
        row("generate image to video both sources", "generateClip", {{"kind", "image-to-video"}, {"prompt", "p"}, {"id", "n7"}, {"sourceClipId", "t1"}, {"sourceAssetId", "img1"}, {"sourceId", "s7"}});
        row("generate text source", "generateClip", {{"kind", "text-to-video"}, {"prompt", "p"}, {"id", "n7"}, {"sourceAssetId", "img1"}, {"sourceId", "s7"}});
        row("generate references", "generateClip", {{"kind", "text-to-video"}, {"prompt", "p"}, {"id", "n8"}, {"referenceImageIds", QJsonArray{"r1"}}, {"referenceEntityIds", QJsonArray{"e1"}}});
        row("generate image references", "generateClip", {{"kind", "text-to-image"}, {"prompt", "p"}, {"id", "n9"}, {"referenceImageIds", QJsonArray{"r1"}}});
        row("generate bad references", "generateClip", {{"kind", "text-to-video"}, {"prompt", "p"}, {"id", "n9"}, {"referenceImageIds", QJsonArray{""}}});
        // binding
        row("binding", "assistant.ui_timeline_set_clip_binding", {{"clipId", "gen"}, {"prompt", "new"}, {"width", 512}, {"strength", 0.5}, {"numInferenceSteps", 28.5}});
        row("binding same", "assistant.ui_timeline_set_clip_binding", {{"clipId", "gen"}, {"prompt", "old"}});
        row("binding imported", "assistant.ui_timeline_set_clip_binding", {{"clipId", "tv"}, {"prompt", "new"}});
        row("binding locked", "assistant.ui_timeline_set_clip_binding", {{"clipId", "lk"}, {"prompt", "new"}});
        row("binding bad", "assistant.ui_timeline_set_clip_binding", {{"clipId", "gen"}, {"prompt", 3}});
        row("binding missing", "assistant.ui_timeline_set_clip_binding", {{"clipId", "zz"}, {"prompt", "x"}});
        // clip edits
        row("move", "assistant.ui_timeline_move_clip", {{"clipId", "t2"}, {"startMs", 100}});
        row("move over", "assistant.ui_timeline_move_clip", {{"clipId", "t2"}, {"startMs", 1500}});
        row("move to track", "assistant.ui_timeline_move_clip", {{"clipId", "t2"}, {"trackId", "a2"}});
        row("move linked", "assistant.ui_timeline_move_clip", {{"clipId", "tv"}, {"startMs", 6200}});
        row("move negative", "assistant.ui_timeline_move_clip", {{"clipId", "t2"}, {"startMs", -50}});
        row("move same", "assistant.ui_timeline_move_clip", {{"clipId", "t2"}, {"startMs", 2500}});
        row("move locked", "assistant.ui_timeline_move_clip", {{"clipId", "lk"}, {"startMs", 100}});
        row("move group", "assistant.ui_timeline_move_clip", {{"clipId", "g"}, {"startMs", 100}});
        row("move to locked track", "assistant.ui_timeline_move_clip", {{"clipId", "t2"}, {"trackId", "frozen"}});
        row("move missing", "assistant.ui_timeline_move_clip", {{"clipId", "zz"}, {"startMs", 100}});
        row("delete", "assistant.ui_timeline_delete_clip", {{"clipId", "t2"}});
        row("delete linked", "assistant.ui_timeline_delete_clip", {{"clipId", "tv"}});
        row("delete locked", "assistant.ui_timeline_delete_clip", {{"clipId", "lk"}});
        row("delete group", "assistant.ui_timeline_delete_clip", {{"clipId", "g"}});
        row("delete missing", "assistant.ui_timeline_delete_clip", {{"clipId", "zz"}});
        row("split", "assistant.ui_timeline_split_clip", {{"clipId", "t1"}, {"atMs", 1000}});
        row("split linked", "assistant.ui_timeline_split_clip", {{"clipId", "tv"}, {"atMs", 4500}});
        row("split caption", "assistant.ui_timeline_split_clip", {{"clipId", "t3"}, {"atMs", 4400}});
        row("split outside", "assistant.ui_timeline_split_clip", {{"clipId", "t1"}, {"atMs", 9000}});
        row("split remap", "assistant.ui_timeline_split_clip", {{"clipId", "remap"}, {"atMs", 10000}});
        row("split locked", "assistant.ui_timeline_split_clip", {{"clipId", "lk"}, {"atMs", 6500}});
        row("split group", "assistant.ui_timeline_split_clip", {{"clipId", "g"}, {"atMs", 13000}});
        row("split bad time", "assistant.ui_timeline_split_clip", {{"clipId", "t1"}, {"atMs", "x"}});
        row("split missing", "assistant.ui_timeline_split_clip", {{"clipId", "zz"}, {"atMs", 100}});
        // transcript
        row("correct", "correct", {{"clipId", "t1"}, {"wordIndex", 1}, {"text", "uhm"}});
        row("correct short id", "correct", {{"clipId", "0123456789ab"}, {"wordIndex", 0}, {"text", "HEX"}});
        row("correct locked", "correct", {{"clipId", "lk"}, {"wordIndex", 0}, {"text", "x"}});
        row("correct locked track", "correct", {{"clipId", "onlocked"}, {"wordIndex", 0}, {"text", "x"}});
        row("correct linked locked", "correct", {{"clipId", "t3"}, {"wordIndex", 0}, {"text", "x"}});
        row("correct out of range", "correct", {{"clipId", "t1"}, {"wordIndex", 9}, {"text", "x"}});
        row("correct fraction", "correct", {{"clipId", "t1"}, {"wordIndex", 1.5}, {"text", "x"}});
        row("correct same", "correct", {{"clipId", "t1"}, {"wordIndex", 0}, {"text", "hello"}});
        row("correct no caption", "correct", {{"clipId", "t2"}, {"wordIndex", 0}, {"text", "x"}});
        row("delete range middle", "deleteRange", {{"startMs", 500}, {"endMs", 900}});
        row("delete range linked", "deleteRange", {{"startMs", 4200}, {"endMs", 4700}});
        row("delete range start", "deleteRange", {{"startMs", 0}, {"endMs", 700}});
        row("delete range whole clip", "deleteRange", {{"startMs", 2400}, {"endMs", 3600}});
        row("delete range remap", "deleteRange", {{"startMs", 10000}, {"endMs", 10500}});
        row("delete range group", "deleteRange", {{"startMs", 12200}, {"endMs", 12800}});
        row("delete range group inside", "deleteRange", {{"startMs", 11900}, {"endMs", 15100}});
        row("delete range locked word", "deleteRange", {{"startMs", 6100}, {"endMs", 6200}});
        row("delete range bad", "deleteRange", {{"startMs", 5}, {"endMs", 5}});
        row("delete range negative", "deleteRange", {{"startMs", -5}, {"endMs", 50}});
        row("delete range empty", "deleteRange", {{"startMs", 20000}, {"endMs", 21000}});
        row("delete range join fade", "deleteRange", {{"startMs", 8100}, {"endMs", 8300}, {"joinFadeMs", 5}, {"joinFadeTrackIds", QJsonArray{"a2"}}});
        row("delete range join fade other track", "deleteRange", {{"startMs", 8100}, {"endMs", 8300}, {"joinFadeMs", 5}, {"joinFadeTrackIds", QJsonArray{"a1"}}});
        row("delete range join fade refused", "deleteRange", {{"startMs", 6100}, {"endMs", 6200}, {"joinFadeMs", 5}, {"joinFadeTrackIds", QJsonArray{"a1"}}});
        row("fillers", "fillers", {});
        row("fillers measured join fade", "fillers", {{"ranges", QJsonArray{QJsonObject{{"startMs", 8100}, {"endMs", 8300}}}}, {"joinFadeMs", 5}, {"joinFadeTrackIds", QJsonArray{"a2"}}});
        row("transcription", "transcription", {{"clipId", "t2"}, {"words", QJsonArray{QJsonObject{{"word", "a"}, {"startMs", 0}, {"endMs", 10}}, QJsonObject{{"word", 5}, {"startMs", 0}, {"endMs", 10}}}}});
        row("transcription replace", "transcription", {{"clipId", "t1"}, {"words", QJsonArray{}}});
        row("transcription locked", "transcription", {{"clipId", "lk"}, {"words", QJsonArray{}}});
        row("transcription missing", "transcription", {{"clipId", "zz"}, {"words", QJsonArray{}}});
        // beats
        row("add beat", "addBeat", {{"id", "nb"}, {"text", "A new beat of speech"}, {"newTrackId", "nt"}});
        row("add beat provider", "addBeat", {{"id", "nb"}, {"text", ""}, {"provider", "p"}, {"model", "m"}, {"voice", "v"}});
        row("add beat duplicate", "addBeat", {{"id", "t1"}, {"text", "x"}});
        row("set beat text", "setBeatText", {{"clipId", "t1"}, {"text", "changed"}});
        row("set beat text fresh", "setBeatText", {{"clipId", "t2"}, {"text", "changed"}});
        row("set beat text locked", "setBeatText", {{"clipId", "lk"}, {"text", "changed"}});
        row("set beat text bad", "setBeatText", {{"clipId", "t1"}, {"text", 3}});
        row("set beat text missing", "setBeatText", {{"clipId", "zz"}, {"text", "x"}});
        row("delete beat", "deleteBeat", {{"clipIds", QJsonArray{"t2"}}});
        row("delete beat linked", "deleteBeat", {{"clipIds", QJsonArray{"t3"}}});
        row("delete beat locked", "deleteBeat", {{"clipIds", QJsonArray{"lk"}}});
        row("delete beat none", "deleteBeat", {{"clipIds", QJsonArray{"zz"}}});
        row("reflow", "reorder", {});
        row("reorder", "reorder", {{"orderedClipIds", QJsonArray{"t2", "t1"}}});
        row("reorder durations", "reorder", {{"previousDurations", QJsonObject{{"t1", 500}}}});
        row("reorder short id", "reorder", {{"orderedClipIds", QJsonArray{"zz"}}});
        row("beat take", "beatTake", {{"clipId", "t1"}, {"assetId", "a9"}, {"versionId", "v9"}, {"createdAt", "now"}, {"durationMs", 1200}, {"words", QJsonArray{QJsonObject{{"word", "w"}, {"startMs", 0}, {"endMs", 100}}}}});
        row("beat take snapshot", "beatTake", {{"clipId", "t1"}, {"assetId", "a9"}, {"versionId", "v9"}, {"promptSnapshot", "other"}});
        row("beat take snapshot ok", "beatTake", {{"clipId", "t1"}, {"assetId", "a9"}, {"versionId", "v9"}, {"promptSnapshot", "hello"}, {"durationMs", 5000}});
        row("beat take locked", "beatTake", {{"clipId", "lk"}, {"assetId", "a9"}, {"versionId", "v9"}});
        row("beat take missing", "beatTake", {{"clipId", "t1"}, {"assetId", ""}, {"versionId", "v9"}});
        row("beat take not voice", "beatTake", {{"clipId", "tv"}, {"assetId", "a9"}, {"versionId", "v9"}});
        // linked workflow
        const auto line = [](const char* id, const char* asset, double ms, double pause = 0) {
            return QJsonObject{{"id", id}, {"text", "Line text"}, {"speakerId", "s1"}, {"pauseAfterMs", pause}, {"currentTakeId", "tk"},
                {"takes", QJsonArray{QJsonObject{{"id", "tk"}, {"assetId", asset}, {"durationMs", ms}, {"createdAt", "c"},
                    {"words", QJsonArray{QJsonObject{{"word", "hi"}, {"startMs", 0}, {"endMs", 300}}}}}}}};
        };
        const auto script = [](QJsonArray lines) {
            return QJsonObject{{"id", "sc"}, {"document", QJsonObject{{"cast", QJsonArray{QJsonObject{{"id", "s1"}, {"name", "Ana"},
                {"voice", QJsonObject{{"provider", "p"}, {"model", "m"}, {"voice", "v"}}}}}}, {"sections", QJsonArray{QJsonObject{{"lines", lines}}}}}}};
        };
        row("reconcile update and add", "reconcile", script({line("l1", "A1", 2500), line("l2", "A2", 1000, 200)}));
        row("reconcile same asset", "reconcile", script({line("l1", "aOld", 1500)}));
        row("reconcile drops missing", "reconcile", script({line("l2", "A2", 1000)}));
        row("reconcile no lines", "reconcile", script({}));
        row("reconcile no id", "reconcile", with(script({line("l1", "A1", 1000)}), {{"id", ""}}));
        row("reconcile new script", "reconcile", with(script({line("n1", "N1", 1000), line("n2", "N2", 900)}), {{"id", "other"}}));
        row("sync known take", "sync", {{"boardId", "bd"}, {"shotId", "sh1"}, {"assetId", "new1"}, {"durationMs", 1500}});
        row("sync new asset", "sync", {{"boardId", "bd"}, {"shotId", "sh1"}, {"assetId", "nn"}, {"durationMs", 1800}});
        row("sync short take", "sync", {{"boardId", "bd"}, {"shotId", "sh1"}, {"assetId", "nn"}, {"durationMs", 900}});
        row("sync no duration", "sync", {{"boardId", "bd"}, {"shotId", "sh1"}, {"assetId", "nn"}});
        row("sync same asset", "sync", {{"boardId", "bd"}, {"shotId", "sh1"}, {"assetId", "old"}});
        row("sync bad board", "sync", {{"boardId", "zz"}, {"shotId", "sh1"}, {"assetId", "nn"}});
        row("sync element", "sync", {{"boardId", "bd9"}, {"shotId", "shX"}, {"assetId", "nn"}});
        row("sync no asset", "sync", {{"boardId", "bd"}, {"shotId", "sh1"}});
        row("link", "link", {{"clipId", "sv"}, {"boardId", "b2"}, {"shotId", "s2"}});
        row("link unlink", "link", {{"clipId", "sv"}, {"unlink", true}});
        row("link no board", "link", {{"clipId", "sv"}, {"shotId", "s2"}});
        row("link audio", "link", {{"clipId", "sa"}, {"boardId", "b2"}, {"shotId", "s2"}});
        row("link locked", "link", {{"clipId", "lk"}, {"boardId", "b2"}, {"shotId", "s2"}});
        row("link script clip", "link", {{"clipId", "sl"}, {"boardId", "b2"}, {"shotId", "s2"}});
        row("link missing", "link", {{"clipId", "zz"}, {"boardId", "b2"}, {"shotId", "s2"}});
        const auto sourceClip = [](const char* id) {
            for (const auto& value : normalized(fixture()).value("clips").toArray()) { if (value.toObject().value("id") == id) { return value.toObject(); } }
            return QJsonObject{};
        };
        row("derived", "derived", {{"source", sourceClip("sv")}, {"name", "Alt"}, {"shotId", "sh2"}});
        row("derived stale", "derived", {{"source", with(sourceClip("sv"), {{"startMs", 5}})}, {"name", "Alt"}, {"shotId", "sh2"}});
        row("derived locked", "derived", {{"source", sourceClip("lk")}, {"name", "Alt"}, {"shotId", "sh2"}});
        row("derived empty", "derived", {{"name", "Alt"}});
        const auto board = [](const char* id, const char* narration) {
            return QJsonObject{{"id", id}, {"document", QJsonObject{{"aspectRatio", "9:16"}, {"screenplay", QJsonObject{{"narration", narration}, {"music_prompt", "calm"}}},
                {"shots", QJsonArray{
                    QJsonObject{{"id", "s1"}, {"index", 0}, {"slug", "One"}, {"duration_seconds", 3}, {"clip", QJsonObject{{"asset_id", "c1"}, {"duration", 5}}}},
                    QJsonObject{{"id", "s2"}, {"index", 1}, {"duration_seconds", 2}, {"keyframe", QJsonObject{{"asset_id", "k1"}}}},
                    QJsonObject{{"id", "s3"}, {"index", 2}}}}}}};
        };
        row("assemble", "assemble", {{"board", board("bd2", "Tell it")}});
        row("assemble owned", "assemble", {{"board", board("bd", "")}});
        row("assemble no id", "assemble", {{"board", board("", "")}});
        row("assemble layers", "assemble", {{"board", board("bd9", "")}});
        row("assemble linked", "assemble", {{"board", with(board("bd3", ""), {{"document", QJsonObject{{"screenplay", QJsonObject{{"script_id", "sc"}}},
            {"shots", QJsonArray{QJsonObject{{"id", "s1"}, {"index", 0}, {"clip", QJsonObject{{"asset_id", "c1"}, {"duration", 5}}}, {"script_line_ids", QJsonArray{"l1"}}}}}}}})},
            {"script", script({line("l1", "A1", 2500, 100)})}});
        row("assemble script mismatch", "assemble", {{"board", with(board("bd3", ""), {{"document", QJsonObject{{"screenplay", QJsonObject{{"script_id", "other"}}}}}})}, {"script", script({})}});
        // source placement
        const auto vasset = QJsonObject{{"id", "as1"}, {"name", "Clip"}, {"content_type", "video/mp4"}, {"duration", 6}};
        const auto aasset = QJsonObject{{"id", "as2"}, {"name", "Song"}, {"content_type", "audio/mpeg"}, {"duration", 6}};
        const auto iasset = QJsonObject{{"id", "as3"}, {"name", "Still"}, {"content_type", "image/png"}};
        const auto place = [&](QJsonObject asset, QJsonObject fields) {
            QJsonObject p{{"asset", asset}, {"inMs", 500}, {"outMs", 2500}, {"startMs", 24000}, {"snapMs", 0}, {"mode", "overwrite"},
                          {"videoTrackId", ""}, {"audioTrackId", ""}, {"newVideoTrack", false}, {"newAudioTrack", false}};
            for (auto it = fields.begin(); it != fields.end(); ++it) { p.insert(it.key(), it.value()); }
            return p;
        };
        row("place video and audio", "place", place(vasset, {{"videoTrackId", "v1"}, {"audioTrackId", "a2"}}));
        row("place video new tracks", "place", place(vasset, {{"newVideoTrack", true}, {"newAudioTrack", true}}));
        row("place video only", "place", place(vasset, {{"videoTrackId", "v1"}}));
        row("place audio", "place", place(aasset, {{"audioTrackId", "a2"}, {"startMs", 40000}}));
        row("place image", "place", place(iasset, {{"videoTrackId", "v1"}}));
        row("place append", "place", place(vasset, {{"videoTrackId", "v1"}, {"audioTrackId", "a2"}, {"mode", "append"}}));
        row("place insert", "place", place(vasset, {{"videoTrackId", "v1"}, {"mode", "insert"}, {"startMs", 1000}}));
        row("place overwrite over", "place", place(vasset, {{"videoTrackId", "v1"}, {"mode", "overwrite"}, {"startMs", 3000}}));
        row("place overlap", "place", place(vasset, {{"videoTrackId", "v1"}, {"mode", "overlap"}, {"startMs", 3000}}));
        row("place snapped", "place", place(vasset, {{"videoTrackId", "v1"}, {"snapMs", 400}, {"startMs", 5200}}));
        row("place locked track", "place", place(vasset, {{"videoTrackId", "frozen"}}));
        row("place wrong track type", "place", place(vasset, {{"videoTrackId", "a1"}}));
        row("place missing track", "place", place(vasset, {{"videoTrackId", "zz"}}));
        row("place empty range", "place", place(vasset, {{"videoTrackId", "v1"}, {"outMs", 500}}));
        row("place bad mode", "place", place(vasset, {{"videoTrackId", "v1"}, {"mode", "swap"}}));
        row("place audio on video", "place", place(aasset, {{"videoTrackId", "v1"}}));
        // scene edit
        const auto cuts = [](const char* id, double start, double duration, QJsonArray at, double in = 0) {
            return QJsonObject{{"clips", QJsonArray{QJsonObject{{"id", id}, {"startMs", start}, {"durationMs", duration}, {"inPointMs", in}, {"atMs", at}}}}};
        };
        row("scene cut linked", "sceneCut", cuts("sc1", 25000, 4000, {26000, 27500}));
        row("scene cut one", "sceneCut", cuts("sc2", 25000, 4000, {26000}));
        row("scene cut unsorted", "sceneCut", cuts("sc1", 25000, 4000, {27500, 26000, 26000, 24000, 29000}));
        row("scene cut moved", "sceneCut", cuts("sc1", 25100, 4000, {26000}));
        row("scene cut trimmed", "sceneCut", cuts("sc1", 25000, 4000, {26000}, 50));
        row("scene cut no times", "sceneCut", cuts("sc1", 25000, 4000, {}));
        row("scene cut locked", "sceneCut", cuts("lk", 6000, 1000, {6500}));
        row("scene cut locked track", "sceneCut", cuts("onlocked", 0, 1000, {500}));
        row("scene cut remap", "sceneCut", cuts("remap", 9500, 2000, {10500}));
        row("scene cut missing", "sceneCut", cuts("zz", 0, 1000, {500}));
        row("scene cut two clips", "sceneCut", {{"clips", QJsonArray{cuts("sc1", 25000, 4000, {26000}).value("clips").toArray().at(0), cuts("gen", 16000, 1000, {16400}).value("clips").toArray().at(0)}}});
        row("scene markers", "sceneMarkers", {{"timesMs", QJsonArray{500, 1010, 3000, -5, 3000}}});
        row("scene markers none", "sceneMarkers", {{"timesMs", QJsonArray{1000}}});
        row("scene markers empty", "sceneMarkers", {{"timesMs", QJsonArray{}}});
        // remix
        const auto remix = [](const char* clipId, double ms) {
            return QJsonObject{{"clipId", clipId}, {"assetId", "new"}, {"takeId", "tkn"}, {"createdAt", "c"}, {"durationMs", ms}, {"sourceDurationMs", 2000},
                               {"remix", QJsonObject{{"targetMs", ms}}}};
        };
        row("remix longer", "remix", remix("mx", 2500));
        row("remix shorter", "remix", remix("mx", 1500));
        row("remix no room", "remix", remix("mx", 4000));
        row("remix no baseline", "remix", remix("mnoversion", 900));
        row("remix of remix", "remix", remix("mr", 2200));
        row("remix speed", "remix", remix("mfast", 900));
        row("remix locked", "remix", remix("lk", 900));
        row("remix video", "remix", remix("tv", 900));
        row("remix no asset", "remix", remix("t2", 900));
        row("remix missing", "remix", remix("zz", 900));
        row("remix known take", "remix", with(remix("mx", 900), {{"takeId", "tk1"}}));
        row("remix bad duration", "remix", remix("mx", 0));
        row("revert", "revert", {{"clipId", "mr"}});
        row("revert not remix", "revert", {{"clipId", "mx"}});
        row("revert missing", "revert", {{"clipId", "zz"}});
        // generation inserts
        row("insert generation", "insertGeneration", with(clip("g1", "", 0, 1000, "video"), {{"sourceType", "generated"}}));
        row("insert generation audio", "insertGeneration", clip("g2", "", 0, 1000, "audio"));
        row("insert generation image", "insertGeneration", clip("g3", "", 0, 1000, "image"));
        row("insert generation new type", "insertGeneration", clip("g4", "", 0, 1000, "text"));
        row("insert image video above", "insertImageVideo", {{"sourceTrackId", "a1"}, {"clip", clip("g5", "", 20000, 1000, "video")}});
        row("insert image video occupied", "insertImageVideo", {{"sourceTrackId", "a1"}, {"clip", clip("g5", "", 0, 1000, "video")}});
        row("insert image video top", "insertImageVideo", {{"sourceTrackId", "v1"}, {"clip", clip("g5", "", 0, 1000, "video")}});
        row("insert image video unknown", "insertImageVideo", {{"clip", clip("g5", "", 0, 1000, "video")}});
        row("insert image video locked above", "insertImageVideo", {{"sourceTrackId", "frozen"}, {"clip", clip("g5", "", 20000, 1000, "video")}});
    }

    void wordCutFindsTheWordsBesideTheRange() {
        const auto doc = nt::app::parseAndNormalizeDocument(fixture());
        const auto span = [](const std::optional<nt::transcript::Span>& value) {
            return value ? QStringLiteral("%1-%2").arg(value->startMs).arg(value->endMs) : QStringLiteral("none");
        };
        const auto um = typed::wordCut(doc, 600, 800);
        if (!um) { QFAIL("no cut for \"um\""); }
        QCOMPARE(um->text, QString("um"));
        QCOMPARE(um->clipIds, QStringList{"t1"});
        QCOMPARE(span(um->before), QString("0-500"));
        QCOMPARE(span(um->after), QString("900-1500"));
        QCOMPARE(um->clipSpan.startMs, 0.0);
        QCOMPARE(um->clipSpan.endMs, 2000.0);
        // "uh," opens t3: no word of t3 comes before it.
        const auto opening = typed::wordCut(doc, 3900, 4350);
        if (!opening) { QFAIL("no cut for \"uh,\""); }
        QCOMPARE(opening->text, QString("uh,"));
        QCOMPARE(opening->clipIds, QStringList{"t3"});
        QCOMPARE(span(opening->before), QString("none"));
        QCOMPARE(span(opening->after), QString("4400-4900"));
        QCOMPARE(opening->clipSpan.startMs, 4000.0);
        QCOMPARE(opening->clipSpan.endMs, 5500.0);
        // A range over two clips removes words of both, and the neighbours are the outer ones.
        const auto across = typed::wordCut(doc, 1000, 4350);
        if (!across) { QFAIL("no cut across t1 and t3"); }
        QCOMPARE(across->text, QString("world uh,"));
        QCOMPARE(across->clipIds, QStringList({"t1", "t3"}));
        QCOMPARE(span(across->before), QString("600-800"));
        QCOMPARE(span(across->after), QString("4400-4900"));
        QCOMPARE(across->clipSpan.startMs, 0.0);
        QCOMPARE(across->clipSpan.endMs, 5500.0);
        QVERIFY(!typed::wordCut(doc, 2500, 3000));
        QVERIFY(!typed::wordCut(doc, 800, 600));
    }

    void parity() {
        QFETCH(QString, name);
        QFETCH(QJsonObject, payload);
        const auto root = std::make_shared<const nt::schema::Document>(nt::app::parseAndNormalizeDocument(fixture()));
        QString error;
        nt::app::EditResult actual;
        try { actual = typedEdit(name, root, payload); } catch (const nt::edit::OpError& e) { error = e.what(); }
        const auto key = QString::fromLatin1(QTest::currentDataTag());
        const auto got = outcome(root, actual, error);
        if (got.contains("sameDoc")) { QFAIL("a no-op returned a root"); }
        if (writing()) {
            QVERIFY2(!expectedRows().contains(key), qPrintable("duplicate row " + key));
            expectedRows().insert(key, got);
        } else {
            QVERIFY2(expectedRows().contains(key), qPrintable("no expected row " + key));
            const auto want = expectedRows().value(key).toObject();
            QVERIFY2(got == want, qPrintable(QString::fromUtf8(QJsonDocument(got).toJson(QJsonDocument::Compact)) + "\nwant: " +
                                             QString::fromUtf8(QJsonDocument(want).toJson(QJsonDocument::Compact))));
        }
        if (actual.root) { ++m_changed; }
    }
};

QTEST_APPLESS_MAIN(TestStoryEdits)
#include "tst_storyedits.moc"
