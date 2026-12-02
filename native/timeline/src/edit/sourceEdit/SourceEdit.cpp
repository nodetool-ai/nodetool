#include "SourceEdit.h"
#include "assets/AssetClip.h"
#include "assets/AssetDrop.h"
#include "edit/clipboard/RawDocument.h"
#include "app/EditRegistry.h"
#include "edit/StructureEdits.h"
#include "edit/TypedEdits.h"
#include "edit/registry/TargetingEditAdapter.h"
#include "edit/targeting/TargetingEdits.h"
#include <algorithm>
#include <cmath>
#include <limits>
#include <vector>

namespace nt::sourceedit {
namespace {
// sourceEdit.ts asks assetMediaType(content_type), without the filename hint.
QString sourceMediaType(const QJsonObject& asset) {
    return nt::assets::assetMediaType(QJsonObject{{"content_type", asset.value("content_type")}});
}
}
namespace {
std::vector<QJsonObject> orderedTracks(const QJsonObject& raw) {
    std::vector<QJsonObject> tracks;
    for (const auto& value : raw.value("tracks").toArray()) { tracks.push_back(value.toObject()); }
    std::stable_sort(tracks.begin(), tracks.end(), [](const auto& a, const auto& b) {
        return a.value("index").toDouble() < b.value("index").toDouble();
    });
    return tracks;
}
bool fits(const QJsonObject& track, bool video) {
    return video ? nt::edit::clipFitsTrack("video", track.value("type").toString()) : track.value("type") == "audio";
}
QString destinationError(const QJsonObject& raw, const QString& id, bool video) {
    for (const auto& value : raw.value("tracks").toArray()) {
        const auto track = value.toObject();
        if (track.value("id").toString() != id) { continue; }
        if (track.value("locked").toBool()) {
            return track.value("name").toString(video ? "Video track" : "Audio track") + " is locked. Unlock it to place this clip here.";
        }
        return fits(track, video) ? QString{} : video ? "Drop video on a video track." : "Drop audio on an audio track.";
    }
    return "This track is no longer available. Choose another track.";
}
}
Destinations sourceDropDestinations(const QJsonObject& raw, const QString& droppedTrackId, bool video, bool audio) {
    Destinations result;
    if (!video && !audio) { result.error = "Choose video or audio to place this source."; return result; }
    if (droppedTrackId.isEmpty()) { result.newVideoTrack = video; result.newAudioTrack = audio; return result; }
    const auto tracks = orderedTracks(raw);
    const auto dropped = std::find_if(tracks.begin(), tracks.end(), [&](const auto& t) { return t.value("id") == droppedTrackId; });
    const bool droppedVideo = dropped != tracks.end() && fits(*dropped, true);
    const bool onVideo = video && (!audio || droppedVideo);
    result.error = destinationError(raw, droppedTrackId, onVideo);
    if (!result.error.isEmpty()) { return result; }
    (onVideo ? result.videoTrackId : result.audioTrackId) = droppedTrackId;
    if (!video || !audio) { return result; }
    size_t position = 0;
    for (auto it = tracks.begin(); it != dropped; ++it) { if (fits(*it, onVideo)) { ++position; } }
    std::vector<QJsonObject> other;
    for (const auto& track : tracks) { if (fits(track, !onVideo)) { other.push_back(track); } }
    QString paired;
    if (position < other.size()) { paired = other[position].value("id").toString(); }
    else {
        for (const auto& track : other) {
            if (!track.value("locked").toBool()) { paired = track.value("id").toString(); break; }
        }
    }
    if (paired.isEmpty()) { (onVideo ? result.newAudioTrack : result.newVideoTrack) = true; }
    else {
        result.error = destinationError(raw, paired, !onVideo);
        (onVideo ? result.audioTrackId : result.videoTrackId) = paired;
    }
    return result;
}
QJsonObject placementToJson(const Placement& p) {
    return {{"asset", p.asset}, {"inMs", p.inMs}, {"outMs", p.outMs}, {"videoTrackId", p.videoTrackId},
        {"audioTrackId", p.audioTrackId}, {"newVideoTrack", p.newVideoTrack}, {"newAudioTrack", p.newAudioTrack},
        {"startMs", p.startMs}, {"mode", p.mode}, {"snapMs", p.snapMs},
        {"videoClipId", p.videoClipId}, {"audioClipId", p.audioClipId}};
}
namespace {
using schema::TimelineClip;
using schema::TimelineTrack;
namespace st = nt::edit::structural;

QString typedDestinationError(const std::vector<schema::Box<TimelineTrack>>& tracks, const QString& id, bool video) {
    for (const auto& box : tracks) {
        const auto& track = box.get();
        if (track.idOr() != id) { continue; }
        if (track.lockedOr()) { return track.nameOr(video ? "Video track" : "Audio track") + " is locked. Unlock it to place this clip here."; }
        const bool fits = video ? nt::edit::clipFitsTrack("video", track.typeOr()) : track.typeOr() == u"audio";
        return fits ? QString{} : video ? "Drop video on a video track." : "Drop audio on an audio track.";
    }
    return "This track is no longer available. Choose another track.";
}

// snapAssetDropMs over typed rows.
double snapMs(const schema::Document& doc, const QString& trackId, double atMs, double snap) {
    std::optional<double> nearestEnd;
    for (const auto& box : doc.clips) {
        if (box->trackIdOr() != trackId) { continue; }
        const double start = box->startMsOr();
        const double duration = box->durationMsOr();
        const double end = start + duration;
        if (atMs > start && atMs < end) { return atMs >= start + duration / 2 ? end : atMs; }
        if (end <= atMs && atMs - end <= snap && (!nearestEnd || end > *nearestEnd)) { nearestEnd = end; }
    }
    return nearestEnd.value_or(atMs);
}
}  // namespace

std::optional<TypedResult> placeSource(const schema::Root& root, const nt::targeting::TargetingState& state,
                                       const Placement& p, QString* error) {
    if (error) { error->clear(); }
    const auto fail = [&](const QString& why) -> std::optional<TypedResult> { if (error) { *error = why; } return std::nullopt; };
    if (!root) { return fail("This source could not be placed."); }
    const auto type = sourceMediaType(p.asset);
    const bool video = p.newVideoTrack || !p.videoTrackId.isEmpty();
    const bool audio = p.newAudioTrack || !p.audioTrackId.isEmpty();
    if (p.asset.value("id").toString().isEmpty() || (type != "video" && type != "audio" && type != "image") ||
        (!video && !audio) || (type == "audio" && video) || (type == "image" && audio)) {
        return fail("Choose a track that fits this source.");
    }
    if (!std::isfinite(p.inMs) || !std::isfinite(p.outMs) || !std::isfinite(p.startMs) || !std::isfinite(p.snapMs) ||
        (type != "image" && (p.inMs < 0 || p.outMs <= p.inMs))) { return fail("Mark a non-empty source range."); }
    if (p.mode != "append" && p.mode != "overlap" && p.mode != "insert" && p.mode != "overwrite") { return fail("Choose a placement mode."); }
    std::vector<schema::Box<TimelineTrack>> tracks(root->tracks.begin(), root->tracks.end());
    for (const bool picture : {true, false}) {
        const auto id = picture ? p.videoTrackId : p.audioTrackId;
        const bool create = picture ? p.newVideoTrack : p.newAudioTrack;
        if (create && !id.isEmpty()) { return fail("Choose an existing track or create a new track."); }
        if (!id.isEmpty()) {
            const auto why = typedDestinationError(tracks, id, picture);
            if (!why.isEmpty()) { return fail(why); }
        }
    }
    if (p.newVideoTrack || p.newAudioTrack) {
        for (std::size_t i = 0; i < tracks.size(); ++i) {
            if (!tracks[i]->has(TimelineTrack::Field::Index) || tracks[i]->index != static_cast<int64_t>(i)) {
                tracks[i] = schema::Box<TimelineTrack>(tracks[i]->withIndex(static_cast<int64_t>(i)));
            }
        }
    }
    const auto create = [&](const QString& kind) {
        const auto id = nt::edit::newId();
        tracks.push_back(schema::Box<TimelineTrack>(TimelineTrack::fromJson(QJsonObject{{"id", id}, {"name", kind == "audio" ? "Audio" : "Video"}, {"type", kind},  // json-boundary: a new track from its wire form
            {"index", int(tracks.size())}, {"visible", true}, {"locked", false}})));
        return id;
    };
    const auto videoId = p.newVideoTrack ? create("video") : p.videoTrackId;
    const auto audioId = p.newAudioTrack ? create("audio") : p.audioTrackId;
    const auto withTracks = std::make_shared<const schema::Document>(root->withTracks(schema::Rows<TimelineTrack>(tracks.begin(), tracks.end())));
    double start = std::max(0.0, p.startMs);
    const auto mode = p.mode == "append" ? QString("overlap") : p.mode;
    if (p.mode == "append") {
        start = 0;
        for (const auto& box : root->clips) {
            if ((!videoId.isEmpty() && box->trackIdOr() == videoId) || (!audioId.isEmpty() && box->trackIdOr() == audioId)) {
                start = std::max(start, box->startMsOr() + box->durationMsOr());
            }
        }
    } else if ((mode == "insert" || mode == "overwrite") && p.snapMs > 0) {
        start = snapMs(*root, video ? videoId : audioId, start, p.snapMs);
    }
    const auto link = video && audio ? nt::edit::newId() : QString{};
    nt::edit::IdSet ids;
    QString first;
    auto work = st::workOf(withTracks);
    for (const bool picture : {true, false}) {
        if (picture ? !video : !audio) { continue; }
        QJsonObject clip;
        if (!picture && type == "video") {
            clip = {{"id", nt::edit::newId()}, {"trackId", audioId}, {"name", p.asset.value("name").toString() + " (audio)"},
                {"startMs", start}, {"mediaType", "audio"}, {"sourceType", "imported"}, {"status", "generating"},
                {"locked", false}, {"versions", QJsonArray{}}};
        } else {
            const auto base = nt::assets::assetToClip(p.asset, picture ? videoId : audioId, start);
            if (!base) { return fail("This source could not be placed."); }
            clip = *base;
        }
        if (type != "image") {
            clip.insert("inPointMs", p.inMs); clip.insert("outPointMs", p.outMs); clip.insert("durationMs", p.outMs - p.inMs);
        }
        if (picture && type == "video" && !audio) { clip.insert("muted", true); }
        if (!link.isEmpty()) { clip.insert("linkId", link); }
        if (const auto& fixed = picture ? p.videoClipId : p.audioClipId; !fixed.isEmpty()) { clip.insert("id", fixed); }
        const auto id = clip.value("id").toString();
        if (first.isEmpty()) { first = id; }
        ids.insert(id);
        work.emplace_back(TimelineClip::fromJson(clip));  // json-boundary: a clip from the asset record
    }
    const auto unresolved = st::rootOf(withTracks, work);
    const schema::Root placed = unresolved ? unresolved : withTracks;
    QJsonArray moved, untargeted, syncOff;
    for (const auto& id : ids) { moved.append(id); }
    for (const auto& id : state.untargetedTrackIds) { untargeted.append(id); }
    for (const auto& id : state.syncLockOffTrackIds) { syncOff.append(id); }
    nt::app::EditResult dropped;
    try {
        dropped = nt::edit::registry::applyTargetingEditTyped("resolveDropAction", placed,
            {{"selectedIds", moved}, {"mode", mode}, {"untargetedTrackIds", untargeted}, {"syncLockOffTrackIds", syncOff}});
    } catch (const nt::edit::OpError&) { return fail("This source could not be placed here."); }
    const schema::Root resolved = dropped.root ? dropped.root : placed;
    const auto blocked = QStringLiteral("A locked or linked clip is in the way. Unlock it or choose another position.");
    // An edit that refuses returns its input. An insert that moved nothing while a clip could have moved was refused.
    if (mode == "insert" && !dropped.root) {
        nt::edit::IdSet placedTracks;
        for (const auto& box : resolved->clips) {
            if (ids.contains(box->idOr())) { placedTracks.insert(box->trackIdOr()); }
        }
        const nt::edit::DocIndex index(resolved);
        nt::edit::IdSet frozen = index.lockedTrackIds();
        for (const auto& id : state.syncLockOffTrackIds) { if (!placedTracks.contains(id)) { frozen.insert(id); } }
        const auto locked = index.lockedTargetIds();
        for (const auto& box : resolved->clips) {
            if (!ids.contains(box->idOr()) && box->startMsOr() >= start &&
                !frozen.contains(box->trackIdOr()) && !locked.contains(box->idOr())) {
                return fail(blocked);
            }
        }
    }
    // The new clips must not lie over anything the edit could not move.
    if (mode != "overlap") {
        for (const auto& placedClip : resolved->clips) {
            if (!ids.contains(placedClip->idOr())) { continue; }
            const double placedEnd = placedClip->startMsOr() + placedClip->durationMsOr();
            for (const auto& other : resolved->clips) {
                if (!ids.contains(other->idOr()) && other->trackIdOr() == placedClip->trackIdOr() &&
                    other->startMsOr() < placedEnd && placedClip->startMsOr() < other->startMsOr() + other->durationMsOr()) {
                    return fail(blocked);
                }
            }
        }
    }
    return TypedResult{resolved, first};
}

std::optional<Result> placeSource(const QJsonObject& raw, const nt::targeting::TargetingState& state,
                                  const Placement& p, QString* error) {
    // The UI checks a placement against the JSON form of the open document, before it applies the edit.
    const auto typedResult = placeSource(std::make_shared<const schema::Document>(nt::app::parseAndNormalizeDocument(raw)), state, p, error);
    if (!typedResult) { return std::nullopt; }
    return Result{typedResult->root->toJson(), typedResult->id};  // json-boundary: the UI checks a placement on the JSON document
}
Range sourceRangeFor(const QJsonObject& asset, const QJsonObject& range) {
    const auto duration = asset.value("duration");
    const double fullMs = duration.isDouble() ? std::floor(duration.toDouble() * 1000 + 0.5) : 0;
    const auto marks = range.value("assetId") == asset.value("id") ? range : QJsonObject{};
    const double limit = fullMs != 0 ? fullMs : std::numeric_limits<double>::infinity();
    const double inMs = std::min(limit, std::max(0.0, marks.value("inMs").toDouble()));
    const auto markedOut = marks.value("outMs");
    const double outMs = markedOut.isDouble() ? markedOut.toDouble() : fullMs > 0 ? fullMs : inMs;
    return {inMs, std::min(limit, std::max(inMs, outMs))};
}
QString sourceTargetTrackId(const QJsonObject& raw, const nt::targeting::TargetingState& state,
                            const QJsonObject& asset) {
    const auto type = sourceMediaType(asset);
    if (type.isEmpty()) { return {}; }
    const auto targeted = nt::targeting::targetedTrackIds(nt::edit::structure::editDocument(raw), state);
    std::vector<QJsonObject> tracks;
    for (const auto& value : raw.value("tracks").toArray()) { tracks.push_back(value.toObject()); }
    std::stable_sort(tracks.begin(), tracks.end(), [](const auto& a, const auto& b) {
        return a.value("index").toDouble() < b.value("index").toDouble();
    });
    for (const auto& track : tracks) {
        const auto id = track.value("id").toString();
        if (targeted.contains(id) && nt::edit::clipFitsTrack(type, track.value("type").toString())) { return id; }
    }
    return {};
}
std::optional<Result> performSourceEdit(const QString& kind, const QJsonObject& raw,
    const nt::targeting::TargetingState& state, const QJsonObject& marks, double playheadMs,
    const QJsonObject& asset) {
    if (asset.isEmpty()) { return std::nullopt; }
    auto [inMs, outMs] = sourceRangeFor(asset, marks);
    const auto type = sourceMediaType(asset);
    if (type.isEmpty() || (type != "image" && outMs <= inMs)) { return std::nullopt; }
    const auto trackId = sourceTargetTrackId(raw, state, asset);
    if (trackId.isEmpty()) { return std::nullopt; }
    if (type == "image" && outMs <= inMs) {
        const auto base = nt::assets::assetToClip(asset, trackId, 0);
        if (!base) { return std::nullopt; }
        inMs = 0;
        outMs = base->value("durationMs").toDouble();
    }
    auto doc = nt::edit::structure::editDocument(raw);
    double startMs = playheadMs;
    if (kind == "append") {
        startMs = 0;
        for (const auto& clip : doc.clips) {
            if (nt::edit::clipTrackId(clip) == trackId) { startMs = std::max(startMs, nt::edit::clipEndMs(clip)); }
        }
    }
    auto ranged = nt::assets::assetToClip(asset, trackId, startMs);
    if (!ranged) { return std::nullopt; }
    // addSourceRange branches on the adapter's media type, as the web does.
    if (ranged->value("mediaType") != "image") {
        ranged->insert("inPointMs", inMs);
        ranged->insert("outPointMs", outMs);
    }
    ranged->insert("durationMs", std::max(1.0, outMs - inMs));
    const auto id = ranged->value("id").toString();
    doc.clips.push_back(*ranged);
    if (kind == "insert" || kind == "overwrite") {
        doc.clips = nt::targeting::resolveDropAction(doc, state, {id}, kind);
    }
    return Result{nt::edit::structure::withClips(raw, doc.clips), id};
}
}
