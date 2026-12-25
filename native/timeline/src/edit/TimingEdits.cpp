#include "edit/TimingEdits.h"

#include "edit/EditActions.h"
#include "edit/MusicTypedClip.h"
#include "edit/StructureEdits.h"
#include "edit/TypedEdits.h"
#include "model/DocumentFields.h"

#include <QHash>
#include <QJsonArray>

#include <algorithm>
#include <cmath>
#include <limits>
#include <vector>

namespace nt::edit::timing {

namespace {
using schema::TimelineClip;
using app::EditResult;

EditResult result(const ClipChanges& changes) { return {changes.commit(), {}}; }

// EditActions.cpp canMoveToTrack: an empty target keeps the track. Otherwise
// the first track with the id must be unlocked and take the clip's type.
bool canMoveToTrack(const DocIndex& index, const TimelineClip& clip, const QString& toTrackId) {
    if (toTrackId.isEmpty() || toTrackId == clip.trackIdOr()) { return true; }
    const auto* track = index.track(toTrackId);
    return track && !track->lockedOr() && clipFitsTrack(clip, *track);
}

bool anyLockedTrack(const DocIndex& index, const QString& trackId) {
    if (trackId.isEmpty()) { return false; }
    return std::any_of(index.doc().tracks.begin(), index.doc().tracks.end(), [&](const auto& track) {
        return track->idOr() == trackId && track->lockedOr();
    });
}

double minStartOf(const DocIndex& index, const IdSet& ids, double start) {
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        if (ids.count(index.clipAt(i).id)) { start = std::min(start, index.clipAt(i).startMsOr()); }
    }
    return start;
}

void shiftStart(ClipChanges& changes, std::size_t i, double deltaMs, bool clampAtZero) {
    auto clip = changes.clip(i);
    const double start = clip.startMsOr() + deltaMs;
    setClipStartMs(clip, clampAtZero ? std::max(0.0, start) : start);
    changes.set(i, std::move(clip));
}

void retrack(ClipChanges& changes, const QString& id, const QString& trackId) {
    for (std::size_t i = 0; i < changes.index().clipCount(); ++i) {
        if (changes.index().clipAt(i).id != id) { continue; }
        auto clip = changes.clip(i);
        setClipTrackId(clip, trackId);
        changes.set(i, std::move(clip));
    }
}

// ── move ──

EditResult moveClip(const DocIndex& index, const QJsonObject& p, Mode mode) {
    const auto id = p.value(u"clipId").toString();
    const double delta = p.value(u"deltaMs").toDouble();
    const auto toTrack = p.value(u"toTrackId").toString();
    const bool linked = p.value(u"linked").toBool(true);
    if (mode.groups && anyLockedTrack(index, toTrack)) { return {}; }
    const auto at = index.clipIndex(id);
    if (!at) { return {}; }
    const auto& clip = index.clipAt(*at);
    ClipChanges changes(index);
    if (isGroupClip(clip)) {
        // GroupOps moveGroup: the group, its descendants and their links.
        if (!mode.groups || !index.editable(id, linked, true)) { return {}; }
        const IdSet moving = index.moveUnitIds({id}, linked);
        const double start = clip.startMsOr();
        const double applied = std::max(std::max(0.0, start + delta) - start, -minStartOf(index, moving, start));
        if (applied != 0) {
            for (std::size_t i = 0; i < index.clipCount(); ++i) {
                if (moving.count(index.clipAt(i).id)) { shiftStart(changes, i, applied, true); }
            }
        }
        if (!toTrack.isEmpty()) { retrack(changes, id, toTrack); }
        return result(changes);
    }
    // EditActions moveClip.
    if (!index.editable(id, linked, true) || !canMoveToTrack(index, clip, toTrack)) { return {}; }
    const double start = clip.startMsOr();
    double newStart = std::max(0.0, start + delta);
    double applied = newStart - start;
    const QString link = clipLinkId(clip);
    if (!link.isEmpty() && linked) {
        applied = std::max(applied, -minStartOf(index, index.moveUnitIds({id}, linked), start));
        newStart = start + applied;
    }
    auto moved = clip;
    setClipStartMs(moved, newStart);
    if (!toTrack.isEmpty()) { setClipTrackId(moved, toTrack); }
    changes.set(*at, std::move(moved));
    if (linked && !link.isEmpty()) {
        for (std::size_t j = 0; j < index.clipCount(); ++j) {
            if (j != *at && clipLinkId(index.clipAt(j)) == link) { shiftStart(changes, j, applied, true); }
        }
    }
    return result(changes);
}

EditResult moveSelectedClips(const QString& name, const DocIndex& index, const QJsonObject& p, Mode mode) {
    const auto id = p.value(u"clipId").toString();
    const bool linked = p.value(u"linked").toBool(true);
    double delta = p.value(u"deltaMs").toDouble();
    if (name == u"nudge" && p.contains(u"frames")) {
        const auto* primary = index.clip(id);
        if (!primary) { return {}; }
        const double start = primary->startMsOr();
        delta = frameStepMs(start, p.value(u"frames").toDouble(), index.doc().fpsOr(30)) - start;
    }
    const QString targetTrack = name == u"nudge" ? QString() : p.value(u"toTrackId").toString();
    const QStringList selected = selectionIds(p);
    const IdSet selectedSet(selected.begin(), selected.end());
    bool selectedGroup = false;
    for (std::size_t i = 0; i < index.clipCount() && !selectedGroup; ++i) {
        selectedGroup = selectedSet.count(index.clipAt(i).id) && isGroupClip(index.clipAt(i));
    }
    const bool groupPath = mode.groups && selectedGroup;
    IdSet candidates;
    for (const auto& sid : selectedSet) {
        const auto* c = index.clip(sid);
        if (groupPath || !c || !isGroupClip(*c)) { candidates.insert(sid); }
    }
    const IdSet editable = index.editableTargets(candidates, linked, true);
    QString effective;
    if (editable.count(id)) {
        effective = id;
    } else if (targetTrack.isEmpty()) {
        // The first editable id in selection order (a JavaScript Set keeps it).
        for (const auto& sid : selected) {
            if (editable.count(sid)) {
                effective = sid;
                break;
            }
        }
    }
    const auto at = index.clipIndex(effective);
    if (!at) { return {}; }
    if (groupPath ? anyLockedTrack(index, targetTrack) : !canMoveToTrack(index, index.clipAt(*at), targetTrack)) {
        return {};
    }
    QStringList roots;
    for (const auto& sid : selected) {
        if (editable.count(sid)) { roots.append(sid); }
    }
    const IdSet moving = index.moveUnitIds(roots, linked);
    const double applied = std::max(delta, -minStartOf(index, moving, index.clipAt(*at).startMsOr()));
    ClipChanges changes(index);
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        if (!moving.count(index.clipAt(i).id)) { continue; }
        shiftStart(changes, i, applied, false);
        if (index.clipAt(i).id == effective && !targetTrack.isEmpty()) {
            auto clip = changes.clip(i);
            setClipTrackId(clip, targetTrack);
            changes.set(i, std::move(clip));
        }
    }
    return result(changes);
}

// ── trim ──

// GroupOps clampToWindow: a child trimmed into the group's window, kept whole when it cannot fit.
TimelineClip clampToWindow(const TimelineClip& clip, double startMs, double endMs) {
    try {
        auto next = clip;
        if (next.startMsOr() < startMs) { next = trimClip(next, QStringLiteral("start"), next.startMsOr() - startMs); }
        const double overhang = clipEndMs(next) - endMs;
        if (overhang > 0) { next = trimClip(next, QStringLiteral("end"), -overhang); }
        return next;
    } catch (const OpError&) {
        return clip;
    }
}

// GroupOps trimGroup. Throws `OpError` when the group itself cannot trim.
void trimGroup(ClipChanges& changes, std::size_t at, const QString& edge, double deltaMs) {
    const auto& index = changes.index();
    const auto trimmed = trimClip(index.clipAt(at), edge, deltaMs);
    const IdSet descendants = index.groupDescendantIds(index.clipAt(at).id);
    const double start = trimmed.startMsOr();
    const double end = clipEndMs(trimmed);
    changes.set(at, trimmed);
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        if (i != at && descendants.count(index.clipAt(i).id)) { changes.set(i, clampToWindow(index.clipAt(i), start, end)); }
    }
}

// EditActions trimLinked: the clip and its link group trim together or not at all.
EditResult trimLinked(const DocIndex& index, std::size_t at, const QString& edge, double deltaMs,
                      std::optional<double> maxSourceMs, bool linked) {
    const auto& clip = index.clipAt(at);
    if (isGroupClip(clip)) { return {}; }
    const QString link = linked ? clipLinkId(clip) : QString();
    ClipChanges changes(index);
    try {
        changes.set(at, trimClip(clip, edge, deltaMs, maxSourceMs));
        if (!link.isEmpty()) {
            for (std::size_t i = 0; i < index.clipCount(); ++i) {
                const auto& c = index.clipAt(i);
                if (c.id != clip.id && clipLinkId(c) == link) { changes.set(i, trimClip(c, edge, deltaMs)); }
            }
        }
    } catch (const OpError&) {
        return {};
    }
    return result(changes);
}

EditResult trimEdge(const QString& name, const DocIndex& index, const QJsonObject& p, Mode mode) {
    const auto id = p.value(u"clipId").toString();
    const bool linked = p.value(u"linked").toBool(true);
    const double delta = p.value(u"deltaMs").toDouble();
    const auto maximum = maxSourceDurationMs(p);
    const bool start = name == u"trimClipStart";
    const auto at = index.clipIndex(id);
    if (!at || !index.editable(id, linked, true)) { return {}; }
    const auto& clip = index.clipAt(*at);
    if (mode.groups && isGroupClip(clip)) {
        ClipChanges changes(index);
        try {
            trimGroup(changes, *at, start ? QStringLiteral("start") : QStringLiteral("end"),
                      start ? delta : clampEndTrimDeltaToSource(clip, delta, maximum));
        } catch (const OpError&) {
            return {};
        }
        return result(changes);
    }
    if (!start) {
        return trimLinked(index, *at, QStringLiteral("end"), clampEndTrimDeltaToSource(clip, delta, maximum), maximum, linked);
    }
    // A looped clip trims its head through the music trim, which unrolls the loop.
    const QString link = linked ? clipLinkId(clip) : QString();
    bool hasLoop = false;
    for (std::size_t i = 0; i < index.clipCount() && !hasLoop; ++i) {
        const auto& c = index.clipAt(i);
        hasLoop = (c.id == id || (!link.isEmpty() && clipLinkId(c) == link)) && isLooped(c);
    }
    if (hasLoop) {
        try {
            const QJsonObject trim{{QStringLiteral("clipId"), id},
                                   {QStringLiteral("startMs"), clip.startMsOr() - delta},
                                   {QStringLiteral("linked"), linked}};
            return {trimMusicClip(index.root(), trim, mode.gridOffset ? std::nullopt : std::optional<double>(0.0)), {}};
        } catch (const OpError&) {
            return {};
        }
    }
    return trimLinked(index, *at, QStringLiteral("start"), delta, std::nullopt, linked);
}

// ── ripple trim ──

// A ripple head trim keeps the clip parked, so extending a head past zero still
// reveals source: trim it as if it started at deltaMs (web rippleTrim).
TimelineClip parkedForHeadTrim(const TimelineClip& clip, const QString& edge, double deltaMs) {
    if (edge != u"start" || deltaMs <= clip.startMsOr()) { return clip; }
    TimelineClip subject = clip;
    setClipStartMs(subject, deltaMs);
    return subject;
}

// rippleEdit.ts rippleTrim. Throws `OpError` when a trim fails or the ripple would split a link.
void rippleTrim(ClipChanges& changes, std::size_t at, const QString& edge, double deltaMs,
                const RippleOptions& options, std::optional<double> maxSourceMs) {
    const auto& index = changes.index();
    const auto& clip = index.clipAt(at);
    const IdSet group = index.linkGroupIds(clip, options.followLinks);
    const double oldEndMs = clipEndMs(clip);
    double trimmedDuration = clip.durationMsOr();
    if (group.size() <= 1) {
        auto next = trimClip(parkedForHeadTrim(clip, edge, deltaMs), edge, deltaMs, maxSourceMs);
        if (edge == u"start") { setClipStartMs(next, clip.startMsOr()); }
        trimmedDuration = next.durationMsOr();
        changes.set(at, std::move(next));
    } else {
        for (std::size_t i = 0; i < index.clipCount(); ++i) {
            const auto& c = index.clipAt(i);
            if (!group.count(c.id)) { continue; }
            auto next = trimClip(parkedForHeadTrim(c, edge, deltaMs), edge, deltaMs,
                                 c.id == clip.id ? maxSourceMs : std::nullopt);
            if (edge == u"start") { setClipStartMs(next, c.startMsOr()); }
            if (c.id == clip.id) { trimmedDuration = next.durationMsOr(); }
            changes.set(i, std::move(next));
        }
    }
    if (!planShift(changes, oldEndMs, trimmedDuration - clip.durationMsOr(), group, options)) {
        throw OpError("rippleTrim: the ripple would separate linked clips");
    }
}

IdSet idSet(const QJsonValue& value) {
    IdSet ids;
    for (const auto& id : value.toArray()) { ids.insert(id.toString()); }
    return ids;
}

EditResult rippleTrimEdge(const QString& name, const DocIndex& index, const QJsonObject& p, Mode mode) {
    const auto id = p.value(u"clipId").toString();
    const bool linked = p.value(u"linked").toBool(true);
    double delta = p.value(u"deltaMs").toDouble();
    const auto maximum = maxSourceDurationMs(p);
    const bool start = name == u"rippleTrimClipStart";
    const auto at = index.clipIndex(id);
    if (!at) { return {}; }
    const auto& clip = index.clipAt(*at);
    const bool group = isGroupClip(clip);
    if ((group && !mode.groups) || !index.editable(id, linked, true)) { return {}; }
    if (!start) { delta = clampEndTrimDeltaToSource(clip, delta, maximum); }
    RippleOptions options;
    options.followLinks = linked;
    options.lockedClipIds = index.lockedTargetIds();
    // The tracks of the edited clips stay sync-locked (TargetingEdits.cpp rippleFrozenTrackIds).
    IdSet edited;
    const QString link = clipLinkId(clip);
    if (!linked || link.isEmpty()) {
        edited.insert(clip.trackIdOr());
    } else {
        for (std::size_t i = 0; i < index.clipCount(); ++i) {
            const auto& c = index.clipAt(i);
            if (c.id == id || clipLinkId(c) == link) { edited.insert(c.trackIdOr()); }
        }
    }
    const IdSet syncOff = !mode.syncLock ? IdSet{}
        : idSet(p.contains(u"syncLockOffTrackIds") ? p.value(u"syncLockOffTrackIds")
                                                   : index.doc().extras.value(u"syncLockOffTrackIds"));
    for (const auto& track : index.doc().tracks) {
        const auto trackId = track->idOr();
        if (track->lockedOr() || (syncOff.count(trackId) && !edited.count(trackId))) { options.lockedTrackIds.insert(trackId); }
    }
    ClipChanges changes(index);
    try {
        rippleTrim(changes, *at, start ? QStringLiteral("start") : QStringLiteral("end"), delta, options,
                   start && !group ? std::nullopt : maximum);
    } catch (const OpError&) {
        return {};
    }
    return result(changes);
}

// ── roll ──

// ClipOps findRollNeighbour: the first clip on the track whose far edge meets the cut.
std::optional<std::size_t> rollNeighbour(const DocIndex& index, const TimelineClip& clip, const QString& edge) {
    const bool end = edge == u"end";
    const double cutMs = end ? clipEndMs(clip) : clip.startMsOr();
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        const auto& c = index.clipAt(i);
        if (c.id != clip.id && c.trackIdOr() == clip.trackIdOr() &&
            std::abs((end ? c.startMsOr() : clipEndMs(c)) - cutMs) <= 1) {
            return i;
        }
    }
    return std::nullopt;
}

EditResult rollClipEdge(const DocIndex& index, const QJsonObject& p, Mode mode) {
    const auto id = p.value(u"clipId").toString();
    const auto edge = p.value(u"edge").toString();
    const bool linked = p.value(u"linked").toBool(true);
    const auto at = index.clipIndex(id);
    if (!at) { return {}; }
    const auto& clip = index.clipAt(*at);
    const auto n = rollNeighbour(index, clip, edge);
    if (!n) { return {}; }
    const auto& neighbour = index.clipAt(*n);
    if (!mode.groups && (isGroupClip(clip) || isGroupClip(neighbour))) { return {}; }
    const IdSet editable = index.editableTargets(IdSet{clip.id, neighbour.id}, linked, false);
    if (!editable.count(clip.id) || !editable.count(neighbour.id)) { return {}; }
    const double delta = clampEndTrimDeltaToSource(edge == u"end" ? clip : neighbour, p.value(u"deltaMs").toDouble(),
                                                   maxSourceDurationMs(p));
    // ClipOps rollEdit: the left side grows its end and the right side gives up its head.
    const auto& left = edge == u"end" ? clip : neighbour;
    const auto& right = edge == u"end" ? neighbour : clip;
    const IdSet leftIds = index.linkGroupIds(left, linked);
    const IdSet rightIds = index.linkGroupIds(right, linked);
    ClipChanges changes(index);
    try {
        for (std::size_t i = 0; i < index.clipCount(); ++i) {
            const auto& c = index.clipAt(i);
            if (leftIds.count(c.id)) {
                changes.set(i, trimClip(c, QStringLiteral("end"), delta));
            } else if (rightIds.count(c.id)) {
                changes.set(i, trimClip(c, QStringLiteral("start"), -delta));
            }
        }
    } catch (const OpError&) {
        return {};
    }
    return result(changes);
}

// The clip and, when linked, every clip whose `linkId` string equals its own (an empty one too).
IdSet stringLinkMembers(const DocIndex& index, const TimelineClip& clip, bool linked) {
    IdSet members{clip.id};
    if (linked && clip.linkId()) {
        for (std::size_t i = 0; i < index.clipCount(); ++i) {
            if (index.clipAt(i).linkId() == clip.linkId()) { members.insert(index.clipAt(i).id); }
        }
    }
    return members;
}

// ── rate stretch (clipSpeed.ts rateStretchClips) ──

EditResult rateStretchClip(const DocIndex& index, const QJsonObject& p) {
    const auto id = p.value(u"clipId").toString();
    const bool linked = p.value(u"linked").toBool(true);
    const auto at = index.clipIndex(id);
    if (!at || !index.editable(id, linked, false)) { return {}; }
    const auto& primary = index.clipAt(*at);
    const IdSet memberIds = stringLinkMembers(index, primary, linked);
    const double durationMs = p.value(u"durationMs").toDouble();
    std::vector<std::size_t> members;
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        if (memberIds.count(index.clipAt(i).id)) { members.push_back(i); }
    }
    if (!std::isfinite(durationMs) || durationMs <= 0 || std::any_of(members.begin(), members.end(), [&](std::size_t i) {
            return isGroupClip(index.clipAt(i)) || hasTimeRemap(index.clipAt(i));
        })) {
        return {};
    }
    const bool end = p.value(u"edge").toString() == u"end";
    double maxRatio = std::numeric_limits<double>::infinity();
    for (const std::size_t mi : members) {
        const auto& m = index.clipAt(mi);
        const double mEnd = clipEndMs(m);
        double roomMs = end ? std::numeric_limits<double>::infinity() : mEnd;
        for (std::size_t i = 0; i < index.clipCount(); ++i) {
            const auto& c = index.clipAt(i);
            if (c.trackIdOr() != m.trackIdOr() || memberIds.count(c.id)) { continue; }
            if (end && c.startMsOr() >= mEnd) {
                roomMs = std::min(roomMs, c.startMsOr() - m.startMsOr());
            } else if (!end && clipEndMs(c) <= m.startMsOr()) {
                roomMs = std::min(roomMs, mEnd - clipEndMs(c));
            }
        }
        maxRatio = std::min(maxRatio, std::max(1.0, roomMs / m.durationMsOr()));
    }
    const double speed = primary.speedMultiplierOr(1.0);
    const double minRatio = speed / RATE_STRETCH_MAX_SPEED;
    const double ratioCap = std::min(maxRatio, speed / RATE_STRETCH_MIN_SPEED);
    const double ratio = std::min(ratioCap, std::max(minRatio, durationMs / primary.durationMsOr()));
    if (std::abs(ratio - 1) < 1e-9) { return {}; }
    ClipChanges changes(index);
    for (const std::size_t mi : members) {
        const auto& m = index.clipAt(mi);
        auto retimed = m;
        setClipSpeedMultiplier(retimed, m.speedMultiplierOr(1.0) / ratio);
        const double newRate = sourceRate(retimed);
        const double nextDurationMs = std::max(1.0, m.durationMsOr() * ratio);
        setClipDurationMs(retimed, nextDurationMs);
        // Rounding can leave a start-edge stretch to 0 a hair below it.
        setClipStartMs(retimed, end ? m.startMsOr() : std::max(0.0, clipEndMs(m) - nextDurationMs));
        if (m.caption()) { setClipCaption(retimed, retimeCaption(m.caption()->get(), 0, sourceRate(m) / newRate)); }
        changes.set(mi, std::move(retimed));
    }
    return result(changes);
}

// ── slide (slideEdit.ts) ──

constexpr double TOUCH_MS = 1;
constexpr double MIN_NEIGHBOUR_MS = 1;

struct SlidePlan {
    std::optional<std::size_t> before;
    std::optional<std::size_t> after;
    double minDeltaMs = -std::numeric_limits<double>::infinity();
    double maxDeltaMs = std::numeric_limits<double>::infinity();
};

// The neighbours of one member: clips on its track that are not members, so a run of members slides as one.
SlidePlan planMember(const DocIndex& index, const TimelineClip& member, const IdSet& memberIds) {
    std::vector<std::size_t> others;
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        const auto& c = index.clipAt(i);
        if (c.trackIdOr() == member.trackIdOr() && !memberIds.count(c.id) && !isGroupClip(c)) { others.push_back(i); }
    }
    SlidePlan plan;
    const double start = member.startMsOr();
    const double end = clipEndMs(member);
    for (const std::size_t i : others) {
        if (!plan.before && std::abs(clipEndMs(index.clipAt(i)) - start) <= TOUCH_MS) { plan.before = i; }
    }
    for (const std::size_t i : others) {
        if (!plan.after && std::abs(index.clipAt(i).startMsOr() - end) <= TOUCH_MS) { plan.after = i; }
    }
    if (!plan.before) {
        double gapStartMs = 0;
        for (const std::size_t i : others) {
            if (clipEndMs(index.clipAt(i)) <= start + TOUCH_MS) { gapStartMs = std::max(gapStartMs, clipEndMs(index.clipAt(i))); }
        }
        plan.minDeltaMs = gapStartMs - start;
    }
    if (!plan.after) {
        double gapEndMs = std::numeric_limits<double>::infinity();
        for (const std::size_t i : others) {
            if (index.clipAt(i).startMsOr() >= end - TOUCH_MS) { gapEndMs = std::min(gapEndMs, index.clipAt(i).startMsOr()); }
        }
        plan.maxDeltaMs = gapEndMs - end;
    }
    return plan;
}

// A neighbour trims its tail when a member follows it and its head when a member precedes it.
struct NeighbourEdit {
    std::size_t index = 0;
    bool head = false;
    bool tail = false;
};

std::vector<NeighbourEdit> neighbourEdits(const std::vector<SlidePlan>& plans) {
    std::vector<NeighbourEdit> edits;
    const auto edit = [&edits](std::size_t index) -> NeighbourEdit& {
        for (auto& e : edits) {
            if (e.index == index) { return e; }
        }
        edits.push_back({index, false, false});
        return edits.back();
    };
    for (const auto& plan : plans) {
        if (plan.before) { edit(*plan.before).tail = true; }
        if (plan.after) { edit(*plan.after).head = true; }
    }
    return edits;
}

TimelineClip trimNeighbour(const TimelineClip& clip, const NeighbourEdit& edit, double delta) {
    if (!edit.head) { return trimClip(clip, QStringLiteral("end"), delta); }
    if (!edit.tail) { return trimClip(clip, QStringLiteral("start"), -delta); }
    // Grow first so a shared neighbour can move farther than its own length.
    // Slice animations once from the original curve, never an intermediate window.
    auto withoutAnimations = clip;
    withoutAnimations.animations.reset();
    schema::dropExtrasKey(withoutAnimations.extras, QStringLiteral("animations"));
    const auto grown = trimClip(withoutAnimations, delta > 0 ? QStringLiteral("end") : QStringLiteral("start"), std::abs(delta));
    auto trimmed = trimClip(grown, delta > 0 ? QStringLiteral("start") : QStringLiteral("end"), -std::abs(delta));
    if (clip.animations) {
        trimmed.animations = resliceSourceAnimations(*clip.animations, clipInPointMs(trimmed), clipOutPointMs(trimmed),
                                                     trimmed.durationMsOr());
    }
    return trimmed;
}

double slideDeltaLimit(const DocIndex& index, const std::vector<std::size_t>& members, const std::vector<SlidePlan>& plans,
                       double deltaMs) {
    if (members.empty()) { return 0; }
    for (const std::size_t m : members) {
        if (isGroupClip(index.clipAt(m)) || hasTimeRemap(index.clipAt(m))) { return 0; }
    }
    for (const auto& plan : plans) {
        if ((plan.before && hasTimeRemap(index.clipAt(*plan.before))) || (plan.after && hasTimeRemap(index.clipAt(*plan.after)))) {
            return 0;
        }
    }
    double minDeltaMs = -std::numeric_limits<double>::infinity();
    double maxDeltaMs = std::numeric_limits<double>::infinity();
    for (const auto& plan : plans) {
        minDeltaMs = std::max(minDeltaMs, plan.minDeltaMs);
        maxDeltaMs = std::min(maxDeltaMs, plan.maxDeltaMs);
    }
    for (const auto& edit : neighbourEdits(plans)) {
        const auto& clip = index.clipAt(edit.index);
        const double rate = sourceRate(clip);
        if (edit.head) {
            minDeltaMs = std::max({minDeltaMs, -clipInPointMs(clip) / rate, -clip.startMsOr()});
            if (!edit.tail) { maxDeltaMs = std::min(maxDeltaMs, clip.durationMsOr() - MIN_NEIGHBOUR_MS); }
        }
        if (edit.tail && !edit.head) { minDeltaMs = std::max(minDeltaMs, MIN_NEIGHBOUR_MS - clip.durationMsOr()); }
    }
    if (minDeltaMs > maxDeltaMs) { return 0; }
    return std::min(maxDeltaMs, std::max(minDeltaMs, deltaMs));
}

EditResult slideClip(const DocIndex& index, const QJsonObject& p) {
    const auto id = p.value(u"clipId").toString();
    const auto at = index.clipIndex(id);
    if (!at) { return {}; }
    const IdSet memberIds = stringLinkMembers(index, index.clipAt(*at), p.value(u"linked").toBool(true));
    std::vector<std::size_t> members;
    std::vector<SlidePlan> plans;
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        if (!memberIds.count(index.clipAt(i).id)) { continue; }
        members.push_back(i);
        plans.push_back(planMember(index, index.clipAt(i), memberIds));
    }
    const double delta = slideDeltaLimit(index, members, plans, p.value(u"deltaMs").toDouble());
    if (delta == 0) { return {}; }
    ClipChanges changes(index);
    try {
        for (const std::size_t m : members) { shiftStart(changes, m, delta, false); }
        for (const auto& edit : neighbourEdits(plans)) {
            changes.set(edit.index, trimNeighbour(index.clipAt(edit.index), edit, delta));
        }
    } catch (const OpError&) {
        return {};
    }
    IdSet touched;
    for (const std::size_t i : changes.changedIndices()) { touched.insert(index.clipAt(i).id); }
    if (touched.empty()) { return {}; }
    const IdSet editable = index.editableTargets(touched, false, false);
    if (std::any_of(touched.begin(), touched.end(), [&](const QString& t) { return !editable.count(t); })) { return {}; }
    return result(changes);
}

// ── slip (useClipSourceSlip.ts planSlip) ──

struct SlipPatch {
    double inPointMs = 0;
    std::optional<double> outPointMs;
};

SlipPatch slipSourceWindow(const TimelineClip& clip, double sourceDeltaMs, std::optional<double> sourceDurationMs) {
    const double inPointMs = clipInPointMs(clip);
    const double spanMs = clipOutPointMs(clip) - inPointMs;
    const double maxInPointMs =
        sourceDurationMs ? std::max(0.0, *sourceDurationMs - spanMs) : std::numeric_limits<double>::infinity();
    SlipPatch patch;
    patch.inPointMs = std::min(maxInPointMs, std::max(0.0, inPointMs + sourceDeltaMs));
    if (clip.outPointMs) { patch.outPointMs = patch.inPointMs + spanMs; }
    return patch;
}

bool isAudioOrVideo(const TimelineClip& clip) {
    return clip.has(TimelineClip::Field::MediaType) &&
           (clip.mediaType == schema::TimelineClipMediaType::Video || clip.mediaType == schema::TimelineClipMediaType::Audio);
}

EditResult slipClip(const DocIndex& index, const QJsonObject& p) {
    const auto* primary = index.clip(p.value(u"clipId").toString());
    if (!primary || !isAudioOrVideo(*primary)) { return {}; }
    const bool linked = p.value(u"linked").toBool(true);
    std::vector<std::size_t> members;
    if (linked && primary->linkId()) {
        for (std::size_t i = 0; i < index.clipCount(); ++i) {
            if (index.clipAt(i).linkId() == primary->linkId()) { members.push_back(i); }
        }
    } else {
        members.push_back(*index.clipIndex(primary->id));
    }
    for (const std::size_t i : members) {
        const auto& c = index.clipAt(i);
        if (index.clipLocked(c) || hasTimeRemapKey(c) || !isAudioOrVideo(c)) { return {}; }
    }
    const auto wanted = slipSourceWindow(*primary, p.value(u"sourceDeltaMs").toDouble(), maxSourceDurationMs(p));
    const double appliedTimelineMs = (wanted.inPointMs - clipInPointMs(*primary)) / sourceRate(*primary);
    ClipChanges changes(index);
    for (const std::size_t i : members) {
        const auto& c = index.clipAt(i);
        const auto patch = c.id == primary->id ? wanted : slipSourceWindow(c, appliedTimelineMs * sourceRate(c), std::nullopt);
        if (std::abs(patch.inPointMs - (clipInPointMs(c) + appliedTimelineMs * sourceRate(c))) > 1e-6) { return {}; }
        // applyPatches: each patch goes to every clip with the member's id.
        for (std::size_t j = 0; j < index.clipCount(); ++j) {
            if (index.clipAt(j).id != c.id) { continue; }
            auto next = changes.clip(j);
            setClipInPointMs(next, patch.inPointMs);
            if (patch.outPointMs) { setClipOutPointMs(next, *patch.outPointMs); }
            if (c.caption()) { setClipCaption(next, retimeCaption(c.caption()->get(), -appliedTimelineMs)); }
            changes.set(j, std::move(next));
        }
    }
    return result(changes);
}

// ── speed ──

double probeRate(const TimelineClip& clip, double speed) {
    auto probe = clip;
    setClipSpeedMultiplier(probe, speed);
    return sourceRate(probe);
}

// The start of each track's clips outside `ids`, sorted, read from `changes`.
QHash<QString, std::vector<double>> trackStarts(const ClipChanges& changes, const IdSet& ids) {
    QHash<QString, std::vector<double>> starts;
    for (std::size_t i = 0; i < changes.index().clipCount(); ++i) {
        const auto& c = changes.clip(i);
        if (!ids.count(c.id)) { starts[c.trackIdOr()].push_back(c.startMsOr()); }
    }
    for (auto& values : starts) { std::sort(values.begin(), values.end()); }
    return starts;
}

double nextStartAfter(const QHash<QString, std::vector<double>>& starts, const TimelineClip& clip) {
    const auto track = starts.constFind(clip.trackIdOr());
    if (track == starts.cend()) { return std::numeric_limits<double>::infinity(); }
    const auto next = std::upper_bound(track->begin(), track->end(), clip.startMsOr());
    return next == track->end() ? std::numeric_limits<double>::infinity() : *next;
}

// SpeedOperations retime: the members take the new speed, and all shrink by
// the largest overflow into a following clip.
void retime(ClipChanges& changes, const std::vector<std::size_t>& members, const IdSet& ids, double speed) {
    const auto& index = changes.index();
    const auto starts = trackStarts(changes, ids);
    double overflow = 0;
    for (const std::size_t i : members) {
        const auto& m = index.clipAt(i);
        const double target = m.durationMsOr() * sourceRate(m) / probeRate(m, speed);
        overflow = std::max(overflow, target - std::max(m.durationMsOr(), nextStartAfter(starts, m) - m.startMsOr()));
    }
    for (const std::size_t i : members) {
        const auto& m = index.clipAt(i);
        auto clip = m;
        setClipSpeedMultiplier(clip, speed);
        const double rate = sourceRate(clip);
        const double duration = std::max(1.0, m.durationMsOr() * sourceRate(m) / rate - overflow);
        setClipDurationMs(clip, duration);
        if (overflow > 0 && clip.outPointMs) { setClipOutPointMs(clip, clipInPointMs(clip) + duration * rate); }
        if (clip.caption()) { setClipCaption(clip, retimeCaption(m.caption()->get(), 0, sourceRate(m) / rate)); }
        for (std::size_t j = 0; j < index.clipCount(); ++j) {
            if (index.clipAt(j).id == m.id) { changes.set(j, clip); }
        }
    }
}

double payloadSpeed(const QJsonObject& p) { return p.value(u"speedMultiplier").toDouble(); }
}  // namespace

EditResult apply(const QString& name, const schema::Root& root, const QJsonObject& payload, Mode mode) {
    if (!root) { return {}; }
    const DocIndex index(root);
    if (name == u"moveClip") { return moveClip(index, payload, mode); }
    if (name == u"moveSelectedClips" || name == u"nudge") { return moveSelectedClips(name, index, payload, mode); }
    if (name == u"trimClipStart" || name == u"trimClipEnd") { return trimEdge(name, index, payload, mode); }
    if (name == u"rippleTrimClipStart" || name == u"rippleTrimClipEnd") { return rippleTrimEdge(name, index, payload, mode); }
    if (name == u"rollClipEdge") { return rollClipEdge(index, payload, mode); }
    if (name == u"rateStretchClip") { return rateStretchClip(index, payload); }
    if (name == u"slideClip") { return slideClip(index, payload); }
    if (name == u"slipClip") { return slipClip(index, payload); }
    return {};
}

EditResult builtinEdit(const QString& name, const schema::Root& root, const QJsonObject& payload) {
    return apply(name, root, payload, kBuiltin);
}

EditResult overrideEdit(const QString& name, const schema::Root& root, const QJsonObject& payload) {
    return apply(name, root, payload, kOverride);
}

schema::Root trimMusicClip(const schema::Root& root, const QJsonObject& p, std::optional<double> gridOffsetMs) {
    if (!root) { return {}; }
    const auto& doc = *root;
    const auto target = resolveResourceId(
        doc.clips, p.value(u"clipId").toString(p.value(u"clip").toString(p.value(u"target").toString())), QStringLiteral("clip"));
    const TimelineClip* clip = nullptr;
    for (const auto& row : doc.clips) {
        if (row->idOr() == target) {
            clip = &row.get();
            break;
        }
    }
    if (!clip) { throw OpError(("No clip: " + target).toStdString()); }
    if (sectionLocked(doc, *clip)) { throw OpError(("Clip is locked: " + clip->nameOr()).toStdString()); }
    const bool head = p.contains(u"startMs") && !p.contains(u"atBar") && !p.contains(u"endMs");
    if (p.contains(u"atBar") && p.contains(u"startMs")) { throw OpError("Send bar or millisecond positions, not both"); }
    if (p.contains(u"durationMs") && (head || p.contains(u"atBar") || p.contains(u"endMs"))) {
        throw OpError("Send durationMs or an edge position, not both");
    }
    const double at = head ? p.value(u"startMs").toDouble(-1)
                    : p.contains(u"durationMs") ? clip->startMsOr() + p.value(u"durationMs").toDouble()
                                                : structural::resolveMusicTime(doc, p, QStringLiteral("endMs"));
    const QString link = p.value(u"linked").toBool(true) ? clipLinkId(*clip) : QString();
    const double delta = head ? clip->startMsOr() - at : at - clipEndMs(*clip);
    const auto limit = maxSourceDurationMs(p);
    const double bpm = nt::doc::tempoBpm(doc);
    const double offset = gridOffsetMs.value_or(nt::doc::tempoOffsetMs(doc));
    const QString edge = head ? QStringLiteral("start") : QStringLiteral("end");
    std::vector<std::pair<std::size_t, std::vector<TimelineClip>>> edits;
    for (std::size_t i = 0; i < doc.clips.size(); ++i) {
        const auto& member = doc.clips[i].get();
        if (member.id != target && (link.isEmpty() || clipLinkId(member) != link)) { continue; }
        if (sectionLocked(doc, member)) { throw OpError(("Clip is locked: " + member.nameOr()).toStdString()); }
        const auto maximum = member.id == target ? limit : std::nullopt;
        const bool bakesQuantize = member.mediaTypeOr() == u"midi" && !member.pattern() &&
                                   !member.extras.contains(u"pattern") &&
                                   (member.quantize() || member.extras.contains(u"quantize"));
        std::vector<TimelineClip> pieces;
        if (head && (isLooped(member) || bakesQuantize)) {
            pieces = mclip::unrollClip(member, bpm, offset);
        } else {
            pieces.push_back(member);
        }
        if (pieces.empty()) { throw OpError("unrollClip produced no clips"); }
        pieces.front() = trimClip(pieces.front(), edge, delta, maximum);
        edits.emplace_back(i, std::move(pieces));
    }
    auto clips = doc.clips;
    bool changed = false;
    // From the end, so an unroll does not move the indices that are still to come.
    for (auto it = edits.rbegin(); it != edits.rend(); ++it) {
        auto& [index, pieces] = *it;
        if (pieces.size() == 1) {
            if (pieces.front() == doc.clips[index].get()) { continue; }
            clips = clips.set(index, schema::Box<TimelineClip>(std::move(pieces.front())));
        } else {
            clips = clips.erase(index);
            for (std::size_t k = 0; k < pieces.size(); ++k) {
                clips = clips.insert(index + k, schema::Box<TimelineClip>(std::move(pieces[k])));
            }
        }
        changed = true;
    }
    if (!changed) { return {}; }
    return std::make_shared<const schema::Document>(doc.withClips(std::move(clips)));
}

EditResult setClipSpeed(const schema::Root& root, const QJsonObject& p) {
    if (!root) { return {}; }
    const double speed = payloadSpeed(p);
    if (!std::isfinite(speed) || speed <= 0) { return {}; }
    // An empty `linkId` links like any other here (SpeedOperations.cpp forHelpers).
    const DocIndex index(root, EmptyLink::Link);
    const auto id = p.value(u"clipId").toString();
    const auto* primary = index.clip(id);
    const bool linked = p.value(u"linked").toBool(root->extras.value(u"linkedSelection").toBool(true));
    if (!primary || isGroupClip(*primary) || !index.editable(id, linked, false)) { return {}; }
    const QJsonValue link = linkIdValue(*primary);
    std::vector<std::size_t> members;
    IdSet ids;
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        const auto& c = index.clipAt(i);
        if (c.id != id && !(linked && !link.isUndefined() && linkIdValue(c) == link)) { continue; }
        if (hasTimeRemap(c)) { return {}; }
        members.push_back(i);
        ids.insert(c.id);
    }
    ClipChanges changes(index);
    if (p.value(u"ripple").toBool()) {
        double growth = -std::numeric_limits<double>::infinity();
        double from = -std::numeric_limits<double>::infinity();
        IdSet editedTracks;
        for (const std::size_t i : members) {
            const auto& m = index.clipAt(i);
            growth = std::max(growth, m.durationMsOr() * sourceRate(m) / probeRate(m, speed) - m.durationMsOr());
            from = std::max(from, clipEndMs(m));
            editedTracks.insert(m.trackIdOr());
        }
        RippleOptions options;
        options.lockedTrackIds = index.lockedTrackIds();
        const auto off = p.value(u"syncLockOffTrackIds").isArray() ? p.value(u"syncLockOffTrackIds")
                                                                   : root->extras.value(u"syncLockOffTrackIds");
        for (const auto& track : idSet(off)) {
            if (!editedTracks.count(track)) { options.lockedTrackIds.insert(track); }
        }
        options.lockedClipIds = index.lockedTargetIds();
        if (!planShift(changes, from, growth, ids, options)) { return {}; }
    }
    retime(changes, members, ids, speed);
    return result(changes);
}

EditResult setClipsSpeed(const schema::Root& root, const QJsonObject& p) {
    if (!root) { return {}; }
    const IdSet ids = idSet(p.value(u"clipIds"));
    std::vector<std::pair<double, QString>> ordered;
    for (const auto& row : root->clips) {
        if (ids.count(row->id)) { ordered.emplace_back(row->startMsOr(), row->id); }
    }
    std::stable_sort(ordered.begin(), ordered.end(), [](const auto& a, const auto& b) { return a.first > b.first; });
    schema::Root current = root;
    for (const auto& [start, id] : ordered) {
        auto single = p;
        single.insert(QStringLiteral("clipId"), id);
        if (auto next = setClipSpeed(current, single).root) { current = std::move(next); }
    }
    return {current == root ? schema::Root{} : current, {}};
}

EditResult setClipSpeedInspector(const schema::Root& root, const QJsonObject& p) {
    if (!root) { return {}; }
    const DocIndex index(root);
    const auto id = p.value(u"clipId").toString();
    const double speed = p.value(u"speedMultiplier").toDouble(p.value(u"speed").toDouble());
    const auto* primary = index.clip(id);
    const bool linked = p.value(u"linked").toBool(true);
    if (!primary || isGroupClip(*primary) || !std::isfinite(speed) || speed <= 0) { return {}; }
    // Speed follows one link unit and never descends into groups.
    const QString link = clipLinkId(*primary);
    std::vector<std::size_t> members;
    IdSet ids;
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        const auto& c = index.clipAt(i);
        if (c.id != id && !(linked && !link.isEmpty() && clipLinkId(c) == link)) { continue; }
        if (index.clipLocked(c) || hasTimeRemap(c)) { return {}; }
        members.push_back(i);
        ids.insert(c.id);
    }
    ClipChanges changes(index);
    retime(changes, members, ids, speed);
    return result(changes);
}

}  // namespace nt::edit::timing
