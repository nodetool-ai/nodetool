#include "edit/StructureEdits.h"

#include "edit/MusicTypedClip.h"
#include "edit/SplitSelectionEdit.h"

#include "music/MusicPlan.h"

#include <QDebug>
#include <QHash>

#include <algorithm>
#include <cmath>
#include <limits>
#include <map>

namespace nt::edit::structural {

namespace {
using ClipField = schema::TimelineClip::Field;

struct Range {
    double startMs;
    double endMs;
};

// ClipOps.cpp mergeRanges.
std::vector<Range> mergeRanges(std::vector<Range> ranges) {
    std::stable_sort(ranges.begin(), ranges.end(), [](const Range& a, const Range& b) { return a.startMs < b.startMs; });
    std::vector<Range> out;
    for (const Range& r : ranges) {
        if (!out.empty() && r.startMs <= out.back().endMs) {
            out.back().endMs = std::max(out.back().endMs, r.endMs);
        } else {
            out.push_back(r);
        }
    }
    return out;
}

bool sameClip(const ClipBox& a, const ClipBox& b) { return &a.get() == &b.get() || a.get() == b.get(); }

// dropResolve.ts movedWithDependants.
IdSet movedWithDependants(const Work& clips, const IdSet& movedIds) {
    QHash<QString, std::vector<QString>> children;
    for (const auto& box : clips) {
        const auto parent = box->parentIdOr();
        if (!parent.isEmpty()) { children[parent].push_back(box->id); }
    }
    const auto descendants = [&](const QString& groupId) {
        IdSet found;
        std::vector<QString> queue{groupId};
        while (!queue.empty()) {
            const QString id = queue.back();
            queue.pop_back();
            for (const auto& child : children.value(id)) {
                if (found.insert(child).second) { queue.push_back(child); }
            }
        }
        return found;
    };
    IdSet out = movedIds;
    IdSet linkIds;
    IdSet expanded;
    bool grew = true;
    while (grew) {
        grew = false;
        for (const auto& box : clips) {
            const Clip& c = box.get();
            if (!out.count(c.id) || expanded.count(c.id)) { continue; }
            expanded.insert(c.id);
            if (!clipLinkId(c).isEmpty()) { linkIds.insert(clipLinkId(c)); }
            if (isGroupClip(c)) {
                for (const QString& d : descendants(c.id)) { out.insert(d); }
                grew = true;
            }
        }
        for (const auto& box : clips) {
            const QString link = clipLinkId(box.get());
            if (!link.isEmpty() && linkIds.count(link) && !out.count(box->id)) {
                out.insert(box->id);
                grew = true;
            }
        }
    }
    return out;
}

std::vector<Clip> unrollLoop(const Clip& clip, double bpm, double gridOffsetMs) {
    return mclip::unrollClip(clip, bpm, gridOffsetMs);
}

bool isMidiWithoutPattern(const Clip& clip) {
    return clip.mediaTypeOr() == u"midi" && !clip.pattern().has_value() && !clip.extras.contains(u"pattern");
}

// dropResolve.ts clearWindow.
std::vector<Clip> clearWindow(const Clip& source, double startMs, double endMs, double bpm, double gridOffsetMs) {
    const double cStart = source.startMsOr();
    const double cEnd = clipEndMs(source);
    if (cEnd <= startMs || cStart >= endMs) { return {source}; }
    Clip c = source;
    if (isMidiWithoutPattern(source)) {
        c = mclip::bakeRegionQuantize(source, bpm, gridOffsetMs);
    }
    if (cStart >= startMs && cEnd <= endMs) { return {}; }
    if (cStart < startMs && cEnd > endMs) {
        auto [head, rest] = splitClip(c, startMs, bpm, QStringLiteral("shorten"), gridOffsetMs);
        auto tail = splitClip(rest, endMs, bpm, QStringLiteral("shorten"), gridOffsetMs).second;
        return {std::move(head), std::move(tail)};
    }
    if (cStart < startMs) { return {trimClip(c, QStringLiteral("end"), startMs - cEnd)}; }
    return {trimClip(c, QStringLiteral("start"), -(endMs - cStart))};
}

Work resolveOverwrite(const schema::Root& base, const Work& clips, const IdSet& movedIds, const RippleOptions& options) {
    const IdSet movingIds = movedWithDependants(clips, movedIds);
    std::vector<Clip> movers;
    for (const auto& box : clips) {
        if (movingIds.count(box->id)) { movers.push_back(box.get()); }
    }
    if (movers.empty()) { return clips; }
    const auto editable = [&](const Clip& c) {
        return !movingIds.count(c.id) && !isGroupClip(c) && !options.lockedTrackIds.count(c.trackIdOr()) &&
               !options.lockedClipIds.count(c.id);
    };
    Work next = clips;
    for (const auto& m : movers) {
        const double mStart = m.startMsOr();
        const double mEnd = clipEndMs(m);
        std::vector<const Clip*> victims;
        for (const auto& box : next) {
            const Clip& c = box.get();
            if (c.trackIdOr() == m.trackIdOr() && editable(c) && clipEndMs(c) > mStart && c.startMsOr() < mEnd) {
                victims.push_back(&c);
            }
        }
        if (victims.empty()) { continue; }
        std::vector<std::pair<QString, std::vector<Clip>>> units;
        for (const Clip* v : victims) {
            const QString link = clipLinkId(*v);
            const QString key = link.isEmpty() ? QStringLiteral("clip:") + v->id : link;
            if (std::any_of(units.begin(), units.end(), [&](const auto& u) { return u.first == key; })) { continue; }
            std::vector<Clip> unit;
            if (link.isEmpty()) {
                unit.push_back(*v);
            } else {
                for (const auto& box : next) {
                    if (clipLinkId(box.get()) == link && editable(box.get())) { unit.push_back(box.get()); }
                }
            }
            units.emplace_back(key, std::move(unit));
        }
        std::map<QString, std::vector<Clip>> replaced;
        for (auto& [key, unit] : units) {
            std::vector<std::vector<Clip>> pieces;
            try {
                for (const auto& c : unit) { pieces.push_back(clearWindow(c, mStart, mEnd, options.bpm, options.gridOffsetMs)); }
            } catch (const OpError&) {
                continue;
            }
            const QString link = clipLinkId(unit.front());
            const bool cut = std::any_of(pieces.begin(), pieces.end(), [](const auto& p) { return p.size() == 2; });
            if (!link.isEmpty() && cut) {
                const QString headLinkId = newId();
                const QString tailLinkId = newId();
                for (auto& p : pieces) {
                    for (auto& piece : p) {
                        piece = withLinkId(std::move(piece), clipEndMs(piece) <= mStart ? headLinkId : tailLinkId);
                    }
                }
            }
            for (std::size_t i = 0; i < unit.size(); ++i) { replaced[unit[i].id] = std::move(pieces[i]); }
        }
        Work flat;
        flat.reserve(next.size());
        for (const auto& box : next) {
            const auto it = replaced.find(box->id);
            if (it == replaced.end()) {
                flat.push_back(box);
            } else if (it->second.size() == 1 && it->second.front() == box.get()) {
                flat.push_back(box);
            } else {
                for (auto& piece : it->second) { flat.emplace_back(std::move(piece)); }
            }
        }
        next = std::move(flat);
    }
    (void)base;
    return next;
}

Work resolveInsert(const schema::Root& base, const Work& clips, const IdSet& movedIds, const RippleOptions& options) {
    const IdSet movingIds = movedWithDependants(clips, movedIds);
    std::vector<const Clip*> movers;
    for (const auto& box : clips) {
        if (movingIds.count(box->id)) { movers.push_back(&box.get()); }
    }
    if (movers.empty()) { return clips; }
    double insertMs = std::numeric_limits<double>::infinity();
    double maxEnd = -std::numeric_limits<double>::infinity();
    IdSet moverTracks;
    for (const Clip* m : movers) {
        insertMs = std::min(insertMs, m->startMsOr());
        maxEnd = std::max(maxEnd, clipEndMs(*m));
        moverTracks.insert(m->trackIdOr());
    }
    const double spanMs = maxEnd - insertMs;
    const auto straddles = [&](const Clip& c) {
        return !movingIds.count(c.id) && c.startMsOr() < insertMs && clipEndMs(c) > insertMs;
    };
    const auto locked = [&](const Clip& c) {
        return options.lockedTrackIds.count(c.trackIdOr()) || options.lockedClipIds.count(c.id);
    };
    IdSet cutLinkIds;
    IdSet toCut;
    for (const auto& box : clips) {
        const Clip& c = box.get();
        if (moverTracks.count(c.trackIdOr()) && straddles(c)) {
            toCut.insert(c.id);
            if (!clipLinkId(c).isEmpty()) { cutLinkIds.insert(clipLinkId(c)); }
        }
    }
    for (const auto& box : clips) {
        const Clip& c = box.get();
        if (!clipLinkId(c).isEmpty() && cutLinkIds.count(clipLinkId(c)) && straddles(c)) { toCut.insert(c.id); }
    }
    std::vector<std::pair<QString, std::vector<Clip>>> units;
    for (const auto& box : clips) {
        const Clip& c = box.get();
        if (!toCut.count(c.id)) { continue; }
        const QString key = clipLinkId(c).isEmpty() ? QStringLiteral("clip:") + c.id : clipLinkId(c);
        auto it = std::find_if(units.begin(), units.end(), [&](const auto& u) { return u.first == key; });
        if (it != units.end()) {
            it->second.push_back(c);
        } else {
            units.emplace_back(key, std::vector<Clip>{c});
        }
    }
    std::map<QString, std::pair<Clip, Clip>> halves;
    for (const auto& [key, unit] : units) {
        if (std::any_of(unit.begin(), unit.end(), locked)) { continue; }
        std::vector<std::pair<Clip, Clip>> split;
        try {
            for (const auto& c : unit) { split.push_back(splitClip(c, insertMs, options.bpm, QStringLiteral("shorten"), options.gridOffsetMs)); }
        } catch (const OpError&) {
            continue;
        }
        if (!clipLinkId(unit.front()).isEmpty()) {
            const QString leftLinkId = newId();
            const QString rightLinkId = newId();
            for (auto& [l, r] : split) {
                l = withLinkId(std::move(l), leftLinkId);
                r = withLinkId(std::move(r), rightLinkId);
            }
        }
        for (std::size_t i = 0; i < unit.size(); ++i) { halves.insert_or_assign(unit[i].id, std::move(split[i])); }
    }
    Work cut;
    for (const auto& box : clips) {
        const auto it = halves.find(box->id);
        if (it == halves.end()) {
            cut.push_back(box);
        } else {
            cut.emplace_back(it->second.first);
            cut.emplace_back(it->second.second);
        }
    }
    auto shifted = shiftWork(base, cut, insertMs, spanMs, movingIds, options);
    return shifted ? *shifted : clips;
}
}  // namespace

// ── Work ──

Work workOf(const schema::Root& root) {
    Work work;
    if (!root) { return work; }
    work.reserve(root->clips.size());
    for (const auto& box : root->clips) { work.push_back(box); }
    return work;
}

schema::Root materialize(const schema::Root& base, const Work& work) {
    schema::Rows<Clip> rows;
    for (const auto& box : work) { rows = std::move(rows).push_back(box); }
    return std::make_shared<const schema::Document>(base->withClips(std::move(rows)));
}

schema::Root rootOf(const schema::Root& base, const Work& work) {
    bool same = work.size() == base->clips.size();
    for (std::size_t i = 0; same && i < work.size(); ++i) { same = sameClip(work[i], base->clips[i]); }
    return same ? schema::Root{} : materialize(base, work);
}

void keepEqualClipBoxes(schema::Document& next, const schema::Document& current) {
    QHash<QString, const ClipBox*> before;
    before.reserve(static_cast<qsizetype>(current.clips.size()));
    for (const auto& box : current.clips) { before.insert(box->id, &box); }
    schema::Rows<Clip> rows;
    bool kept = false;
    for (const auto& box : next.clips) {
        const auto* old = before.value(box->id);
        const bool same = old && &old->get() != &box.get() && old->get() == box.get();
        rows = std::move(rows).push_back(same ? *old : box);
        kept = kept || same;
    }
    if (kept) { next.clips = std::move(rows); }
}

schema::Root changedRoot(const schema::Root& base, const schema::Root& next) {
    return rootOf(base, workOf(next));
}

IdSet mediaOwnerIds(const schema::Document& doc) {
    IdSet owners;
    if (doc.mediaTracks()) {
        for (const auto& track : *doc.mediaTracks()) { owners.insert(track.clipId); }
    }
    return owners;
}

double tempoBpm(const schema::Document& doc) {
    if (doc.tempo()) {
        const auto& tempo = doc.tempo()->get();
        if (tempo.has(schema::TimelineTempo::Field::Bpm)) { return tempo.bpm; }
        return tempo.extras.value(u"bpm").toDouble(120);
    }
    return doc.extras.value(u"tempo").toObject().value(u"bpm").toDouble(120);
}

double tempoOffsetMs(const schema::Document& doc) {
    if (doc.tempo()) {
        const auto& tempo = doc.tempo()->get();
        if (tempo.has(schema::TimelineTempo::Field::OffsetMs)) { return tempo.offsetMs; }
        return tempo.extras.value(u"offsetMs").toDouble(0);
    }
    return doc.extras.value(u"tempo").toObject().value(u"offsetMs").toDouble(0);
}

// ── Clip fields ──

bool hasLinkKey(const Clip& clip) { return clip.linkId().has_value() || clip.extras.contains(u"linkId"); }

Clip withLinkId(Clip clip, const QString& linkId) {
    clip.editCold([&](auto& cold) { cold.linkId = linkId; });
    schema::dropExtrasKey(clip.extras, QStringLiteral("linkId"));
    return clip;
}

Clip withoutLinkId(Clip clip) {
    if (clip.linkId().has_value()) { clip.editCold([](auto& cold) { cold.linkId.reset(); }); }
    schema::dropExtrasKey(clip.extras, QStringLiteral("linkId"));
    return clip;
}

Clip withoutParentId(Clip clip) {
    if (clip.parentId().has_value()) { clip.editCold([](auto& cold) { cold.parentId.reset(); }); }
    schema::dropExtrasKey(clip.extras, QStringLiteral("parentId"));
    return clip;
}

Clip withParentId(Clip clip, const QString& parentId) {
    clip.editCold([&](auto& cold) { cold.parentId = parentId; });
    schema::dropExtrasKey(clip.extras, QStringLiteral("parentId"));
    return clip;
}

IdSet withoutGroups(const DocIndex& index, const IdSet& ids) {
    IdSet out;
    for (const QString& id : ids) {
        const auto* c = index.clip(id);
        if (!c || !isGroupClip(*c)) { out.insert(id); }
    }
    return out;
}

IdSet idsOf(const QStringList& list) { return IdSet(list.begin(), list.end()); }

// ── Removal ──

Work removeClipsLinkAware(const Work& work, const IdSet& ids) {
    IdSet affected;
    for (const auto& box : work) {
        if (ids.count(box->id) && !clipLinkId(box.get()).isEmpty()) { affected.insert(clipLinkId(box.get())); }
    }
    Work next;
    next.reserve(work.size());
    for (const auto& box : work) {
        if (!ids.count(box->id)) { next.push_back(box); }
    }
    if (!affected.empty()) {
        std::map<QString, int> counts;
        std::map<QString, std::size_t> lastIndex;
        for (std::size_t j = 0; j < next.size(); ++j) {
            const QString link = clipLinkId(next[j].get());
            if (link.isEmpty() || !affected.count(link)) { continue; }
            const int count = ++counts[link];
            if (count == 1) {
                lastIndex[link] = j;
            } else if (count == 2) {
                lastIndex.erase(link);
            }
        }
        for (const auto& [link, idx] : lastIndex) { next[idx] = ClipBox(withoutLinkId(next[idx].get())); }
    }
    return next;
}

Work removeReleasingGroups(const Work& work, const IdSet& ids) {
    IdSet parents;
    for (const auto& box : work) {
        if (ids.count(box->id) && isGroupClip(box.get())) { parents.insert(box->id); }
    }
    Work remaining = work;
    if (!parents.empty()) {
        for (auto& box : remaining) {
            if (parents.count(box->parentIdOr())) { box = ClipBox(withoutParentId(box.get())); }
        }
    }
    return removeClipsLinkAware(remaining, ids);
}

// ── Split ──

bool splitRefused(const Clip& clip, double atMs) {
    if (isGroupClip(clip)) { return true; }
    if (hasTimeRemap(clip) && !isHoldRemap(clip)) { return true; }
    return !std::isfinite(atMs) || atMs <= clip.startMsOr() || atMs >= clipEndMs(clip);
}

std::pair<Clip, Clip> splitClip(const Clip& clip, double atMs, double bpm, const QString& crossing, double gridOffsetMs) {
    return mclip::splitClip(clip, atMs, bpm, crossing, gridOffsetMs);
}

app::EditResult splitAtTime(const schema::Root& root, const QJsonObject& payload) {
    if (!root) { return {}; }
    const auto id = payload.value(u"clipId").toString();
    const DocIndex index(root);
    if (!index.editable(id, true, false)) { return {}; }
    const auto out = splitClipsLinkAware(workOf(root), payload.value(u"atMs").toDouble(), {id},
                                         mediaOwnerIds(*root), tempoBpm(*root),
                                         payload.value(u"crossing").toString(QStringLiteral("shorten")), 0);
    return {rootOf(root, out), {}};
}

app::EditResult splitSelectedAtPlayhead(const schema::Root& root, const QJsonObject& payload) {
    if (!root) { return {}; }
    const DocIndex index(root);
    const auto selected = selectionIds(payload);
    const IdSet selectedSet(selected.begin(), selected.end());
    const double timeMs = payload.value(u"timeMs").toDouble();
    QStringList requested;
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        const auto& clip = index.clipAt(i);
        const bool wanted = selectedSet.empty() ? !index.lockedTrackIds().count(clip.trackIdOr()) : selectedSet.count(clip.id) > 0;
        if (wanted && timeMs > clip.startMsOr() && timeMs < clipEndMs(clip)) { requested.append(clip.id); }
    }
    const IdSet targets = index.editableTargets(IdSet(requested.begin(), requested.end()), true, false);
    QStringList targetList;
    for (const auto& id : requested) {
        if (targets.count(id)) { targetList.append(id); }
    }
    const auto out = splitClipsLinkAware(workOf(root), timeMs, targetList, mediaOwnerIds(*root), tempoBpm(*root),
                                         payload.value(u"crossing").toString(QStringLiteral("shorten")), 0);
    return {rootOf(root, out), {}};
}

IdSet splitTargetIds(const Work& work, double atMs, const QStringList& targetIds, const IdSet& mediaOwners) {
    const auto contains = [&](const Clip& c) { return !isGroupClip(c) && atMs > c.startMsOr() && atMs < clipEndMs(c); };
    IdSet toSplit;
    const IdSet targets(targetIds.begin(), targetIds.end());
    IdSet affectedLinks;
    for (const auto& box : work) {
        const Clip& c = box.get();
        if (targets.count(c.id) && contains(c)) {
            toSplit.insert(c.id);
            if (!clipLinkId(c).isEmpty()) { affectedLinks.insert(clipLinkId(c)); }
        }
    }
    for (const auto& box : work) {
        const Clip& c = box.get();
        if (!clipLinkId(c).isEmpty() && affectedLinks.count(clipLinkId(c)) && contains(c)) { toSplit.insert(c.id); }
    }
    if (toSplit.empty()) { return {}; }
    for (const QString& id : toSplit) {
        if (mediaOwners.count(id)) { return {}; }
    }
    // A link unit splits whole or not at all.
    IdSet refusedLinks;
    IdSet refused;
    for (const auto& box : work) {
        const Clip& c = box.get();
        if (!toSplit.count(c.id) || !splitRefused(c, atMs)) { continue; }
        refused.insert(c.id);
        if (!clipLinkId(c).isEmpty()) { refusedLinks.insert(clipLinkId(c)); }
    }
    for (const auto& box : work) {
        const Clip& c = box.get();
        if (refused.count(c.id) || (!clipLinkId(c).isEmpty() && refusedLinks.count(clipLinkId(c)))) { toSplit.erase(c.id); }
    }
    return toSplit;
}

Work splitClipsLinkAware(const Work& work, double atMs, const QStringList& targetIds, const IdSet& mediaOwners,
                         double bpm, const QString& crossing, double gridOffsetMs) {
    const auto toSplit = splitTargetIds(work, atMs, targetIds, mediaOwners);
    if (toSplit.empty()) { return work; }
    Work prepared;
    QStringList preparedTargets;
    bool unrolled = false;
    for (const auto& id : toSplit) { preparedTargets.append(id); }
    for (const auto& box : work) {
        const Clip& c = box.get();
        const double period = c.loopLengthMsOr(0.0);
        if (toSplit.count(c.id) && period > 0 && period < c.durationMsOr()) {
            std::vector<Clip> pieces;
            try {
                pieces = unrollLoop(c, bpm, gridOffsetMs);
            } catch (const OpError&) {
                return work;
            }
            for (auto& piece : pieces) {
                preparedTargets.append(piece.id);
                prepared.emplace_back(std::move(piece));
            }
            unrolled = true;
        } else {
            prepared.push_back(box);
        }
    }
    if (unrolled) { return splitClipsLinkAware(prepared, atMs, preparedTargets, mediaOwners, bpm, crossing, gridOffsetMs); }
    std::map<QString, QString> leftLinkByGroup;
    std::map<QString, QString> rightLinkByGroup;
    const auto groupLink = [](std::map<QString, QString>& map, const QString& source) {
        auto it = map.find(source);
        if (it == map.end()) { it = map.emplace(source, newId()).first; }
        return it->second;
    };
    Work next;
    next.reserve(work.size() + toSplit.size());
    for (const auto& box : work) {
        const Clip& c = box.get();
        if (!toSplit.count(c.id)) {
            next.push_back(box);
            continue;
        }
        try {
            auto [left, right] = splitClip(c, atMs, bpm, crossing, gridOffsetMs);
            const QString link = clipLinkId(c);
            if (!link.isEmpty()) {
                left = withLinkId(std::move(left), groupLink(leftLinkByGroup, link));
                right = withLinkId(std::move(right), groupLink(rightLinkByGroup, link));
            } else {
                left = withoutLinkId(std::move(left));
                right = withoutLinkId(std::move(right));
            }
            next.emplace_back(std::move(left));
            next.emplace_back(std::move(right));
        } catch (const OpError&) {
            next.push_back(box);
        }
    }
    return next;
}

// ── Ripple ──

std::optional<Work> shiftWork(const schema::Root& base, const Work& work, double fromMs, double deltaMs,
                              const IdSet& excludeIds, const RippleOptions& options) {
    if (deltaMs == 0) { return work; }
    const auto root = materialize(base, work);
    const DocIndex index(root);
    ClipChanges changes(index);
    if (!planShift(changes, fromMs, deltaMs, excludeIds, options)) { return std::nullopt; }
    const auto next = changes.commit();
    return next ? workOf(next) : work;
}

Work rippleDelete(const schema::Root& base, const std::vector<const Clip*>& removed, const Work& survivors,
                  const RippleOptions& options) {
    std::vector<Range> ranges;
    for (const Clip* c : removed) { ranges.push_back({c->startMsOr(), clipEndMs(*c)}); }
    if (ranges.empty()) { return survivors; }
    auto spans = mergeRanges(std::move(ranges));
    std::reverse(spans.begin(), spans.end());
    Work next = survivors;
    for (const Range& span : spans) {
        auto shifted = shiftWork(base, next, span.endMs, span.startMs - span.endMs, {}, options);
        if (!shifted) { return survivors; }
        next = std::move(*shifted);
    }
    return next;
}

Work closeGap(const schema::Root& base, const Work& work, const QString& trackId, double atMs, const RippleOptions& options) {
    double prevEnd = 0;
    double nextStart = std::numeric_limits<double>::infinity();
    for (const auto& box : work) {
        const Clip& c = box.get();
        if (c.trackIdOr() != trackId) { continue; }
        const double end = clipEndMs(c);
        if (c.startMsOr() <= atMs && end > atMs) { return work; }
        if (end <= atMs) {
            prevEnd = std::max(prevEnd, end);
        } else {
            nextStart = std::min(nextStart, c.startMsOr());
        }
    }
    if (std::isinf(nextStart) || nextStart <= prevEnd) { return work; }
    auto shifted = shiftWork(base, work, nextStart, prevEnd - nextStart, {}, options);
    return shifted ? *shifted : work;
}

// ── Drop resolution ──

Work resolveDrop(const schema::Root& base, const Work& work, const IdSet& movedIds, const QString& mode,
                 const RippleOptions& options) {
    if (mode == u"overwrite") { return resolveOverwrite(base, work, movedIds, options); }
    if (mode == u"insert") { return resolveInsert(base, work, movedIds, options); }
    return work;
}

IdSet stateIds(const schema::Document& doc, const QJsonObject& payload, const QString& key) {
    IdSet ids;
    const QJsonValue value = payload.contains(key) ? payload.value(key) : doc.extras.value(key);
    for (const auto& id : value.toArray()) { ids.insert(id.toString()); }
    return ids;
}

RippleOptions payloadRippleOptions(const DocIndex& index, const QJsonObject& payload, const IdSet& editedTracks) {
    RippleOptions options;
    options.bpm = tempoBpm(index.doc());
    options.gridOffsetMs = tempoOffsetMs(index.doc());
    options.lockedTrackIds = index.lockedTrackIds();
    options.lockedClipIds = index.lockedTargetIds();
    const auto syncOff = stateIds(index.doc(), payload, QStringLiteral("syncLockOffTrackIds"));
    for (const auto& track : index.doc().tracks) {
        if (syncOff.count(track->idOr()) && !editedTracks.count(track->idOr())) { options.lockedTrackIds.insert(track->idOr()); }
    }
    options.followLinks = payload.value(u"linked").toBool(true);
    return options;
}

schema::Root settleDrop(const schema::Root& root, const QJsonObject& payload, const IdSet& requested, const QString& mode) {
    if (mode == u"overlap") { return {}; }
    const DocIndex index(root);
    const auto locked = index.lockedTargetIds();
    IdSet moved;
    IdSet editedTracks;
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        const Clip& c = index.clipAt(i);
        if (!requested.count(c.id) || locked.count(c.id)) { continue; }
        moved.insert(c.id);
        editedTracks.insert(c.trackIdOr());
    }
    if (moved.empty()) { return {}; }
    const auto options = payloadRippleOptions(index, payload, editedTracks);
    return rootOf(root, resolveDrop(root, workOf(root), moved, mode, options));
}

// ── Fresh clips ──

Clip newClip(const QString& id) {
    Clip clip;
    for (std::size_t f = 0; f <= static_cast<std::size_t>(ClipField::Versions); ++f) { clip.setOmitted(static_cast<ClipField>(f)); }
    clip = clip.withId(id);
    fillClipDefaults(clip);
    return clip;
}

void fillClipDefaults(Clip& clip) {
    // makeClip writes each default first, so a key that the clip holds (also an invalid one in `extras`) wins.
    const auto absent = [&](ClipField field, const char* key) { return !clip.has(field) && !clip.extras.contains(QLatin1String(key)); };
    if (absent(ClipField::TrackId, "trackId")) { clip = clip.withTrackId({}); }
    if (absent(ClipField::Name, "name")) { clip = clip.withName({}); }
    if (absent(ClipField::StartMs, "startMs")) { clip = clip.withStartMs(0); }
    if (absent(ClipField::DurationMs, "durationMs")) { clip = clip.withDurationMs(0); }
    if (absent(ClipField::MediaType, "mediaType")) { clip = clip.withMediaType(schema::TimelineClipMediaType::Video); }
    if (absent(ClipField::SourceType, "sourceType")) { clip = clip.withSourceType(schema::TimelineClipSourceType::Generated); }
    if (absent(ClipField::Status, "status")) { clip = clip.withStatus(schema::TimelineClipStatus::Draft); }
    if (absent(ClipField::Locked, "locked")) { clip = clip.withLocked(false); }
    if (absent(ClipField::Versions, "versions")) { clip = clip.withVersions({}); }
}

std::vector<Clip> cloneClips(const std::vector<Clip>& clips) {
    QHash<QString, int> groupCount;
    QHash<QString, QString> freshIds;
    std::vector<Clip> copies;
    copies.reserve(clips.size());
    for (const auto& clip : clips) {
        // The JSON clone fills the absent required keys with the defaults of makeClip.
        Clip copy = clip.withId(newId());
        fillClipDefaults(copy);
        freshIds.insert(clip.idOr(), copy.id);
        copies.push_back(std::move(copy));
        if (hasLinkKey(clip)) { ++groupCount[clip.linkIdOr()]; }
    }
    QHash<QString, QString> freshLinks;
    for (auto& clip : copies) {
        if (clip.parentId().has_value() || clip.extras.contains(u"parentId")) {
            const auto parent = freshIds.constFind(clip.parentIdOr());
            clip = parent == freshIds.cend() ? withoutParentId(std::move(clip)) : withParentId(std::move(clip), *parent);
        }
        const auto link = clip.linkIdOr();
        if (hasLinkKey(clip) && groupCount.value(link) >= 2) {
            if (!freshLinks.contains(link)) { freshLinks.insert(link, newId()); }
            clip = withLinkId(std::move(clip), freshLinks.value(link));
        } else {
            clip = withoutLinkId(std::move(clip));
        }
    }
    return copies;
}

// ── Audio crossfades (AudioCrossfade.cpp on typed rows) ──

namespace {
// Within this many ms two edges touch.
constexpr double TOUCH_MS = 1;

double tailHandleMs(const Clip& clip, std::optional<double> sourceDurationMs) {
    if (isHoldRemap(clip) || !sourceDurationMs) { return std::numeric_limits<double>::infinity(); }
    return std::max(0.0, (*sourceDurationMs - clipOutPointMs(clip)) / sourceRate(clip));
}
bool touching(const Clip& a, const Clip& b) {
    return a.id != b.id && a.trackIdOr() == b.trackIdOr() && std::abs(clipEndMs(a) - b.startMsOr()) <= TOUCH_MS;
}
void setFade(Clip& clip, bool in, double ms) {
    const auto shape = schema::ClipFadeShapeEnum::Plus3dB;
    if (in) {
        clip.fadeInMs = ms;
        clip.editCold([&](auto& cold) { cold.fadeInShape = shape; });
    } else {
        clip.fadeOutMs = ms;
        clip.editCold([&](auto& cold) { cold.fadeOutShape = shape; });
    }
    schema::dropExtrasKey(clip.extras, in ? QStringLiteral("fadeInMs") : QStringLiteral("fadeOutMs"));
    schema::dropExtrasKey(clip.extras, in ? QStringLiteral("fadeInShape") : QStringLiteral("fadeOutShape"));
}
}  // namespace

Work applyAudioCrossfades(const Work& work, const IdSet& clipIds, double durationMs, const CrossfadeOptions& options) {
    if (!(durationMs > 0)) { return work; }
    QHash<QString, Clip> next;
    const auto current = [&](const Clip& c) { return next.value(c.id, c); };
    const auto fade = [&](const Clip& c, bool in, double ms) {
        auto faded = current(c);
        setFade(faded, in, ms);
        next.insert(c.id, std::move(faded));
    };
    std::vector<const Clip*> audio;
    for (const auto& box : work) {
        if (box->mediaTypeOr() == u"audio") { audio.push_back(&box.get()); }
    }
    // Each cut once, even when both of its clips are chosen.
    std::map<QString, std::pair<const Clip*, const Clip*>> cuts;
    for (const Clip* clip : audio) {
        if (!clipIds.count(clip->id)) { continue; }
        const double span = std::floor(std::min(durationMs, clip->durationMsOr() / 2));
        const auto before = std::find_if(audio.begin(), audio.end(), [&](const Clip* c) { return touching(*c, *clip); });
        const auto after = std::find_if(audio.begin(), audio.end(), [&](const Clip* c) { return touching(*clip, *c); });
        if (before != audio.end()) {
            cuts[(*before)->id + '>' + clip->id] = {*before, clip};
        } else if (span > 0) {
            fade(*clip, true, span);
        }
        if (after != audio.end()) {
            cuts[clip->id + '>' + (*after)->id] = {clip, *after};
        } else if (span > 0) {
            fade(*clip, false, span);
        }
    }
    for (const auto& [key, cut] : cuts) {
        const auto a = current(*cut.first);
        const auto b = current(*cut.second);
        const double handleMs = !options.canExtend || options.canExtend(a)
            ? tailHandleMs(a, options.sourceDurationMs ? options.sourceDurationMs(a) : std::nullopt) : 0.0;
        const double overlapMs = std::floor(std::min({durationMs, handleMs, b.durationMsOr() / 2}));
        if (overlapMs > 0) {
            Clip extended;
            try {
                extended = trimClip(a, QStringLiteral("end"), overlapMs);
            } catch (const std::exception&) {
                continue;  // A remap curve cannot be trimmed.
            }
            setFade(extended, false, overlapMs);
            next.insert(a.id, std::move(extended));
            auto incoming = b;
            setFade(incoming, true, overlapMs);
            next.insert(b.id, std::move(incoming));
            continue;
        }
        const double halfMs = std::floor(std::min({durationMs / 2, a.durationMsOr() / 2, b.durationMsOr() / 2}));
        if (halfMs <= 0) { continue; }
        fade(a, false, halfMs);
        fade(b, true, halfMs);
    }
    if (next.isEmpty()) { return work; }
    Work out;
    out.reserve(work.size());
    for (const auto& box : work) {
        const auto it = next.constFind(box->id);
        out.push_back(it == next.cend() || *it == box.get() ? box : ClipBox(*it));
    }
    return out;
}

// ── The keyboard action edits (KeyboardActions.cpp) ──

namespace {
constexpr double DEFAULT_AUDIO_TRANSITION_MS = 500;
constexpr double MIN_TRACK_HEIGHT_PX = 24;
constexpr double MAX_TRACK_HEIGHT_PX = 300;
constexpr double DEFAULT_TRACK_HEIGHT_PX = 64;
}  // namespace

app::EditResult changeAudioTrackHeights(const schema::Root& root, const QJsonObject& payload) {
    if (!root) { return {}; }
    schema::Rows<schema::TimelineTrack> rows;
    bool changed = false;
    for (const auto& box : root->tracks) {
        if (box->typeOr() != u"audio") {
            rows = std::move(rows).push_back(box);
            continue;
        }
        auto track = box.get();
        track.heightPx = std::clamp(box->heightPxOr(DEFAULT_TRACK_HEIGHT_PX) + payload.value(u"deltaPx").toDouble(),
                                    MIN_TRACK_HEIGHT_PX, MAX_TRACK_HEIGHT_PX);
        schema::dropExtrasKey(track.extras, QStringLiteral("heightPx"));
        const bool same = track == box.get();
        changed = changed || !same;
        rows = std::move(rows).push_back(same ? box : schema::Box<schema::TimelineTrack>(std::move(track)));
    }
    if (!changed) { return {}; }
    return {std::make_shared<const schema::Document>(root->withTracks(std::move(rows))), {}};
}

app::EditResult clearAllMarkers(const schema::Root& root, const QJsonObject&) {
    if (!root) { return {}; }
    if (root->markers.empty() && root->has(schema::Document::Field::Markers) && !root->extras.contains(u"markers")) { return {}; }
    return {std::make_shared<const schema::Document>(root->withMarkers({})), {}};
}

app::EditResult applyDefaultAudioTransition(const schema::Root& root, const QJsonObject& payload) {
    if (!root) { return {}; }
    const DocIndex index(root);
    IdSet chosen;
    for (const auto& id : payload.value(u"selectedIds").toArray()) { chosen.insert(id.toString()); }
    const auto caps = payload.value(u"sourceCaps").toObject();
    CrossfadeOptions options;
    options.canExtend = [&index](const Clip& c) { return index.editable(c.id, true, false); };
    options.sourceDurationMs = [&caps](const Clip& c) -> std::optional<double> {
        const auto cap = caps.value(c.id);
        return cap.isDouble() ? std::optional(cap.toDouble()) : std::nullopt;
    };
    const auto work = applyAudioCrossfades(workOf(root), index.editableTargets(chosen, false, false),
                                           DEFAULT_AUDIO_TRANSITION_MS, options);
    return {rootOf(root, work), {}};
}

// ── setProjectSettings (ProjectSettingsEdit.cpp) ──

namespace {
bool inRange(const QJsonValue& value, int min, int max, bool integer = true) {
    if (!value.isDouble()) { return false; }
    const auto number = value.toDouble();
    return std::isfinite(number) && number >= min && number <= max && (!integer || std::floor(number) == number);
}
bool truthy(const QJsonValue& value) {
    if (value.isObject() || value.isArray()) { return true; }
    if (value.isBool()) { return value.toBool(); }
    if (value.isDouble()) { return value.toDouble() != 0 && !std::isnan(value.toDouble()); }
    if (value.isString()) { return !value.toString().isEmpty(); }
    return false;
}
// MusicPlan tempoFromJson on the typed tempo: an absent number reads as NaN.
music::MusicTempo musicTempoOf(const schema::TimelineTempo& tempo) {
    const double nan = std::nan("");
    using F = schema::TimelineTempo::Field;
    double beatsPerBar = nan;
    double beatUnit = nan;
    if (tempo.has(F::TimeSignature)) {
        const auto& sig = tempo.timeSignature;
        using S = schema::TimelineTempoTimeSignature::Field;
        beatsPerBar = sig.has(S::BeatsPerBar) ? static_cast<double>(sig.beatsPerBar) : sig.extras.value(u"beatsPerBar").toDouble(nan);
        beatUnit = sig.has(S::BeatUnit) ? static_cast<double>(sig.beatUnit) : sig.extras.value(u"beatUnit").toDouble(nan);
    } else {
        const auto sig = tempo.extras.value(u"timeSignature").toObject();
        beatsPerBar = sig.value(u"beatsPerBar").toDouble(nan);
        beatUnit = sig.value(u"beatUnit").toDouble(nan);
    }
    return {tempo.bpmOr(nan), tempo.offsetMsOr(nan), beatsPerBar, beatUnit};
}
// The current tempo merged with the keys of the payload tempo, as a JSON object insert per key.
schema::TimelineTempo mergedTempo(std::optional<schema::TimelineTempo> current, const QJsonObject& patch) {
    using F = schema::TimelineTempo::Field;
    schema::TimelineTempo next;
    if (current) {
        next = std::move(*current);
    } else {
        for (const auto field : {F::Bpm, F::OffsetMs, F::TimeSignature}) { next.setOmitted(field); }
    }
    // The payload tempo is a boundary: decode it once.
    const auto decoded = schema::TimelineTempo::fromJson(patch);  // json-boundary: the payload tempo
    for (auto it = patch.begin(); it != patch.end(); ++it) {
        const QString key = it.key();
        schema::dropExtrasKey(next.extras, key);
        if (key == u"bpm") {
            next.bpm = decoded.bpm;
            next.setOmitted(F::Bpm, !decoded.has(F::Bpm));
        } else if (key == u"offsetMs") {
            next.offsetMs = decoded.offsetMs;
            next.setOmitted(F::OffsetMs, !decoded.has(F::OffsetMs));
        } else if (key == u"timeSignature") {
            next.timeSignature = decoded.timeSignature;
            next.setOmitted(F::TimeSignature, !decoded.has(F::TimeSignature));
        } else if (key == u"key") {
            next.key = decoded.key;
        }
        if (decoded.extras.contains(key)) { next.extras.insert(key, decoded.extras.value(key)); }
    }
    return next;
}
}  // namespace

app::EditResult setProjectSettings(const schema::Root& root, const QJsonObject& payload) {
    if (!root || !inRange(payload.value(u"width"), 16, 7680) || !inRange(payload.value(u"height"), 16, 7680) ||
        !inRange(payload.value(u"fps"), 1, 240)) {
        return {};
    }
    schema::Document doc = *root;
    if (payload.contains(u"tempo")) {
        const auto tempo = payload.value(u"tempo").toObject();
        const auto signature = tempo.value(u"timeSignature").toObject();
        const auto unit = signature.value(u"beatUnit").toInt();
        const auto offset = tempo.value(u"offsetMs");
        if (!inRange(tempo.value(u"bpm"), 20, 300, false) || !inRange(signature.value(u"beatsPerBar"), 1, 16) ||
            (unit != 2 && unit != 4 && unit != 8 && unit != 16) || !offset.isDouble() ||
            !std::isfinite(offset.toDouble()) || offset.toDouble() < 0) {
            return {};
        }
        // MusicPlan tempoChangeRefusal on the typed document.
        // A document parses every tempo object, so an extras tempo is never an object.
        std::optional<schema::TimelineTempo> current;
        if (root->tempo()) { current = root->tempo()->get(); }
        const auto before = current ? musicTempoOf(*current) : music::MusicTempo{};
        const auto after = music::tempoFromJson(tempo);
        // `!=` is JavaScript's `!==` on numbers, NaN included.
        const bool changed = before.bpm != after.bpm || before.offsetMs != after.offsetMs ||
                             before.beatsPerBar != after.beatsPerBar || before.beatUnit != after.beatUnit;
        const bool audio = std::any_of(root->clips.begin(), root->clips.end(),
                                       [](const auto& clip) { return clip->mediaTypeOr() == u"audio"; });
        QString refusal;
        if (changed && audio) {
            refusal = QString::fromUtf8(music::kTempoLockedMessage.data(), static_cast<qsizetype>(music::kTempoLockedMessage.size()));
        } else if (root->music() || truthy(root->extras.value(u"music"))) {
            refusal = QString::fromStdString(music::musicTempoRefusal(after));
        }
        // MD6 and MD9 (docs/MUSIC-MODE.md): the dialog shows the same message
        // from ProjectSettingsValues::tempoRefusal before it applies.
        if (!refusal.isEmpty()) {
            qInfo().noquote() << "Refused tempo edit:" << refusal;
            return {};
        }
        // Fields the dialog does not edit, such as the key, stay.
        const auto next = mergedTempo(current, tempo);
        doc.editCold([&](auto& cold) { cold.tempo = schema::Box<schema::TimelineTempo>(next); });
        schema::dropExtrasKey(doc.extras, QStringLiteral("tempo"));
    }
    // These are sequence columns, as in the web's timeline.update patch.
    doc = doc.withWidth(payload.value(u"width").toDouble())
              .withHeight(payload.value(u"height").toDouble())
              .withFps(payload.value(u"fps").toDouble());
    if (doc == *root) { return {}; }
    return {std::make_shared<const schema::Document>(std::move(doc)), {}};
}

// ── Music time (ClipOps.cpp sectionTime with "atBar") ──

namespace {
double signatureField(const schema::Document& doc, bool beatsPerBar) {
    using S = schema::TimelineTempoTimeSignature::Field;
    const QString key = beatsPerBar ? QStringLiteral("beatsPerBar") : QStringLiteral("beatUnit");
    if (doc.tempo()) {
        const auto& tempo = doc.tempo()->get();
        if (tempo.has(schema::TimelineTempo::Field::TimeSignature)) {
            const auto& sig = tempo.timeSignature;
            const auto field = beatsPerBar ? S::BeatsPerBar : S::BeatUnit;
            if (sig.has(field)) { return static_cast<double>(beatsPerBar ? sig.beatsPerBar : sig.beatUnit); }
            return sig.extras.value(key).toDouble(4);
        }
        return tempo.extras.value(u"timeSignature").toObject().value(key).toDouble(4);
    }
    return doc.extras.value(u"tempo").toObject().value(u"timeSignature").toObject().value(key).toDouble(4);
}
double tempoOffsetOrZero(const schema::Document& doc) {
    if (doc.tempo()) { return doc.tempo()->get().offsetMsOr(0); }
    return doc.extras.value(u"tempo").toObject().value(u"offsetMs").toDouble();
}
}  // namespace

double resolveMusicTime(const schema::Document& doc, const QJsonObject& p, const QString& msKey) {
    const QString barKey = QStringLiteral("atBar");
    if (p.contains(barKey) && p.contains(msKey)) { throw OpError("Send bar or millisecond positions, not both"); }
    const double beatMs = 60000.0 / tempoBpm(doc) * 4 / signatureField(doc, false);
    double value;
    if (p.contains(barKey)) {
        const double bar = p.value(barKey).toDouble(-1);
        if (!std::isfinite(bar) || bar < 1 || std::floor(bar) != bar) { throw OpError("Bar must be a whole number from 1"); }
        value = tempoOffsetOrZero(doc) + (bar - 1) * beatMs * signatureField(doc, true);
        const double beat = p.value(u"beat").toDouble(1);
        if (!std::isfinite(beat) || beat < 1) { throw OpError("beat must be 1 or more"); }
        value += (beat - 1) * beatMs;
    } else {
        if (p.contains(u"beat")) { throw OpError("beat needs atBar"); }
        if (!p.value(msKey).isDouble()) { throw OpError("Send a bar or millisecond position"); }
        value = p.value(msKey).toDouble();
    }
    if (!std::isfinite(value) || value < 0) { throw OpError("Time must be finite and non-negative"); }
    return value;
}

}  // namespace nt::edit::structural
