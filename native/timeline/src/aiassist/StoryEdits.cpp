#include "aiassist/StoryEdits.h"

#include "aiassist/AgentBridge.h"
#include "aiassist/AssistDocument.h"
#include "edit/ClipOps.h"
#include "edit/StructureEdits.h"
#include "edit/TimingEdits.h"
#include "edit/TypedEdits.h"

#include <QJsonArray>
#include <QUuid>

#include <algorithm>
#include <cmath>

namespace nt::aiassist::typed {

using app::EditResult;
using schema::TimelineClip;

schema::TimelineClip newClip(const QJsonObject& fields) {
    // Normalized as a load does it: one clip in a one-clip document.
    const auto doc = app::normalizeDocument(schema::Document::fromJson(QJsonObject{{"clips", QJsonArray{fields}}}));  // json-boundary: the authored clip fields
    return doc.clips[0].get();
}

schema::Box<schema::TimelineTrack> newTrack(const QJsonObject& fields) {
    return schema::Box<schema::TimelineTrack>(schema::TimelineTrack::fromJson(fields));  // json-boundary: the authored track fields
}

QStringList clipIds(const schema::Document& doc) {
    QStringList ids;
    for (const auto& box : doc.clips) { ids.append(box->idOr()); }
    return ids;
}

EditResult finish(const schema::Root& root, schema::Document next) {
    if (root && next == *root) { return {}; }
    return {std::make_shared<const schema::Document>(std::move(next)), {}};
}

schema::Root replacementRoot(const schema::Root& root, const QJsonObject& document) {
    const auto fresh = std::make_shared<const schema::Document>(app::parseAndNormalizeDocument(document));
    return root ? app::reconcile(root, fresh) : fresh;
}

namespace {
using schema::Box;

// The `id` key of the document as the JSON form held it.
QJsonValue documentIdValue(const schema::Document& doc) {
    return doc.has(schema::Document::Field::Id) ? QJsonValue(doc.id()) : doc.extras.value(u"id");
}

EditResult replaced(const schema::Root& root, const QJsonObject& document) {
    const auto next = replacementRoot(root, document);
    if (next == root) { return {}; }
    return {next, {}};
}


schema::Document withTracksAndClips(const schema::Document& doc, schema::Rows<schema::TimelineTrack> tracks,
                                    schema::Rows<TimelineClip> clips) {
    return doc.withTracks(std::move(tracks)).withClips(std::move(clips));
}

bool finiteNumber(const QJsonValue& v) { return v.isDouble() && std::isfinite(v.toDouble()); }

// ── Planning (AgentBridge.cpp assistantPlanningEdit) ──

using schema::TimelineBeat;
using schema::TimelineSetup;

std::optional<TimelineSetup> planSetup(const QString& name, TimelineSetup setup, const QStringList& ids, const QJsonObject& payload) {
    if (!setup.has(TimelineSetup::Field::Stage)) { setup = setup.withStage(schema::TimelineSetupStage::Idea); }
    if (!setup.has(TimelineSetup::Field::Brief)) { setup = setup.withBrief(QString()); }
    if (name == u"ui_timeline_set_setup") {
        for (const auto* field : {"stage", "brief", "format"}) {
            if (payload.contains(field) && !payload.value(field).isString()) { return std::nullopt; }
        }
        if (payload.contains("voiceover") && !payload.value("voiceover").isBool()) { return std::nullopt; }
        if (payload.contains("stage")) {
            const auto stage = schema::fromJsonString_TimelineSetupStage(payload.value("stage").toString());
            if (!stage) { return std::nullopt; }
            setup = setup.withStage(*stage);
        }
        if (payload.contains("brief")) { setup = setup.withBrief(payload.value("brief").toString()); }
        if (payload.contains("format")) { setup.format = payload.value("format").toString(); }
        if (payload.contains("voiceover")) { setup.voiceover = payload.value("voiceover").toBool(); }
    } else if (name == u"ui_timeline_plan_beats") {
        const auto input = payload.value("beats").toArray();
        if (input.isEmpty()) { return std::nullopt; }
        schema::List<TimelineBeat> beats;
        for (const auto& value : input) {
            if (!value.isObject()) { return std::nullopt; }
            const auto authored = value.toObject();
            for (const auto* field : {"transition", "voiceover"}) {
                if (authored.contains(field) && !authored.value(field).isString()) { return std::nullopt; }
            }
            if (authored.contains("music") && !authored.value("music").isBool()) { return std::nullopt; }
            const auto duration = authored.value("durationMs");
            if (authored.value("prompt").toString().trimmed().isEmpty() || !duration.isDouble() ||
                !std::isfinite(duration.toDouble()) || duration.toDouble() <= 0) { return std::nullopt; }
            TimelineBeat beat = TimelineBeat().withId(nt::edit::newId()).withPrompt(authored.value("prompt").toString().trimmed())
                                    .withDurationMs(std::max(1.0, std::round(duration.toDouble())));
            if (authored.contains("production")) {
                const auto validated = assistantValidateProduction(authored.value("production"));
                if (validated.contains("error")) { return std::nullopt; }
                beat.production = Box<schema::Production>(schema::Production::fromJson(validated.value("value").toObject()));  // json-boundary: the authored production
            }
            if (authored.contains("transition")) { beat.transition = authored.value("transition").toString(); }
            if (authored.contains("voiceover")) { beat.voiceover = authored.value("voiceover").toString(); }
            if (authored.contains("music")) { beat.music = authored.value("music").toBool(); }
            if (authored.contains("source_clip_id")) {
                const auto resolved = resolveId(authored.value("source_clip_id").toString(), ids);
                if (!resolved) { return std::nullopt; }
                beat.source_clip_id = *resolved;
            }
            beats = beats.push_back(std::move(beat));
        }
        setup.beats = std::move(beats);
        setup = setup.withStage(schema::TimelineSetupStage::Review);
    } else if (name == u"ui_timeline_update_beat" || name == u"ui_timeline_remove_beat") {
        auto beats = setup.beats.value_or(schema::List<TimelineBeat>{});
        const auto target = payload.value("beat").toString();
        std::optional<std::size_t> index;
        bool number = false;
        const int position = target.toInt(&number);
        if (number && position > 0 && static_cast<std::size_t>(position) <= beats.size()) {
            index = static_cast<std::size_t>(position - 1);
        } else {
            QStringList beatIds;
            for (const auto& beat : beats) { beatIds.append(beat.id); }
            if (const auto resolved = resolveId(target, beatIds)) {
                for (std::size_t i = 0; i < beats.size(); ++i) {
                    if (beats[i].id == *resolved) { index = i; break; }
                }
            }
        }
        if (!index) { return std::nullopt; }
        if (name == u"ui_timeline_remove_beat") {
            beats = beats.erase(*index);
        } else {
            auto beat = beats[*index];
            if (payload.contains("prompt")) { beat = beat.withPrompt(payload.value("prompt").toString()); }
            if (payload.contains("voiceover")) { beat.voiceover = payload.value("voiceover").toString(); }
            if (payload.contains("music")) { beat.music = payload.value("music").toBool(); }
            if (payload.contains("durationMs")) {
                const double duration = payload.value("durationMs").toDouble();
                if (!std::isfinite(duration) || duration <= 0) { return std::nullopt; }
                beat = beat.withDurationMs(std::max(1.0, std::round(duration)));
            }
            if (payload.contains("transition")) {
                if (payload.value("transition").isNull()) { beat.transition.reset(); }
                else { beat.transition = payload.value("transition").toString(); }
            }
            beats = beats.set(*index, std::move(beat));
        }
        setup.beats = std::move(beats);
    } else {
        return std::nullopt;
    }
    return setup;
}

schema::Document withSetup(const schema::Document& doc, TimelineSetup setup) {
    auto next = doc;
    next.editCold([&](auto& cold) { cold.setup = Box<TimelineSetup>(std::move(setup)); });
    schema::dropExtrasKey(next.extras, QStringLiteral("setup"));
    return next;
}
}  // namespace

EditResult assistantPlanning(const QString& name, const schema::Root& root, const QJsonObject& payload) {
    const TimelineSetup current = root->setup() ? root->setup()->get() : TimelineSetup{};
    auto setup = planSetup(name, current, clipIds(*root), payload);
    if (!setup) { return {}; }
    return finish(root, withSetup(*root, std::move(*setup)));
}

EditResult commitBeatGeneration(const schema::Root& root, const QJsonObject& payload) {
    const auto document = payload.value("document").toObject();
    if (document.value("id") != documentIdValue(*root)) { return {}; }
    return replaced(root, document);
}

EditResult foldedCommand(const schema::Root& root, const QJsonObject& payload) {
    return replaced(root, payload.value("document").toObject());
}

EditResult placeShot(const schema::Root& root, const QJsonObject& payload) {
    // A typed compare of the observed document with the current one.
    if (!(*root == app::parseAndNormalizeDocument(payload.value("before").toObject()))) { return {}; }
    return replaced(root, payload.value("after").toObject());
}

namespace {
// True for an array of nonempty strings.
bool idArray(const QJsonValue& value) {
    if (!value.isArray()) { return false; }
    const auto items = value.toArray();
    return std::all_of(items.begin(), items.end(), [](const QJsonValue& item) { return !item.toString().isEmpty(); });
}
}  // namespace

EditResult generateClip(const schema::Root& root, const QJsonObject& payload) {
    const auto kind = payload.value("kind").toString();
    const auto media = kind == "text-to-audio" || kind == "text-to-music"   ? QStringLiteral("audio")
                       : kind == "text-to-image" || kind == "image-to-image" ? QStringLiteral("image")
                       : kind == "text-to-video" || kind == "image-to-video" ? QStringLiteral("video") : QString{};
    const bool fromImage = kind == "image-to-image" || kind == "image-to-video";
    const auto trackType = media == "audio" ? QStringLiteral("audio") : QStringLiteral("video");
    const auto id = payload.value("id").toString();
    if (media.isEmpty() || !payload.value("prompt").isString() || id.isEmpty()) { return {}; }
    for (const auto* field : {"provider", "model", "voice", "aspectRatio", "resolution", "sourceClipId", "sourceAssetId", "sourceId"}) {
        if (payload.contains(field) && !payload.value(field).isString()) { return {}; }
    }
    for (const auto* field : {"startMs", "durationMs", "width", "height"}) {
        if (payload.contains(field) && (!finiteNumber(payload.value(field)) ||
            (QString(field) == "startMs" ? payload.value(field).toDouble() < 0 : payload.value(field).toDouble() <= 0))) { return {}; }
    }
    // Only a text-to-video draft takes reference images and entities.
    for (const auto* field : {"referenceImageIds", "referenceEntityIds"}) {
        if (payload.contains(field) && (kind != "text-to-video" || !idArray(payload.value(field)))) { return {}; }
    }
    // The source image of an image-to-* draft: an image clip of the document, or an image asset
    // that goes in as its own clip `sourceId`.
    const auto sourceClipId = payload.value("sourceClipId").toString();
    const auto sourceAssetId = payload.value("sourceAssetId").toString();
    const auto sourceId = payload.value("sourceId").toString();
    if (fromImage == (sourceClipId.isEmpty() && sourceAssetId.isEmpty()) || (!sourceClipId.isEmpty() && !sourceAssetId.isEmpty())) { return {}; }
    if (!sourceAssetId.isEmpty() && (sourceId.isEmpty() || sourceId == id)) { return {}; }
    if (!sourceClipId.isEmpty()) {
        const auto source = std::find_if(root->clips.begin(), root->clips.end(), [&](const auto& box) { return box->idOr() == sourceClipId; });
        if (source == root->clips.end() || (*source)->mediaTypeOr() != u"image") { return {}; }
    }
    const double duration = payload.value("durationMs").toDouble(kind == "text-to-music" ? 30000 : media == "audio" ? 3000 : 5000);
    if (!std::isfinite(duration) || duration <= 0) { return {}; }
    auto tracks = root->tracks;
    QString trackId = payload.value("trackId").toString();
    bool foundType = false, found = false;
    for (const auto& box : tracks) {
        const auto& track = box.get();
        if (!trackId.isEmpty() && track.idOr() != trackId) { continue; }
        if (track.typeOr() != trackType && !(media == "image" && track.typeOr() == u"overlay")) { continue; }
        // A draft on a hidden track would not show: the default skips them.
        if (trackId.isEmpty() && !track.visibleOr(true)) { continue; }
        foundType = true;
        if (!track.lockedOr()) { trackId = track.idOr(); found = true; break; }
    }
    if (!found) {
        if (!trackId.isEmpty() || foundType) { return {}; }
        trackId = nt::edit::newId();
        tracks = tracks.push_back(newTrack({{"id", trackId}, {"type", trackType}, {"name", trackType == "audio" ? "Audio" : "Video"},
                                            {"index", static_cast<int>(tracks.size())}, {"visible", true}, {"locked", false}}));
    }
    double start = 0;
    for (const auto& box : root->clips) {
        const auto& clip = box.get();
        if (clip.idOr() == id || (!sourceAssetId.isEmpty() && clip.idOr() == sourceId)) { return {}; }
        if (clip.trackIdOr() == trackId) { start = std::max(start, clip.startMsOr() + clip.durationMsOr()); }
    }
    start = payload.value("startMs").toDouble(start);
    if (!std::isfinite(start) || start < 0) { return {}; }
    QJsonObject clip{{"id", id}, {"trackId", trackId}, {"name", payload.value("prompt").toString().left(40)},
                     {"mediaType", media}, {"sourceType", "generated"}, {"bindingKind", kind}, {"prompt", payload.value("prompt")},
                     {"startMs", start}, {"durationMs", duration}, {"status", "draft"}, {"locked", false}, {"versions", QJsonArray{}}};
    for (const auto* field : {"provider", "model", "voice", "width", "height", "aspectRatio", "resolution", "referenceImageIds", "referenceEntityIds"}) {
        if (payload.contains(field)) { clip.insert(field, payload.value(field)); }
    }
    // New music is Music, so Match loudness and ducking know it at once.
    if (kind == "text-to-music") { clip.insert("audioRole", "music"); }
    auto clips = root->clips;
    if (!sourceClipId.isEmpty()) { clip.insert("sourceClipId", sourceClipId); }
    if (!sourceAssetId.isEmpty()) {
        // The source image keeps its own hidden track, so the draft shows on top of nothing. A
        // free hidden "Sources" track is used again.
        const auto free = [&](const QString& candidate) {
            return std::none_of(root->clips.begin(), root->clips.end(), [&](const auto& box) {
                return box->trackIdOr() == candidate && box->startMsOr() < start + duration && box->startMsOr() + box->durationMsOr() > start;
            });
        };
        QString sourceTrack;
        for (const auto& box : tracks) {
            const auto& track = box.get();
            if (track.typeOr() == u"video" && !track.visibleOr(true) && !track.lockedOr() && track.nameOr() == u"Sources" && free(track.idOr())) {
                sourceTrack = track.idOr();
                break;
            }
        }
        if (sourceTrack.isEmpty()) {
            sourceTrack = nt::edit::newId();
            tracks = tracks.push_back(newTrack({{"id", sourceTrack}, {"type", "video"}, {"name", "Sources"},
                                                {"index", static_cast<int>(tracks.size())}, {"visible", false}, {"locked", false}}));
        }
        clips = clips.push_back(Box<TimelineClip>(newClip({{"id", sourceId}, {"trackId", sourceTrack}, {"name", "Source image"},
                                                           {"mediaType", "image"}, {"sourceType", "imported"}, {"currentAssetId", sourceAssetId},
                                                           {"startMs", start}, {"durationMs", duration}, {"status", "generated"},
                                                           {"locked", false}, {"versions", QJsonArray{}}})));
        clip.insert("sourceClipId", sourceId);
    }
    auto next = withTracksAndClips(*root, tracks, clips.push_back(Box<TimelineClip>(newClip(clip))));
    return finish(root, next.withDurationMs(std::max(root->durationMsOr(0), start + duration)));
}

EditResult setClipBinding(const schema::Root& root, const QJsonObject& payload) {
    nt::edit::DocIndex index(root);
    const auto at = index.clipIndex(payload.value("clipId").toString());
    if (!at) { return {}; }
    const auto& source = index.clipAt(*at);
    if (source.sourceTypeOr() != u"generated" || index.lockedTargetIds().count(source.idOr())) { return {}; }
    for (const auto* field : {"prompt", "negativePrompt", "provider", "model", "voice", "aspectRatio", "resolution"}) {
        if (payload.contains(field) && !payload.value(field).isString()) { return {}; }
    }
    for (const auto* field : {"width", "height", "strength", "numInferenceSteps"}) {
        if (payload.contains(field) && !finiteNumber(payload.value(field))) { return {}; }
    }
    TimelineClip clip = source;
    clip.editCold([&](auto& cold) {
        const auto text = [&](const char* key, std::optional<QString>& field) {
            if (payload.contains(key)) { field = payload.value(key).toString(); }
        };
        const auto number = [&](const char* key, std::optional<double>& field) {
            if (payload.contains(key)) { field = payload.value(key).toDouble(); }
        };
        text("prompt", cold.prompt);
        text("negativePrompt", cold.negativePrompt);
        text("provider", cold.provider);
        text("model", cold.model);
        text("voice", cold.voice);
        text("aspectRatio", cold.aspectRatio);
        text("resolution", cold.resolution);
        number("width", cold.width);
        number("height", cold.height);
        number("strength", cold.strength);
        number("numInferenceSteps", cold.numInferenceSteps);
    });
    for (const auto* field : {"prompt", "negativePrompt", "provider", "model", "voice", "width", "height", "aspectRatio",
                              "resolution", "strength", "numInferenceSteps"}) {
        if (payload.contains(field)) { schema::dropExtrasKey(clip.extras, QString::fromLatin1(field)); }
    }
    nt::edit::ClipChanges changes(index);
    changes.set(*at, std::move(clip));
    return {changes.commit(), {}};
}

EditResult insertGeneration(const schema::Root& root, const QJsonObject& payload) {
    const auto type = payload.value("mediaType").toString() == u"image" ? QStringLiteral("video") : payload.value("mediaType").toString();
    QString trackId;
    bool foundType = false;
    auto tracks = root->tracks;
    for (const auto& box : tracks) {
        const auto& track = box.get();
        if (track.typeOr() != type) { continue; }
        foundType = true;
        if (!track.lockedOr()) { trackId = track.idOr(); break; }
    }
    if (trackId.isEmpty() && foundType) { return {}; }
    if (trackId.isEmpty()) {
        trackId = nt::edit::newId();
        tracks = tracks.push_back(newTrack({{"id", trackId}, {"type", type}, {"name", type == "video" ? "Video" : "Audio"},
                                            {"index", static_cast<int>(tracks.size())}, {"visible", true}, {"locked", false}}));
    }
    auto fields = payload;
    fields.insert("trackId", trackId);
    return finish(root, withTracksAndClips(*root, tracks, root->clips.push_back(Box<TimelineClip>(newClip(fields)))));
}

EditResult insertImageVideo(const schema::Root& root, const QJsonObject& payload) {
    const auto clip = payload.value("clip").toObject();
    std::vector<Box<schema::TimelineTrack>> ordered(root->tracks.begin(), root->tracks.end());
    std::stable_sort(ordered.begin(), ordered.end(), [](const auto& a, const auto& b) {
        return static_cast<int>(a->indexOr(0)) < static_cast<int>(b->indexOr(0));
    });
    int slot = 0;
    const auto source = payload.value("sourceTrackId");
    for (int i = 0; i < static_cast<int>(ordered.size()); ++i) {
        if (QJsonValue(ordered[i]->idOr()) == source) { slot = i; break; }
    }
    QString trackId;
    if (slot > 0) {
        const auto& above = ordered[slot - 1].get();
        bool occupied = false;
        const double start = clip.value("startMs").toDouble(), end = start + clip.value("durationMs").toDouble();
        for (const auto& box : root->clips) {
            const auto& other = box.get();
            if (other.trackIdOr() == above.idOr() && other.startMsOr() < end && other.startMsOr() + other.durationMsOr() > start) { occupied = true; break; }
        }
        if (above.typeOr() == u"video" && !above.lockedOr() && above.visibleOr(true) && !occupied) { trackId = above.idOr(); }
    }
    auto tracks = root->tracks;
    if (trackId.isEmpty()) {
        trackId = nt::edit::newId();
        ordered.insert(ordered.begin() + slot, newTrack({{"id", trackId}, {"type", "video"}, {"name", "Video"}, {"visible", true}, {"locked", false}}));
        tracks = {};
        for (int i = 0; i < static_cast<int>(ordered.size()); ++i) {
            const auto& track = ordered[i].get();
            tracks = tracks.push_back(track.has(schema::TimelineTrack::Field::Index) && track.index == i ? ordered[i]
                                                                                                    : Box<schema::TimelineTrack>(track.withIndex(i)));
        }
    }
    auto fields = clip;
    fields.insert("trackId", trackId);
    return finish(root, withTracksAndClips(*root, tracks, root->clips.push_back(Box<TimelineClip>(newClip(fields)))));
}


// ── Clip edits of the assistant (AgentBridge.cpp assistantEdit) ──

namespace {
// The document's `mediaTracks[].clipId`, as the JSON edit read them.
EditResult moveOrDrop(const schema::Root& root, const QJsonObject& payload) {
    nt::edit::DocIndex index(root);
    const auto id = payload.value("clipId").toString();
    const auto at = index.clipIndex(id);
    if (!at) { return {}; }
    const auto& source = index.clipAt(*at);
    const auto start = payload.value("startMs");
    const double target = start.isDouble() ? start.toDouble() : source.startMsOr();
    if (!std::isfinite(target)) { return {}; }
    const auto moved = nt::edit::timing::builtinEdit(
        QStringLiteral("moveClip"), root,
        {{"clipId", id}, {"deltaMs", std::max(0.0, target) - source.startMsOr()}, {"toTrackId", payload.value("trackId").toString(source.trackIdOr())}, {"linked", true}});
    if (!moved.root) { return {}; }
    // Drop the moved clips as a drag does in the default Overwrite mode, so a move never stacks two clips on one track.
    nt::edit::IdSet movedIds;
    for (std::size_t i = 0; i < root->clips.size() && i < moved.root->clips.size(); ++i) {
        if (!(root->clips[i].get() == moved.root->clips[i].get())) { movedIds.insert(moved.root->clips[i]->idOr()); }
    }
    if (movedIds.empty()) { return {}; }
    nt::edit::DocIndex after(moved.root);
    const auto locked = after.lockedTargetIds();
    nt::edit::IdSet droppable;
    for (const auto& moveId : movedIds) { if (!locked.count(moveId)) { droppable.insert(moveId); } }
    if (droppable.empty()) { return moved; }
    nt::edit::RippleOptions options;
    options.lockedTrackIds = after.lockedTrackIds();
    options.lockedClipIds = locked;
    options.bpm = 120;
    options.gridOffsetMs = 0;
    auto work = nt::edit::structural::workOf(moved.root);
    auto dropped = nt::edit::structural::resolveDrop(moved.root, work, droppable, QStringLiteral("overwrite"), options);
    // A drop that would remove a clip that owns a media track stays a plain move.
    const auto owners = nt::edit::structural::mediaOwnerIds(*moved.root);
    if (!owners.empty()) {
        nt::edit::IdSet kept;
        for (const auto& box : dropped) { kept.insert(box->idOr()); }
        for (const auto& box : work) {
            if (owners.count(box->idOr()) && !kept.count(box->idOr())) { return moved; }
        }
    }
    const auto next = nt::edit::structural::rootOf(moved.root, dropped);
    return {next ? next : moved.root, {}};
}
}  // namespace

EditResult moveClip(const schema::Root& root, const QJsonObject& payload) { return moveOrDrop(root, payload); }

EditResult deleteClip(const schema::Root& root, const QJsonObject& payload) {
    nt::edit::DocIndex index(root);
    const auto id = payload.value("clipId").toString();
    if (!index.clipIndex(id)) { return {}; }
    const auto editable = index.editableTargets(nt::edit::structural::withoutGroups(index, {id}), true, true);
    if (editable.empty()) { return {}; }
    return {nt::edit::structural::rootOf(root, nt::edit::structural::removeClipsLinkAware(nt::edit::structural::workOf(root), editable)), {}};
}

EditResult splitClip(const schema::Root& root, const QJsonObject& payload) {
    nt::edit::DocIndex index(root);
    const auto id = payload.value("clipId").toString();
    if (!index.clipIndex(id)) { return {}; }
    if (!payload.value("atMs").isDouble() || !std::isfinite(payload.value("atMs").toDouble())) { return {}; }
    if (!index.editable(id, true, false)) { return {}; }
    const auto split = nt::edit::structural::splitClipsLinkAware(nt::edit::structural::workOf(root), payload.value("atMs").toDouble(), {id},
                                                                   nt::edit::structural::mediaOwnerIds(*root));
    return {nt::edit::structural::rootOf(root, split), {}};
}

}  // namespace nt::aiassist::typed
