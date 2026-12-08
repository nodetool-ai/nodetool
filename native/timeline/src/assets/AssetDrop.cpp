#include "assets/AssetDrop.h"
#include "assets/AssetClip.h"
#include "edit/EditActions.h"
#include "edit/StructureEdits.h"
#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QSet>
#include <algorithm>
#include <cmath>

namespace nt::assets {
namespace {
// Extension to MIME type for every file a track takes from a drop.
const QHash<QString, QString>& fileContentTypes() {
    static const QHash<QString, QString> types{
        {"mp4", "video/mp4"},        {"mov", "video/quicktime"},   {"mkv", "video/x-matroska"},
        {"webm", "video/webm"},      {"m4v", "video/x-m4v"},       {"avi", "video/x-msvideo"},
        {"mts", "video/mp2t"},       {"mxf", "video/mxf"},         {"png", "image/png"},
        {"jpg", "image/jpeg"},       {"jpeg", "image/jpeg"},       {"webp", "image/webp"},
        {"gif", "image/gif"},        {"bmp", "image/bmp"},         {"tif", "image/tiff"},
        {"tiff", "image/tiff"},      {"heic", "image/heic"},       {"avif", "image/avif"},
        {"wav", "audio/wav"},        {"mp3", "audio/mpeg"},        {"aac", "audio/aac"},
        {"m4a", "audio/mp4"},        {"flac", "audio/flac"},       {"ogg", "audio/ogg"},
        {"opus", "audio/opus"},      {"aif", "audio/aiff"},        {"aiff", "audio/aiff"},
    };
    return types;
}
}  // namespace

QString fileContentType(const QString& name) {
    const auto base = name.section(u'/', -1);
    const auto dot = base.lastIndexOf(u'.');
    if (dot <= 0) { return {}; }
    return fileContentTypes().value(base.mid(dot + 1).toLower());
}

QString fileMediaKind(const QString& name) { return fileContentType(name).section(u'/', 0, 0); }

std::optional<ProjectFileRef> parseProjectFileDrag(const QString& text) {
    const auto drag = QJsonDocument::fromJson(text.toUtf8()).object();  // json-boundary: QMimeData drag payload decode
    if (drag.value("type").toString() != u"project-file") { return std::nullopt; }
    const auto payload = drag.value("payload").toObject();
    ProjectFileRef file{payload.value("projectId").toString(), payload.value("path").toString(),
                        payload.value("directoryId").toString()};
    if (file.projectId.isEmpty() || file.path.isEmpty() || file.directoryId.isEmpty() || file.path.size() > 4096 ||
        file.directoryId.size() > 8192) {
        return std::nullopt;
    }
    return file;
}

namespace {
QString normalizeWorkspacePath(QString path) {
    path.replace(u'\\', u'/');
    while (path.startsWith(u"./")) { path.remove(0, 2); }
    while (path.startsWith(u'/')) { path.remove(0, 1); }
    return path;
}
}  // namespace

QJsonObject projectFileAsset(const QJsonArray& assets, const ProjectFileRef& file) {
    const auto targetPath = normalizeWorkspacePath(file.path);
    for (const auto& value : assets) {
        const auto asset = value.toObject();
        if (asset.value("id").toString().isEmpty()) { continue; }
        const auto rawPath = asset.value("workspace_path").toString();
        if (!rawPath.isEmpty() ? normalizeWorkspacePath(rawPath) == targetPath
                               : asset.value("name").toString() == file.name()) {
            return asset;
        }
    }
    return {};
}

QJsonObject settleLinkedAudio(QJsonObject raw, const QJsonObject& payload) {
    auto clips = raw.value("clips").toArray();
    const auto id = payload.value("audioClipId").toString();
    for (qsizetype i = 0; i < clips.size(); ++i) {
        auto clip = clips[i].toObject();
        if (clip.value("id").toString() != id) { continue; }
        const auto outcome = payload.value("outcome").toString();
        if (outcome == "silent") {
            const auto link = clip.value("linkId");
            clips.removeAt(i);
            qsizetype survivor = -1;
            int count = 0;
            for (qsizetype j = 0; j < clips.size(); ++j) {
                if (!link.isUndefined() && clips[j].toObject().value("linkId") == link) { survivor = j; ++count; }
            }
            if (count == 1) {
                auto unlinked = clips[survivor].toObject();
                unlinked.remove("linkId");
                clips[survivor] = unlinked;
            }
            const auto createdTrack = payload.value("createdAudioTrackId").toString();
            if (!createdTrack.isEmpty() && clip.value("trackId").toString() == createdTrack &&
                std::none_of(clips.begin(), clips.end(), [&createdTrack](const QJsonValue& value) {
                    return value.toObject().value("trackId").toString() == createdTrack;
                })) {
                QJsonArray tracks;
                for (const auto& value : raw.value("tracks").toArray()) {
                    auto track = value.toObject();
                    if (track.value("id").toString() == createdTrack) { continue; }
                    track.insert("index", static_cast<int>(tracks.size()));
                    tracks.append(track);
                }
                raw.insert("tracks", tracks);
            }
        } else if (outcome == "audio") {
            const auto asset = payload.value("asset").toObject();
            clip.insert("currentAssetId", asset.value("id"));
            const auto duration = asset.value("duration");
            if (duration.isDouble() && !clip.contains("outPointMs")) { clip.insert("durationMs", std::floor(duration.toDouble() * 1000 + 0.5)); }
            clip.insert("status", "generated");
            clips[i] = clip;
        } else if (outcome == "failed") {
            clip.insert("status", "failed");
            clips[i] = clip;
        } else { return raw; }
        raw.insert("clips", clips);
        return raw;
    }
    return raw;
}

double snapAssetDropMs(const QJsonArray& clips, const QString& trackId, double atMs, double snapMs) {
    std::optional<double> nearestEnd;
    for (const auto& value : clips) {
        const auto clip = value.toObject();
        if (clip.value("trackId").toString() != trackId) { continue; }
        const double start = clip.value("startMs").toDouble();
        const double duration = clip.value("durationMs").toDouble();
        const double end = start + duration;
        if (atMs > start && atMs < end) { return atMs >= start + duration / 2 ? end : atMs; }
        if (end <= atMs && atMs - end <= snapMs && (!nearestEnd || end > *nearestEnd)) { nearestEnd = end; }
    }
    return nearestEnd.value_or(atMs);
}


namespace {
namespace st = nt::edit::structural;
using nt::schema::TimelineTrack;
using TrackBox = nt::schema::Box<TimelineTrack>;

// snapAssetDropMs over typed rows.
double snapDropMs(const nt::schema::Document& doc, const QString& trackId, double atMs, double snapMs) {
    std::optional<double> nearestEnd;
    for (const auto& box : doc.clips) {
        if (box->trackIdOr() != trackId) { continue; }
        const double start = box->startMsOr();
        const double duration = box->durationMsOr();
        const double end = start + duration;
        if (atMs > start && atMs < end) { return atMs >= start + duration / 2 ? end : atMs; }
        if (end <= atMs && atMs - end <= snapMs && (!nearestEnd || end > *nearestEnd)) { nearestEnd = end; }
    }
    return nearestEnd.value_or(atMs);
}

// makeTrack on typed rows.
TrackBox freshTrack(const QString& type, const QString& name, std::size_t index) {
    TimelineTrack track;
    track = track.withId(nt::edit::newId()).withName(name).withIndex(static_cast<int64_t>(index)).withVisible(true).withLocked(false);
    // The type is "audio" or "video", which the schema accepts.
    track = track.withType(*nt::schema::fromJsonString_TimelineTrackType(type));
    return TrackBox(std::move(track));
}
}  // namespace

nt::app::EditResult dropAssetEdit(const nt::schema::Root& root, const QJsonObject& payload) {
    if (!root) { return {}; }
    const auto asset = payload.value("asset").toObject();
    const auto mediaType = assetMediaType(asset);
    if (mediaType.isEmpty() || asset.value("id").toString().isEmpty()) { return {}; }
    std::vector<TrackBox> tracks(root->tracks.begin(), root->tracks.end());
    auto trackId = payload.value("trackId").toString();
    const bool newTrack = trackId.isEmpty();
    TrackBox target{TimelineTrack{}};
    bool haveTarget = false;
    if (newTrack) {
        // TimelineStore.addTrack appends through insertTrackAt, which
        // renumbers the existing rows before the new track is placed.
        for (std::size_t i = 0; i < tracks.size(); ++i) {
            const auto renumbered = tracks[i]->withIndex(static_cast<int64_t>(i));
            if (!(renumbered == tracks[i].get())) { tracks[i] = TrackBox(renumbered); }
        }
        const QString type = mediaType == "audio" ? "audio" : "video";
        target = freshTrack(type, type + ' ' + QString::number(tracks.size() + 1), tracks.size());
        haveTarget = true;
        trackId = target->idOr();
        tracks.push_back(target);
    } else {
        for (const auto& track : tracks) {
            if (track->idOr() == trackId) { target = track; haveTarget = true; break; }
        }
    }
    if (!haveTarget || target->lockedOr() || !nt::edit::clipFitsTrack(mediaType, target->typeOr())) { return {}; }
    const auto mode = payload.value("mode").toString("overlap");
    if (mode != "overlap" && mode != "overwrite" && mode != "insert") { return {}; }
    double start;
    if (payload.contains("atBar") || payload.contains("beat")) {
        start = st::resolveMusicTime(*root, payload, QStringLiteral("startMs"));
    } else {
        start = std::max(0.0, std::floor(payload.value("startMs").toDouble() + 0.5));
    }
    if (!newTrack && mode != "overlap") { start = snapDropMs(*root, trackId, start, payload.value("snapMs").toDouble()); }
    const auto videoJson = assetToClip(asset, trackId, start);
    if (!videoJson) { return {}; }
    // The clip is built from the asset of the payload: a boundary, decoded once.
    auto video = st::Clip::fromJson(*videoJson);
    auto work = st::workOf(root);
    if (mediaType == "video" && (target->typeOr() == "video" || target->typeOr() == "overlay")) {
        const auto linkId = nt::edit::newId();
        video = st::withLinkId(std::move(video), linkId);
        const auto duration = video.durationMsOr();
        QSet<QString> occupiedTracks;
        for (const auto& box : root->clips) {
            const double clipStart = box->startMsOr();
            if (clipStart < start + duration && clipStart + box->durationMsOr() > start) { occupiedTracks.insert(box->trackIdOr()); }
        }
        QString audioTrack;
        for (const auto& track : tracks) {
            if (track->typeOr() != "audio" || track->lockedOr()) { continue; }
            if (!occupiedTracks.contains(track->idOr())) { audioTrack = track->idOr(); break; }
        }
        if (audioTrack.isEmpty()) {
            const auto track = freshTrack("audio", "Audio", tracks.size());
            audioTrack = track->idOr();
            tracks.push_back(track);
        }
        work.emplace_back(video);
        auto audio = st::newClip(nt::edit::newId())
                         .withTrackId(audioTrack)
                         .withName(asset.value("name").toString() + " (audio)")
                         .withStartMs(start)
                         .withDurationMs(duration)
                         .withMediaType(nt::schema::TimelineClipMediaType::Audio)
                         .withSourceType(nt::schema::TimelineClipSourceType::Imported)
                         .withStatus(nt::schema::TimelineClipStatus::Generating);
        work.emplace_back(st::withLinkId(std::move(audio), linkId));
    } else {
        work.emplace_back(video);
    }
    nt::schema::Rows<TimelineTrack> trackRows;
    for (const auto& track : tracks) { trackRows = std::move(trackRows).push_back(track); }
    const auto withTracks = std::make_shared<const nt::schema::Document>(root->withTracks(std::move(trackRows)));
    const auto intermediate = st::materialize(withTracks, work);
    // EditActions resolveDropAction: the document's tempo is not read here.
    auto resolved = work;
    if (mode != "overlap") {
        const nt::edit::DocIndex index(intermediate);
        const auto lockedClips = index.lockedTargetIds();
        nt::edit::IdSet moved;
        if (!lockedClips.count(video.id)) { moved.insert(video.id); }
        if (!moved.empty()) {
            nt::edit::RippleOptions options;
            options.lockedTrackIds = index.lockedTrackIds();
            options.lockedClipIds = lockedClips;
            try {
                resolved = st::resolveDrop(intermediate, work, moved, mode, options);
            } catch (const nt::edit::OpError&) { return {}; }
            const auto owners = st::mediaOwnerIds(*root);
            if (!owners.empty()) {
                nt::edit::IdSet kept;
                for (const auto& box : resolved) { kept.insert(box->id); }
                for (const auto& box : work) {
                    if (owners.count(box->id) && !kept.count(box->id)) { resolved = work; break; }
                }
            }
        }
    }
    return {st::materialize(withTracks, resolved), {}};
}

nt::app::EditResult extractLinkedAudioEdit(const nt::schema::Root& root, const QStringList& videoClipIds,
                                           bool resetExisting) {
    if (!root || videoClipIds.isEmpty()) { return {}; }
    const QSet<QString> requested(videoClipIds.begin(), videoClipIds.end());
    std::vector<TrackBox> tracks(root->tracks.begin(), root->tracks.end());
    QSet<QString> audioTrackIds;
    for (const auto& track : tracks) {
        if (track->typeOr() == u"audio") { audioTrackIds.insert(track->idOr()); }
    }
    auto work = st::workOf(root);
    bool changed = false;

    const auto findLinkedAudioIndex = [&](const QString& linkId) -> std::optional<std::size_t> {
        if (linkId.isEmpty()) { return std::nullopt; }
        for (std::size_t j = 0; j < work.size(); ++j) {
            const auto& row = work[j].get();
            if (row.linkIdOr() == linkId && row.mediaTypeOr() == u"audio" && audioTrackIds.contains(row.trackIdOr())) {
                return j;
            }
        }
        return std::nullopt;
    };

    const std::size_t initialCount = work.size();
    for (std::size_t i = 0; i < initialCount; ++i) {
        auto video = work[i].get();
        if (!requested.contains(video.idOr()) || video.mediaTypeOr() != u"video" || video.currentAssetIdOr().isEmpty()) {
            continue;
        }
        QString linkId = video.linkIdOr();
        if (const auto existingIdx = findLinkedAudioIndex(linkId)) {
            if (!resetExisting) { continue; }
            auto audio = work[*existingIdx].get()
                             .withStatus(nt::schema::TimelineClipStatus::Generating)
                             .withStartMs(video.startMsOr())
                             .withDurationMs(video.durationMsOr());
            audio.inPointMs = video.inPointMs;
            audio.outPointMs = video.outPointMs;
            audio.editCold([&](auto& cold) {
                cold.currentAssetId.reset();
                cold.speedMultiplier = video.speedMultiplier();
            });
            audio.extras.remove(QStringLiteral("currentAssetId"));
            work[*existingIdx] = st::ClipBox(std::move(audio));
            changed = true;
            continue;
        }
        if (linkId.isEmpty()) {
            linkId = nt::edit::newId();
            video = st::withLinkId(std::move(video), linkId);
            work[i] = st::ClipBox(video);
        }
        const double start = video.startMsOr();
        const double duration = video.durationMsOr();
        QSet<QString> occupied;
        for (const auto& entry : work) {
            const double cs = entry->startMsOr();
            if (cs < start + duration && cs + entry->durationMsOr() > start) { occupied.insert(entry->trackIdOr()); }
        }
        QString audioTrack;
        for (const auto& track : tracks) {
            if (track->typeOr() != u"audio" || track->lockedOr()) { continue; }
            if (!occupied.contains(track->idOr())) { audioTrack = track->idOr(); break; }
        }
        if (audioTrack.isEmpty()) {
            const auto track = freshTrack(QStringLiteral("audio"), QStringLiteral("Audio"), tracks.size());
            audioTrack = track->idOr();
            tracks.push_back(track);
            audioTrackIds.insert(audioTrack);
        }
        auto audio = st::newClip(nt::edit::newId())
                         .withTrackId(audioTrack)
                         .withName(video.nameOr() + QStringLiteral(" (audio)"))
                         .withStartMs(start)
                         .withDurationMs(duration)
                         .withMediaType(nt::schema::TimelineClipMediaType::Audio)
                         .withSourceType(nt::schema::TimelineClipSourceType::Imported)
                         .withStatus(nt::schema::TimelineClipStatus::Generating);
        audio.inPointMs = video.inPointMs;
        audio.outPointMs = video.outPointMs;
        if (const auto spd = video.speedMultiplier()) {
            audio.editCold([spd](auto& cold) { cold.speedMultiplier = spd; });
        }
        work.emplace_back(st::withLinkId(std::move(audio), linkId));
        changed = true;
    }
    if (!changed) { return {}; }
    nt::schema::Rows<TimelineTrack> trackRows;
    for (const auto& track : tracks) { trackRows = std::move(trackRows).push_back(track); }
    const auto withTracks = std::make_shared<const nt::schema::Document>(root->withTracks(std::move(trackRows)));
    return {st::materialize(withTracks, work), {}};
}
}
