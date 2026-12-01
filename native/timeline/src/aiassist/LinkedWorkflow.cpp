#include "aiassist/LinkedWorkflow.h"
#include "aiassist/AssistDocument.h"
#include "aiassist/JsonBoundary.h"
#include "aiassist/StoryEdits.h"
#include "edit/TypedEdits.h"
#include "edit/clipboard/RawDocument.h"
#include <QJsonArray>
#include <QHash>
#include <QSet>
#include <QUuid>
#include <algorithm>
#include <map>
#include <cmath>
namespace nt::aiassist {
namespace {
QString freshId() { return QUuid::createUuid().toString(QUuid::Id128); }
QJsonObject currentTake(const QJsonObject& line) {
    const auto selected = line.value("currentTakeId").toString();
    if (selected.isEmpty()) { return {}; }
    for (const auto& value : line.value("takes").toArray()) {
        const auto take = value.toObject();
        if (take.value("id").toString() == selected) { return take; }
    }
    return {};
}
QJsonArray captionWords(const QJsonObject& take) {
    QJsonArray result;
    for (const auto& value : take.value("words").toArray()) {
        const auto word = value.toObject();
        result.append(QJsonObject{{"word", word.value("word")}, {"startMs", word.value("startMs")}, {"endMs", word.value("endMs")}});
    }
    return result;
}
QJsonObject lineClip(const QString& scriptId, const QJsonObject& line, const QJsonObject& take,
                     const QHash<QString, QJsonObject>& cast, const QString& trackId, double start) {
    const auto speaker = cast.value(line.value("speakerId").toString());
    const auto voice = line.value("voiceOverride").isObject() ? line.value("voiceOverride").toObject() : speaker.value("voice").toObject();
    const auto text = line.value("text").toString();
    const auto duration = take.value("durationMs").toDouble();
    QJsonObject clip{{"id", freshId()}, {"trackId", trackId}, {"name", text.isEmpty() ? "Line" : text.left(40)},
        {"startMs", start}, {"durationMs", duration > 0 ? duration : 3000}, {"mediaType", "audio"},
        {"sourceType", "generated"}, {"bindingKind", "text-to-audio"}, {"status", "generated"},
        {"locked", false}, {"versions", QJsonArray{}}, {"currentAssetId", take.value("assetId")},
        {"prompt", text}, {"scriptId", scriptId}, {"scriptLineId", line.value("id")}};
    for (const auto& key : {"provider", "model", "voice"}) {
        if (voice.contains(key)) { clip.insert(key, voice.value(key)); }
    }
    if (speaker.contains("name")) { clip.insert("speaker", speaker.value("name")); }
    const auto words = captionWords(take);
    if (!words.isEmpty()) { clip.insert("caption", QJsonObject{{"words", words}}); }
    return clip;
}
// Union occupied intervals once, then locate each new line without rescanning every clip.
void occupy(std::map<double, double>& intervals, double start, double end) {
    auto it = intervals.lower_bound(start);
    if (it != intervals.begin()) {
        auto previous = std::prev(it);
        if (previous->second >= start) { it = previous; }
    }
    while (it != intervals.end() && it->first <= end) {
        start = std::min(start, it->first);
        end = std::max(end, it->second);
        it = intervals.erase(it);
    }
    intervals.emplace(start, end);
}
double firstFree(const std::map<double, double>& intervals, double start, double duration) {
    auto it = intervals.lower_bound(start);
    if (it != intervals.begin() && std::prev(it)->second > start) { it = std::prev(it); }
    while (it != intervals.end() && it->first < start + duration) {
        if (it->second > start) { start = it->second; }
        ++it;
    }
    return start;
}
}
QJsonObject reconcileScript(QJsonObject timeline, const QJsonObject& script) { return typed::viaTyped(timeline, typed::reconcileScript, script); }
QJsonObject syncStoryboardShot(QJsonObject timeline, const QJsonObject& payload) { return typed::viaTyped(timeline, typed::syncStoryboardShot, payload); }
}
namespace nt::aiassist::typed {

namespace {
using schema::TimelineClip;
// A line clip that follows a fresh take of its script line (the typed twin of `updateClip`).
TimelineClip updatedLineClip(TimelineClip clip, const TimelineClip& fresh, const QJsonObject& take) {
    clip = clip.withName(fresh.nameOr());
    clip.editCold([&](auto& cold) {
        cold.prompt = fresh.prompt();
        cold.speaker = fresh.speaker();
        cold.provider = fresh.provider();
        cold.model = fresh.model();
        cold.voice = fresh.voice();
    });
    for (const auto* key : {"name", "prompt", "speaker", "provider", "model", "voice"}) { schema::dropExtrasKey(clip.extras, QString::fromLatin1(key)); }
    const QString assetId = take.value("assetId").toString();
    if (clip.currentAssetIdOr() == assetId && clip.currentAssetId().has_value()) { return clip; }
    auto versions = clip.versions();
    QString versionId;
    for (const auto& candidate : versions) {
        if (candidate.assetIdOr() == assetId) { versionId = candidate.idOr(); break; }
    }
    if (versionId.isEmpty()) {
        versionId = freshId();
        schema::ClipVersion version;
        if (take.value("createdAt").isString()) {
            version = version.withCreatedAt(take.value("createdAt").toString()).withWorkflowUpdatedAt(take.value("createdAt").toString());
        } else {
            version.setOmitted(schema::ClipVersion::Field::CreatedAt, true);
            version.setOmitted(schema::ClipVersion::Field::WorkflowUpdatedAt, true);
        }
        version = version.withId(versionId)
                      .withJobId(QString()).withAssetId(assetId).withDependencyHash(QString()).withParamOverridesSnapshot(QJsonObject{})
                      .withStatus(schema::ClipVersionStatus::Success);
        version.durationMs = fresh.durationMsOr();
        version.source = schema::ClipVersionSource::Generated;
        versions = versions.push_back(std::move(version));
    }
    clip = clip.withVersions(std::move(versions)).withDurationMs(fresh.durationMsOr()).withStatus(schema::TimelineClipStatus::Generated);
    clip.editCold([&](auto& cold) {
        cold.currentAssetId = assetId;
        cold.activeTakeId = versionId;
        cold.caption = fresh.caption();
    });
    for (const auto* key : {"currentAssetId", "activeTakeId", "caption", "inPointMs", "outPointMs"}) { schema::dropExtrasKey(clip.extras, QString::fromLatin1(key)); }
    clip.inPointMs.reset();
    clip.outPointMs.reset();
    return clip;
}
}  // namespace
using app::EditResult;
using schema::Box;
using schema::TimelineClip;

EditResult reconcileScript(const schema::Root& root, const QJsonObject& script) {
    const auto scriptId = script.value("id").toString();
    if (scriptId.isEmpty()) { return {}; }
    const auto document = script.value("document").toObject();
    QHash<QString, QJsonObject> cast;
    for (const auto& value : document.value("cast").toArray()) { const auto speaker = value.toObject(); cast.insert(speaker.value("id").toString(), speaker); }
    QList<QJsonObject> lines;
    QHash<QString, QJsonObject> takes;
    for (const auto& section : document.value("sections").toArray()) {
        for (const auto& value : section.toObject().value("lines").toArray()) {
            const auto line = value.toObject();
            const auto take = currentTake(line);
            if (take.value("assetId").toString().isEmpty()) { continue; }
            lines.append(line);
            takes.insert(line.value("id").toString(), take);
        }
    }
    std::vector<Box<TimelineClip>> clips;
    QHash<QString, qsizetype> owned;
    QString trackId;
    for (const auto& box : root->clips) {
        const auto& clip = box.get();
        const auto lineId = clip.scriptLineIdOr();
        if (clip.scriptIdOr() == scriptId && !lineId.isEmpty()) {
            if (trackId.isEmpty()) { trackId = clip.trackIdOr(); }
            if (!takes.contains(lineId)) { continue; }
            owned.insert(lineId, static_cast<qsizetype>(clips.size()));
        }
        clips.push_back(box);
    }
    for (const auto& line : lines) {
        const auto id = line.value("id").toString();
        if (!owned.contains(id)) { continue; }
        const auto index = owned.value(id);
        const auto& clip = clips[static_cast<std::size_t>(index)].get();
        const auto fresh = lineClip(scriptId, line, takes.value(id), cast, clip.trackIdOr(), clip.startMsOr());
        const auto updated = updatedLineClip(clip, newClip(fresh), takes.value(id));
        if (!(updated == clip)) { clips[static_cast<std::size_t>(index)] = Box<TimelineClip>(updated); }
    }
    auto tracks = root->tracks;
    if (trackId.isEmpty() && !lines.isEmpty()) {
        trackId = freshId();
        tracks = tracks.push_back(newTrack({{"id", trackId}, {"name", "Voiceover"}, {"type", "audio"}, {"index", static_cast<int>(tracks.size())},
                                            {"visible", true}, {"locked", false}}));
    }
    std::map<double, double> occupied;
    for (const auto& box : clips) {
        const auto& clip = box.get();
        if (clip.trackIdOr() == trackId) { occupy(occupied, clip.startMsOr(), clip.startMsOr() + clip.durationMsOr()); }
    }
    double anchor = 0;
    for (const auto& line : lines) {
        const auto id = line.value("id").toString();
        double start, duration;
        if (owned.contains(id)) {
            const auto& clip = clips[static_cast<std::size_t>(owned.value(id))].get();
            start = clip.startMsOr();
            duration = clip.durationMsOr();
        } else {
            auto json = lineClip(scriptId, line, takes.value(id), cast, trackId, anchor);
            duration = json.value("durationMs").toDouble();
            start = firstFree(occupied, anchor, duration);
            json.insert("startMs", start);
            occupy(occupied, start, start + duration);
            clips.push_back(Box<TimelineClip>(newClip(json)));
        }
        anchor = start + duration + std::max(0.0, line.value("pauseAfterMs").toDouble());
    }
    return finish(root, root->withTracks(std::move(tracks)).withClips(schema::Rows<TimelineClip>(clips.begin(), clips.end())));
}

EditResult syncStoryboardShot(const schema::Root& root, const QJsonObject& payload) {
    const auto assetId = payload.value("assetId").toString();
    if (assetId.isEmpty()) { return {}; }
    QStringList boardIds;
    QSet<QString> seenBoards;
    for (const auto& box : root->clips) {
        const auto board = box->storyboardBoardIdOr();
        if (!board.isEmpty() && !seenBoards.contains(board)) { boardIds.append(board); seenBoards.insert(board); }
    }
    const auto boardId = resolveId(payload.value("boardId").toString(), boardIds);
    if (!boardId) { return {}; }
    QStringList shotIds;
    QSet<QString> seenShots;
    for (const auto& box : root->clips) {
        const auto& clip = box.get();
        const auto shot = clip.storyboardShotIdOr();
        if (clip.storyboardBoardIdOr() == *boardId && !shot.isEmpty() && !seenShots.contains(shot)) { shotIds.append(shot); seenShots.insert(shot); }
    }
    const auto shotId = resolveId(payload.value("shotId").toString(), shotIds);
    if (!shotId) { return {}; }
    nt::edit::DocIndex index(root);
    const auto locked = index.lockedTargetIds();
    const auto takeMs = payload.value("durationMs").toDouble();
    const bool knownDuration = payload.value("durationMs").isDouble() && std::isfinite(takeMs) && takeMs > 0;
    nt::edit::ClipChanges changes(index);
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        const auto& source = index.clipAt(i);
        const bool hasElement = source.storyboardElementId().has_value() || source.extras.contains(u"storyboardElementId");
        const auto element = source.storyboardElementIdOr();
        const auto media = source.mediaTypeOr();
        if (source.storyboardBoardIdOr() != *boardId || source.storyboardShotIdOr() != *shotId || !source.scriptLineIdOr().isEmpty() ||
            (media != u"video" && media != u"audio") || (hasElement && element != u"$source" && element != u"$source-audio") ||
            locked.count(source.idOr()) || source.lockedOr() || source.currentAssetIdOr() == assetId) { continue; }
        auto clip = source;
        QString activeTake;
        for (const auto& version : clip.cold().versions) {
            if (version.assetIdOr() == assetId) { activeTake = version.idOr(); break; }
        }
        clip.editCold([&](auto& cold) {
            cold.currentAssetId = assetId;
            if (activeTake.isNull()) { cold.activeTakeId.reset(); } else { cold.activeTakeId = activeTake; }
        });
        schema::dropExtrasKey(clip.extras, QStringLiteral("currentAssetId"));
        schema::dropExtrasKey(clip.extras, QStringLiteral("activeTakeId"));
        clip = clip.withStatus(schema::TimelineClipStatus::Generated);
        if (knownDuration) {
            const double rate = nt::edit::sourceRate(clip);
            const double span = clip.durationMsOr() * rate;
            const double inPoint = clip.inPointMsOr(0);
            if (inPoint + span > takeMs) {
                clip.editCold([](auto& cold) { cold.timeRemap.reset(); });
                schema::dropExtrasKey(clip.extras, QStringLiteral("timeRemap"));
                nt::edit::setClipOutPointMs(clip, takeMs);
                if (span <= takeMs) { nt::edit::setClipInPointMs(clip, takeMs - span); }
                else { nt::edit::setClipInPointMs(clip, 0); nt::edit::setClipDurationMs(clip, std::max(1.0, std::floor(takeMs / rate))); }
            }
        }
        changes.set(i, std::move(clip));
    }
    return {changes.commit(), {}};
}
}
