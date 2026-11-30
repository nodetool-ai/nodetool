#include "app/EditRegistry.h"
#include "edit/EditActions.h"
#include <QJsonArray>
#include <QUuid>
#include <algorithm>
#include <cmath>

namespace {
using namespace nt::edit;
QStringList ids(const QJsonObject& payload) {
    QStringList out;
    for (const auto& id : payload.value("selectedIds").toArray()) {
        out.append(id.toString());
    }
    if (out.isEmpty() && payload.contains("clipId")) {
        out.append(payload.value("clipId").toString());
    }
    return out;
}
EditDoc document(const QJsonObject& raw) {
    EditDoc doc;
    for (const auto& clip : raw.value("clips").toArray()) {
        doc.clips.push_back(clip.toObject());
    }
    for (const auto& value : raw.value("tracks").toArray()) {
        const auto track = value.toObject();
        doc.tracks.push_back(
            {track.value("id").toString(), track.value("type").toString(), track.value("locked").toBool()});
    }
    for (const auto& value : raw.value("mediaTracks").toArray()) {
        doc.clipsWithMediaTracks.insert(value.toObject().value("clipId").toString());
    }
    return doc;
}
QJsonObject clipEdit(const QString& name, QJsonObject raw, const QJsonObject& p) {
    auto doc = document(raw);
    doc.bpm = raw.value("tempo").toObject().value("bpm").toDouble(120);
    doc.splitCrossing = p.value("crossing").toString(QStringLiteral("shorten"));
    const auto id = p.value("clipId").toString();
    const auto selected = ids(p);
    const IdSet selectedSet(selected.begin(), selected.end());
    const bool linked = p.value("linked").toBool(true);
    double delta = p.value("deltaMs").toDouble();
    const auto toTrack = p.value("toTrackId").toString();
    const auto edge = p.value("edge").toString();
    const auto duration = p.value("maxSourceDurationMs");
    const auto maximum = duration.isDouble() ? std::optional<double>(duration.toDouble()) : std::nullopt;
    auto clips = doc.clips;
    if (name == "splitClipAtTime") {
        clips = splitClipAtTime(doc, id, p.value("atMs").toDouble());
    } else if (name == "splitSelectedAtPlayhead") {
        clips = splitSelectedAtPlayhead(doc, p.value("timeMs").toDouble(), selected).clips;
    } else if (name == "deleteSelected") {
        clips = deleteSelected(doc, selectedSet);
    } else if (name == "rippleDeleteSelected") {
        clips = rippleDeleteSelected(doc, selectedSet);
    } else if (name == "moveClip") {
        clips = moveClip(doc, id, delta, toTrack, linked);
    } else if (name == "moveSelectedClips") {
        clips = moveSelectedClips(doc, id, selected, delta, toTrack, linked);
    } else if (name == "nudge") {
        if (p.contains("frames")) {
            const auto primary =
                std::find_if(clips.begin(), clips.end(), [&](const auto& c) { return clipId(c) == id; });
            if (primary == clips.end()) {
                return raw;
            }
            delta = frameStepMs(clipStartMs(*primary), p.value("frames").toDouble(), raw.value("fps").toDouble(30)) -
                    clipStartMs(*primary);
        }
        clips = moveSelectedClips(doc, id, selected, delta, {}, linked);
    } else if (name == "trimClipStart") {
        clips = trimClipStart(doc, id, delta, linked);
    } else if (name == "trimClipEnd") {
        clips = trimClipEnd(doc, id, delta, maximum, linked);
    } else if (name == "rippleTrimClipStart") {
        clips = rippleTrimClipStart(doc, id, delta, linked);
    } else if (name == "rippleTrimClipEnd") {
        clips = rippleTrimClipEnd(doc, id, delta, maximum, linked);
    } else if (name == "rollClipEdge") {
        clips = rollClipEdge(doc, id, edge, delta, maximum, linked);
    } else if (name == "resolveDropAction") {
        clips = resolveDropAction(doc, selectedSet, p.value("mode").toString());
    } else if (name == "rateStretchClip") {
        clips = rateStretchClip(doc, id, edge, p.value("durationMs").toDouble(), linked);
    } else if (name == "slideClip") {
        clips = slideClip(doc, id, delta, linked);
    } else if (name == "slipClip") {
        const auto primary = std::find_if(clips.begin(), clips.end(), [&](const auto& c) { return clipId(c) == id; });
        if (primary == clips.end()) {
            return raw;
        }
        const auto patches = planSlip(doc, *primary, p.value("sourceDeltaMs").toDouble(), maximum, linked);
        if (patches) {
            clips = applyPatches(clips, *patches);
        }
    }
    QJsonArray result;
    for (const auto& clip : clips) {
        result.append(clip);
    }
    raw.insert("clips", result);
    return raw;
}

// Step 2.8: native typed clip move, drag (moveSelectedClips / nudge), and trim edits on schema::Root.
bool isClipLockedInRoot(const nt::schema::Root& root, const QSet<QString>& lockedTracks,
                        const QHash<QString, std::size_t>& clipById, const QString& targetId,
                        bool followLinks, bool includeGroupDescendants) {
    const auto it = clipById.constFind(targetId);
    if (it == clipById.cend()) { return true; }
    std::vector<std::size_t> pending{*it};
    QSet<QString> visited;
    while (!pending.empty()) {
        const std::size_t idx = pending.back();
        pending.pop_back();
        const auto& c = root->clips[idx].get();
        if (visited.contains(c.id)) { continue; }
        visited.insert(c.id);
        if ((c.has(nt::schema::TimelineClip::Field::Locked) && c.locked) || lockedTracks.contains(c.trackId)) { return true; }
        if (followLinks && c.linkId() && !c.linkId()->isEmpty()) {
            for (std::size_t j = 0; j < root->clips.size(); ++j) {
                const auto& o = root->clips[j].get();
                if (o.linkId() && *o.linkId() == *c.linkId()) { pending.push_back(j); }
            }
        }
        if (includeGroupDescendants && c.has(nt::schema::TimelineClip::Field::MediaType) && c.mediaType == nt::schema::TimelineClipMediaType::Group) {
            for (std::size_t j = 0; j < root->clips.size(); ++j) {
                const auto& o = root->clips[j].get();
                if (o.parentId() && *o.parentId() == c.id) { pending.push_back(j); }
            }
        }
    }
    return false;
}

bool canMoveTypedClipToTrack(const nt::schema::Root& root, const nt::schema::TimelineClip& clip, const QString& toTrackId) {
    if (toTrackId.isEmpty() || toTrackId == clip.trackId) { return true; }
    const auto* track = nt::app::findTrack(root, toTrackId);
    if (!track || (track->has(nt::schema::TimelineTrack::Field::Locked) && track->locked)) { return false; }
    const QString mt = !clip.has(nt::schema::TimelineClip::Field::MediaType) ? QString() : nt::schema::toJsonString(clip.mediaType);
    const QString tt = !track->has(nt::schema::TimelineTrack::Field::Type) ? QString() : nt::schema::toJsonString(track->type);
    return clipFitsTrack(mt, tt);
}

QSet<QString> typedMoveUnitIds(const nt::schema::Root& root, const QHash<QString, std::size_t>& clipById,
                               const QStringList& roots, bool followLinks) {
    QSet<QString> found;
    std::vector<QString> pending(roots.begin(), roots.end());
    while (!pending.empty()) {
        const QString id = pending.back();
        pending.pop_back();
        const auto it = clipById.constFind(id);
        if (it == clipById.cend() || found.contains(id)) { continue; }
        found.insert(id);
        const auto& c = root->clips[*it].get();
        for (std::size_t j = 0; j < root->clips.size(); ++j) {
            const auto& o = root->clips[j].get();
            if (o.parentId() && *o.parentId() == c.id) { pending.push_back(o.id); }
            if (followLinks && c.linkId() && !c.linkId()->isEmpty() && o.linkId() && *o.linkId() == *c.linkId()) {
                pending.push_back(o.id);
            }
        }
    }
    return found;
}

nt::app::EditResult typedHotClipEdit(const QString& name, const nt::schema::Root& root, const QJsonObject& p) {
    if (!root) { return {}; }
    QSet<QString> lockedTracks;
    for (std::size_t i = 0; i < root->tracks.size(); ++i) {
        const auto& t = root->tracks[i].get();
        if (t.has(nt::schema::TimelineTrack::Field::Locked) && t.locked) { lockedTracks.insert(t.id); }
    }
    QHash<QString, std::size_t> clipById;
    clipById.reserve(static_cast<qsizetype>(root->clips.size()));
    for (std::size_t i = 0; i < root->clips.size(); ++i) {
        clipById.insert(root->clips[i].get().id, i);
    }

    const auto id = p.value(u"clipId").toString();
    const auto selected = ids(p);
    const bool linked = p.value(u"linked").toBool(true);
    double delta = p.value(u"deltaMs").toDouble();
    const auto toTrack = p.value(u"toTrackId").toString();

    if (name == u"moveClip") {
        const auto it = clipById.constFind(id);
        if (it == clipById.cend()) { return {}; }
        const auto& clip = root->clips[*it].get();
        if (clip.has(nt::schema::TimelineClip::Field::MediaType) && clip.mediaType == nt::schema::TimelineClipMediaType::Group) { return {}; }
        if (isClipLockedInRoot(root, lockedTracks, clipById, id, linked, true)) { return {}; }
        if (!canMoveTypedClipToTrack(root, clip, toTrack)) { return {}; }
        double newStartMs = std::max(0.0, clip.startMs + delta);
        double appliedDelta = newStartMs - clip.startMs;
        QSet<QString> linkedPeers;
        if (linked && clip.linkId() && !clip.linkId()->isEmpty()) {
            const auto moving = typedMoveUnitIds(root, clipById, {id}, true);
            double minStartMs = clip.startMs;
            for (const QString& mid : moving) {
                minStartMs = std::min(minStartMs, root->clips[clipById.value(mid)].get().startMs);
            }
            appliedDelta = std::max(appliedDelta, -minStartMs);
            newStartMs = clip.startMs + appliedDelta;
            for (std::size_t j = 0; j < root->clips.size(); ++j) {
                const auto& o = root->clips[j].get();
                if (j != *it && o.linkId() && *o.linkId() == *clip.linkId()) { linkedPeers.insert(o.id); }
            }
        }
        nt::schema::Document next = *root;
        bool changed = false;
        auto updateAt = [&](std::size_t idx, double targetStart, const QString& targetTrack) {
            const auto& old = next.clips[idx].get();
            nt::schema::TimelineClip copy = old;
            if (copy.startMs != targetStart) { copy = copy.withStartMs(targetStart); }
            if (!targetTrack.isEmpty() && copy.trackId != targetTrack) { copy = copy.withTrackId(targetTrack); }
            if (copy != old) {
                next.clips = next.clips.set(idx, nt::schema::Box<nt::schema::TimelineClip>(std::move(copy)));
                changed = true;
            }
        };
        updateAt(*it, newStartMs, toTrack);
        for (const QString& peerId : linkedPeers) {
            const std::size_t j = clipById.value(peerId);
            updateAt(j, std::max(0.0, root->clips[j].get().startMs + appliedDelta), {});
        }
        if (!changed) { return {}; }
        next.setOmitted(nt::schema::Document::Field::Clips, false);
        return {std::make_shared<const nt::schema::Document>(std::move(next)), {}};
    }

    if (name == u"moveSelectedClips" || name == u"nudge") {
        if (name == u"nudge" && p.contains(u"frames")) {
            const auto it = clipById.constFind(id);
            if (it == clipById.cend()) { return {}; }
            const double fps = !root->has(nt::schema::Document::Field::Fps) ? 30.0 : root->fps();
            const double start = root->clips[*it].get().startMs;
            delta = frameStepMs(start, p.value(u"frames").toDouble(), fps) - start;
        }
        const QString targetTrack = (name == u"nudge") ? QString() : toTrack;
        QStringList editableRoots;
        QSet<QString> editableSet;
        for (const QString& sid : selected) {
            const auto it = clipById.constFind(sid);
            if (it == clipById.cend()) { continue; }
            const auto& c = root->clips[*it].get();
            if (c.has(nt::schema::TimelineClip::Field::MediaType) && c.mediaType == nt::schema::TimelineClipMediaType::Group) { continue; }
            if (!isClipLockedInRoot(root, lockedTracks, clipById, sid, linked, true)) {
                editableRoots.append(sid);
                editableSet.insert(sid);
            }
        }
        QString effectivePrimary;
        if (editableSet.contains(id)) {
            effectivePrimary = id;
        } else if (targetTrack.isEmpty() && !editableRoots.isEmpty()) {
            effectivePrimary = editableRoots.first();
        }
        const auto pi = clipById.constFind(effectivePrimary);
        if (pi == clipById.cend()) { return {}; }
        if (!canMoveTypedClipToTrack(root, root->clips[*pi].get(), targetTrack)) { return {}; }
        const QSet<QString> moving = typedMoveUnitIds(root, clipById, editableRoots, linked);
        double minStartMs = root->clips[*pi].get().startMs;
        for (const QString& mid : moving) {
            minStartMs = std::min(minStartMs, root->clips[clipById.value(mid)].get().startMs);
        }
        const double effectiveDelta = std::max(delta, -minStartMs);
        nt::schema::Document next = *root;
        bool changed = false;
        for (const QString& mid : moving) {
            const std::size_t idx = clipById.value(mid);
            const auto& old = next.clips[idx].get();
            nt::schema::TimelineClip copy = old.withStartMs(old.startMs + effectiveDelta);
            if (mid == effectivePrimary && !targetTrack.isEmpty()) { copy = copy.withTrackId(targetTrack); }
            if (copy != old) {
                next.clips = next.clips.set(idx, nt::schema::Box<nt::schema::TimelineClip>(std::move(copy)));
                changed = true;
            }
        }
        if (!changed) { return {}; }
        next.setOmitted(nt::schema::Document::Field::Clips, false);
        return {std::make_shared<const nt::schema::Document>(std::move(next)), {}};
    }

    if (name == u"trimClipStart" || name == u"trimClipEnd") {
        const auto it = clipById.constFind(id);
        if (it == clipById.cend()) { return {}; }
        const auto& primary = root->clips[*it].get();
        if (primary.has(nt::schema::TimelineClip::Field::MediaType) && primary.mediaType == nt::schema::TimelineClipMediaType::Group) { return {}; }
        if (isClipLockedInRoot(root, lockedTracks, clipById, id, linked, true)) { return {}; }
        const QString link = (linked && primary.linkId() && !primary.linkId()->isEmpty()) ? *primary.linkId() : QString();
        const auto durVal = p.value(u"maxSourceDurationMs");
        const auto maximum = durVal.isDouble() ? std::optional<double>(durVal.toDouble()) : std::nullopt;

        // Collect target indices (primary + linked siblings).
        std::vector<std::size_t> targets{*it};
        if (!link.isEmpty()) {
            for (std::size_t j = 0; j < root->clips.size(); ++j) {
                if (j != *it && root->clips[j].get().linkId() && *root->clips[j].get().linkId() == link) {
                    targets.push_back(j);
                }
            }
        }
        // Looped start-trim uses the music loop trimmer (preserve exact parity).
        if (name == u"trimClipStart") {
            const bool hasLoop = std::any_of(targets.begin(), targets.end(), [&](std::size_t idx) {
                const auto& c = root->clips[idx].get();
                return c.loopLengthMs() && *c.loopLengthMs() > 0 && *c.loopLengthMs() < c.durationMs;
            });
            if (hasLoop) {
                const QJsonObject beforeRaw = root->toJson();
                const QJsonObject afterRaw = clipEdit(name, beforeRaw, p);
                if (afterRaw == beforeRaw) { return {}; }
                return {nt::app::parseAndReconcileFromRaw(root, beforeRaw, afterRaw), {}};
            }
        }
        const QString edge = (name == u"trimClipStart") ? QStringLiteral("start") : QStringLiteral("end");
        const QJsonObject primaryJson = primary.toJson();
        const double appliedDelta = (name == u"trimClipEnd")
            ? clampEndTrimDeltaToSource(primaryJson, delta, maximum)
            : delta;
        nt::schema::Document next = *root;
        bool changed = false;
        try {
            for (const std::size_t idx : targets) {
                const auto& old = root->clips[idx].get();
                const QJsonObject oldJson = (idx == *it) ? primaryJson : old.toJson();
                const QJsonObject trimmedJson = trimClip(oldJson, edge, appliedDelta, idx == *it ? maximum : std::nullopt);
                if (trimmedJson == oldJson) { continue; }
                nt::schema::TimelineClip updated = nt::schema::TimelineClip::fromJson(trimmedJson);
                if (old.notes && updated.notes && *old.notes == *updated.notes) { updated.notes = old.notes; }
                if (old.effects && updated.effects && *old.effects == *updated.effects) { updated.effects = old.effects; }
                if (old.versions == updated.versions) { updated.versions = old.versions; }
                if (updated != old) {
                    next.clips = next.clips.set(idx, nt::schema::Box<nt::schema::TimelineClip>(std::move(updated)));
                    changed = true;
                }
            }
        } catch (const OpError&) {
            return {};
        }
        if (!changed) { return {}; }
        next.setOmitted(nt::schema::Document::Field::Clips, false);
        return {std::make_shared<const nt::schema::Document>(std::move(next)), {}};
    }

    return {};
}

const bool registered = [] {
    const QSet<QString> typedHotNames{
        QStringLiteral("moveClip"), QStringLiteral("moveSelectedClips"), QStringLiteral("nudge"),
        QStringLiteral("trimClipStart"), QStringLiteral("trimClipEnd")};
    for (const auto& name : QStringList{
             "splitClipAtTime", "splitSelectedAtPlayhead", "deleteSelected", "rippleDeleteSelected", "moveClip",
             "moveSelectedClips", "nudge", "trimClipStart", "trimClipEnd", "rippleTrimClipStart", "rippleTrimClipEnd",
             "rollClipEdge", "resolveDropAction", "rateStretchClip", "slideClip", "slipClip"}) {
        nt::app::registerEdit(name, nt::app::BuiltinClipEdit{
            name, &clipEdit, typedHotNames.contains(name) ? &typedHotClipEdit : nullptr});
    }
    nt::app::registerEdit("addMarker", nt::app::TypedEdit([](const nt::schema::Root& root, const QJsonObject& payload) -> nt::app::EditResult {
        if (!root) { return {}; }
        QJsonObject markerJson = payload;
        if (!markerJson.contains(u"id")) {
            markerJson.insert(QStringLiteral("id"), QUuid::createUuid().toString(QUuid::Id128));
        }
        markerJson.insert(QStringLiteral("timeMs"), std::max(0.0, std::round(payload.value(u"timeMs").toDouble())));
        const auto mk = nt::schema::TimelineMarker::fromJson(markerJson);
        return {nt::app::updateRoot(root, [&mk](nt::schema::Document doc) {
            return doc.withMarkers(doc.markers.push_back(mk));
        }), {}};
    }));
    nt::app::registerEdit("deleteMarker", nt::app::TypedEdit([](const nt::schema::Root& root, const QJsonObject& payload) -> nt::app::EditResult {
        if (!root) { return {}; }
        const QString id = payload.value(u"id").toString();
        for (std::size_t i = 0; i < root->markers.size(); ++i) {
            if (root->markers[i].id == id) {
                return {nt::app::updateRoot(root, [i](nt::schema::Document doc) {
                    return doc.withMarkers(doc.markers.erase(i));
                }), {}};
            }
        }
        return {};
    }));
    return true;
}();
} // namespace
