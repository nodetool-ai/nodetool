#include "TargetingEditAdapter.h"
#include "edit/MusicTypedClip.h"
#include "edit/SpeechJoins.h"
#include "edit/StructureEdits.h"
#include "edit/targeting/TargetingEdits.h"
#include <QJsonArray>

namespace nt::edit::registry {
namespace {
using nt::targeting::TargetingState;
IdSet ids(const QJsonValue& value) {
    IdSet result;
    for (const auto& id : value.toArray()) { result.insert(id.toString()); }
    return result;
}
TargetingState targeting(const QJsonObject& payload) {
    const auto targeted = payload.value("untargetedTrackIds");
    const auto syncLocked = payload.value("syncLockOffTrackIds");
    if (!targeted.isUndefined() && !syncLocked.isUndefined()) {
        return {ids(targeted), ids(syncLocked)};
    }
    const auto& state = nt::targeting::TrackTargeting::current().state();
    return {targeted.isUndefined() ? state.untargetedTrackIds : ids(targeted),
            syncLocked.isUndefined() ? state.syncLockOffTrackIds : ids(syncLocked)};
}

namespace st = nt::edit::structural;
using MediaList = std::vector<nt::schema::MediaTrack>;
struct RangeCut {
    st::Work clips;
    MediaList media;
};

// rippleFrozenTrackIds: the locked tracks and the sync-lock-off tracks that the edit does not touch.
IdSet frozenTracks(const DocIndex& index, const TargetingState& state, const IdSet& edited) {
    IdSet result;
    for (const auto& track : index.doc().tracks) {
        const auto id = track->idOr();
        if (track->lockedOr() || (state.syncLockOffTrackIds.contains(id) && !edited.contains(id))) { result.insert(id); }
    }
    return result;
}

RippleOptions optionsOf(const DocIndex& index, const TargetingState& state, const IdSet& edited) {
    RippleOptions options;
    options.lockedTrackIds = frozenTracks(index, state, edited);
    options.lockedClipIds = index.lockedTargetIds();
    return options;
}

IdSet tracksOf(const std::vector<const st::Clip*>& clips) {
    IdSet tracks;
    for (const auto* c : clips) { tracks.insert(c->trackIdOr()); }
    return tracks;
}

bool mediaOwnersKept(const st::Work& before, const st::Work& after, const IdSet& owners) {
    if (owners.empty()) { return true; }
    IdSet surviving;
    for (const auto& box : after) { surviving.insert(box->id); }
    for (const auto& box : before) {
        if (owners.contains(box->id) && !surviving.contains(box->id)) { return false; }
    }
    return true;
}

// RangeSplit.cpp splitMediaTracks: each media track of the split clip becomes one per half.
void splitMedia(MediaList& media, const QString& originalId, st::Clip& left, st::Clip& right) {
    nt::edit::mclip::splitOwnedMediaTracks(media, originalId, left, right);
}

// RangeSplit.cpp splitRangeClips: a clip that cannot split stays whole, and its media tracks reslice with it.
RangeCut splitRangeClips(const st::Work& clips, MediaList media, double atMs, const IdSet& targets) {
    const auto contains = [atMs](const st::Clip& c) { return !isGroupClip(c) && atMs > c.startMsOr() && atMs < clipEndMs(c); };
    IdSet toSplit;
    IdSet affectedLinks;
    for (const auto& box : clips) {
        const auto& c = box.get();
        if (targets.contains(c.id) && contains(c)) {
            toSplit.insert(c.id);
            if (!clipLinkId(c).isEmpty()) { affectedLinks.insert(clipLinkId(c)); }
        }
    }
    for (const auto& box : clips) {
        const auto& c = box.get();
        if (!clipLinkId(c).isEmpty() && affectedLinks.contains(clipLinkId(c)) && contains(c)) { toSplit.insert(c.id); }
    }
    RangeCut result{{}, std::move(media)};
    result.clips.reserve(clips.size() + toSplit.size());
    std::map<QString, QString> leftLinks;
    std::map<QString, QString> rightLinks;
    const auto groupLink = [](auto& links, const QString& original) {
        auto [it, inserted] = links.try_emplace(original);
        if (inserted) { it->second = newId(); }
        return it->second;
    };
    for (const auto& box : clips) {
        const auto& c = box.get();
        if (toSplit.contains(c.id)) {
            try {
                auto [left, right] = st::splitClip(c, atMs);
                const auto link = clipLinkId(c);
                if (!link.isEmpty()) {
                    left = st::withLinkId(std::move(left), groupLink(leftLinks, link));
                    right = st::withLinkId(std::move(right), groupLink(rightLinks, link));
                } else {
                    left = st::withoutLinkId(std::move(left));
                    right = st::withoutLinkId(std::move(right));
                }
                splitMedia(result.media, c.id, left, right);
                result.clips.emplace_back(std::move(left));
                result.clips.emplace_back(std::move(right));
                continue;
            } catch (const OpError&) {
                // The web keeps a clip that cannot split.
            }
        }
        result.clips.push_back(box);
    }
    return result;
}

nt::app::EditResult removeRange(const nt::schema::Root& root, const TargetingState& state, const QJsonObject& p) {
    const double startMs = p.value(u"startMs").toDouble();
    const double endMs = p.value(u"endMs").toDouble();
    const bool ripple = p.value(u"ripple").toBool();
    if (!(endMs > startMs)) { return {}; }
    const DocIndex index(root);
    IdSet targeted;
    for (const auto& track : root->tracks) {
        if (!track->lockedOr() && !state.untargetedTrackIds.contains(track->idOr())) { targeted.insert(track->idOr()); }
    }
    MediaList beforeMedia;
    if (root->mediaTracks()) { beforeMedia.assign(root->mediaTracks()->begin(), root->mediaTracks()->end()); }
    RangeCut cut{st::workOf(root), beforeMedia};
    for (const double atMs : {startMs, endMs}) {
        IdSet across;
        for (const auto& box : cut.clips) {
            const auto& c = box.get();
            if (targeted.contains(c.trackIdOr()) && atMs > c.startMsOr() && atMs < clipEndMs(c)) { across.insert(c.id); }
        }
        const DocIndex cutIndex(st::materialize(root, cut.clips));
        cut = splitRangeClips(cut.clips, std::move(cut.media), atMs, cutIndex.editableTargets(across, true, false));
    }
    IdSet inside;
    for (const auto& box : cut.clips) {
        const auto& c = box.get();
        if (targeted.contains(c.trackIdOr()) && !isGroupClip(c) && c.startMsOr() >= startMs && clipEndMs(c) <= endMs) {
            inside.insert(c.id);
        }
    }
    const auto cutRoot = st::materialize(root, cut.clips);
    const IdSet removeIds = DocIndex(cutRoot).editableTargets(inside, true, false);
    if (removeIds.empty() && !ripple) { return {}; }
    auto clips = st::removeClipsLinkAware(cut.clips, removeIds);
    if (ripple) {
        const auto removedRoot = st::materialize(root, clips);
        const DocIndex removedIndex(removedRoot);
        auto shifted = st::shiftWork(root, clips, endMs, startMs - endMs, {}, optionsOf(removedIndex, state, targeted));
        if (shifted) { clips = std::move(*shifted); }
    }
    auto next = st::rootOf(root, clips);
    if (!next) { return {}; }
    if (cut.media != beforeMedia) {
        nt::schema::Document doc = *next;
        nt::schema::List<nt::schema::MediaTrack> list;
        for (const auto& track : cut.media) { list = std::move(list).push_back(track); }
        doc.editCold([&](auto& cold) { cold.mediaTracks = std::move(list); });
        nt::schema::dropExtrasKey(doc.extras, QStringLiteral("mediaTracks"));
        next = std::make_shared<const nt::schema::Document>(std::move(doc));
    }
    if (const auto fade = joinFadeOf(p); fade.active()) {
        next = std::make_shared<const nt::schema::Document>(fadeSpeechJoins(*next, fade, startMs, ripple ? startMs : endMs));
    }
    return {next, {}};
}
} // namespace

nt::app::EditResult applyTargetingEditTyped(const QString& action, const nt::schema::Root& root, const QJsonObject& p) {
    if (!root) { return {}; }
    const DocIndex index(root);
    const auto state = targeting(p);
    auto selected = ids(p.value("selectedIds"));
    if (selected.empty() && p.contains("clipId")) { selected.insert(p.value("clipId").toString()); }
    const auto work = st::workOf(root);
    if (action == u"rippleDeleteSelected") {
        const auto editable = index.editableTargets(selected, true, true);
        std::vector<const st::Clip*> removed;
        for (std::size_t i = 0; i < index.clipCount(); ++i) {
            if (editable.contains(index.clipAt(i).id)) { removed.push_back(&index.clipAt(i)); }
        }
        if (removed.empty()) { return {}; }
        const auto survivors = st::removeReleasingGroups(work, editable);
        const auto options = optionsOf(index, state, tracksOf(removed));
        return {st::rootOf(root, st::rippleDelete(root, removed, survivors, options)), {}};
    }
    if (action == u"resolveDropAction") {
        const auto mode = p.value("mode").toString();
        if (mode == u"overlap") { return {}; }
        const auto locked = index.lockedTargetIds();
        IdSet moved;
        for (const auto& id : selected) {
            if (!locked.contains(id)) { moved.insert(id); }
        }
        if (moved.empty()) { return {}; }
        std::vector<const st::Clip*> movedClips;
        for (std::size_t i = 0; i < index.clipCount(); ++i) {
            if (moved.contains(index.clipAt(i).id)) { movedClips.push_back(&index.clipAt(i)); }
        }
        auto options = optionsOf(index, state, tracksOf(movedClips));
        options.lockedClipIds = locked;
        const auto result = st::resolveDrop(root, work, moved, mode, options);
        if (!mediaOwnersKept(work, result, st::mediaOwnerIds(*root))) { return {}; }
        return {st::rootOf(root, result), {}};
    }
    if (action == u"closeGapAt") {
        const auto track = p.value("trackId").toString();
        const auto options = optionsOf(index, state, {track});
        return {st::rootOf(root, st::closeGap(root, work, track, p.value("timeMs").toDouble(), options)), {}};
    }
    if (action == u"removeRange") { return removeRange(root, state, p); }
    return {};
}

} // namespace nt::edit::registry
