#include "edit/TypedEdits.h"

#include "edit/EditActions.h"

#include "scene/Animation.h"

#include <QJsonArray>
#include <QSet>

#include <cmath>
#include <cstdint>
#include <limits>
#include <string>

namespace nt::edit {

namespace {
using schema::TimelineClip;
using ClipField = schema::TimelineClip::Field;
using MediaType = schema::TimelineClipMediaType;

constexpr double EPSILON_MS = 1e-6;
constexpr double SOURCE_BOUND_TOLERANCE_MS = 0.000001;

// The mediaTypes with no source clock (trimClip.ts NO_SOURCE_CLOCK).
bool noSourceClock(const TimelineClip& clip) {
    if (!clip.has(ClipField::MediaType)) { return false; }
    switch (clip.mediaType) {
    case MediaType::Image:
    case MediaType::Text:
    case MediaType::Shape:
    case MediaType::Adjustment:
    case MediaType::Group:
        return true;
    default:
        return false;
    }
}

bool isRole(const schema::ClipAnimation& animation, schema::ClipAnimationRole role) {
    return animation.has(schema::ClipAnimation::Field::Role) && animation.role == role;
}

bool isSourceAnchoredAnimation(const schema::ClipAnimation& animation) {
    if (animation.presetOr() != u"custom" || !animation.custom) { return false; }
    const auto& custom = animation.custom->get();
    return custom.timeBase == schema::CustomClipAnimationTimeBase::Source && !custom.curves.empty();
}

bool isKeyframeAnimation(const schema::ClipAnimation& animation) {
    return animation.presetOr() == u"custom" && isRole(animation, schema::ClipAnimationRole::Emphasis) &&
           animation.delayMsOr(0.0) == 0.0 && animation.params &&
           animation.params->toObject().value(u"keyframed").toBool(false);
}

// keyframes.ts retimeKeyframeCurves: each key keeps its instant over the new length.
schema::List<schema::AnimationPropertyCurve> retimeKeyframeCurves(const schema::List<schema::AnimationPropertyCurve>& curves,
                                                                  double fromMs, double toMs, double headMs) {
    if (fromMs <= 0 || toMs <= 0 || (fromMs == toMs && headMs == 0)) { return curves; }
    schema::List<schema::AnimationPropertyCurve> next;
    for (const auto& curve : curves) {
        schema::List<schema::AnimationKeyframe> keyframes;
        for (const auto& key : curve.keyframes) {
            keyframes = keyframes.push_back(key.withT((key.tOr() * fromMs + headMs) / toMs));
        }
        next = next.push_back(curve.withKeyframes(std::move(keyframes)));
    }
    return next;
}

schema::List<schema::ClipAnimation> retimeKeyframeAnimations(const schema::List<schema::ClipAnimation>& animations,
                                                             double fromMs, double toMs, double headMs) {
    schema::List<schema::ClipAnimation> next;
    bool changed = false;
    for (const auto& animation : animations) {
        if (!isKeyframeAnimation(animation) || !animation.custom) {
            next = next.push_back(animation);
            continue;
        }
        const auto& custom = animation.custom->get();
        auto retimed = animation.withDurationMs(toMs);
        retimed.custom = schema::Box<schema::CustomClipAnimation>(
            custom.withCurves(retimeKeyframeCurves(custom.curves, fromMs, toMs, headMs)));
        changed = changed || !(retimed == animation);
        next = next.push_back(std::move(retimed));
    }
    return changed ? next : animations;
}

double valueAtSourceMs(const std::vector<schema::AnimationKeyframe>& keys, const std::vector<double>& times, double atMs) {
    if (atMs <= times.front()) { return keys.front().valueOr(); }
    const std::size_t last = keys.size() - 1;
    if (atMs >= times[last]) { return keys[last].valueOr(); }
    for (std::size_t i = 1; i <= last; ++i) {
        if (atMs > times[i]) { continue; }
        const double span = times[i] - times[i - 1];
        const double segT = span > 0 ? (atMs - times[i - 1]) / span : 0;
        const double eased = nt::scene::ease(keys[i].easingOr(QStringLiteral("linear")).toStdString(), segT);
        const double previous = keys[i - 1].valueOr();
        return previous + (keys[i].valueOr() - previous) * eased;
    }
    return keys[last].valueOr();
}

schema::AnimationKeyframe boundaryKey(double t, double value, double sourceMs) {
    schema::AnimationKeyframe key;
    key.t = t;
    key.value = value;
    key.sourceMs = sourceMs;
    return key;
}

// sourceCurves.ts sliceCurve: the keys inside [fromMs, toMs] plus a key at each cut.
schema::AnimationPropertyCurve sliceCurve(const schema::AnimationPropertyCurve& curve, double fromMs, double toMs) {
    if (curve.keyframes.empty()) { return curve; }
    std::vector<schema::AnimationKeyframe> keys;
    std::vector<double> times;
    keys.reserve(curve.keyframes.size());
    times.reserve(curve.keyframes.size());
    for (const auto& key : curve.keyframes) {
        if (!key.sourceMs || !std::isfinite(*key.sourceMs)) { return curve; }
        keys.push_back(key);
        times.push_back(*key.sourceMs);
    }
    std::vector<schema::AnimationKeyframe> sliced;
    std::vector<schema::AnimationKeyframe> kept;
    for (std::size_t i = 0; i < keys.size(); ++i) {
        if (times[i] >= fromMs - EPSILON_MS && times[i] <= toMs + EPSILON_MS) { kept.push_back(keys[i]); }
    }
    if (kept.empty() || *kept.front().sourceMs > fromMs + EPSILON_MS) {
        sliced.push_back(boundaryKey(0, valueAtSourceMs(keys, times, fromMs), fromMs));
    }
    sliced.insert(sliced.end(), kept.begin(), kept.end());
    if (kept.empty() || *kept.back().sourceMs < toMs - EPSILON_MS) {
        auto boundary = boundaryKey(1, valueAtSourceMs(keys, times, toMs), toMs);
        for (std::size_t i = 0; i < keys.size(); ++i) {
            if (times[i] >= toMs) {
                boundary.easing = keys[i].easing;
                break;
            }
        }
        sliced.push_back(std::move(boundary));
    }
    const double firstMs = *sliced.front().sourceMs;
    const double span = *sliced.back().sourceMs - firstMs;
    schema::List<schema::AnimationKeyframe> normalized;
    for (const auto& key : sliced) {
        normalized = normalized.push_back(key.withT(span > 0 ? (*key.sourceMs - firstMs) / span : 0));
    }
    return curve.withKeyframes(std::move(normalized));
}

schema::ClipAnimation sliceSourceAnimation(const schema::ClipAnimation& animation, double fromMs, double toMs,
                                           double clipDurationMs) {
    if (!animation.custom) { return animation; }
    const auto& custom = animation.custom->get();
    schema::List<schema::AnimationPropertyCurve> curves;
    for (const auto& curve : custom.curves) { curves = curves.push_back(sliceCurve(curve, fromMs, toMs)); }
    auto next = animation;
    next.delayMs = 0.0;
    schema::dropExtrasKey(next.extras, QStringLiteral("delayMs"));
    next.custom = schema::Box<schema::CustomClipAnimation>(custom.withCurves(std::move(curves)));
    if (!isRole(animation, schema::ClipAnimationRole::Loop)) { next = next.withDurationMs(std::max(1.0, clipDurationMs)); }
    return next;
}

std::optional<QString> linkKey(const TimelineClip& clip, EmptyLink emptyLink) {
    const auto& link = clip.linkId();
    if (!link || (link->isEmpty() && emptyLink == EmptyLink::None)) { return std::nullopt; }
    return *link;
}
}  // namespace

// ── Payload parse ──

QStringList selectionIds(const QJsonObject& payload) {
    QStringList ids;
    for (const auto& id : payload.value(u"selectedIds").toArray()) { ids.append(id.toString()); }
    if (ids.isEmpty() && payload.contains(u"clipId")) { ids.append(payload.value(u"clipId").toString()); }
    return ids;
}

std::optional<double> maxSourceDurationMs(const QJsonObject& payload) {
    const auto value = payload.value(u"maxSourceDurationMs");
    return value.isDouble() ? std::optional<double>(value.toDouble()) : std::nullopt;
}

// ── Clip fields ──

bool isGroupClip(const TimelineClip& clip) {
    return clip.has(ClipField::MediaType) ? clip.mediaType == MediaType::Group
                                           : clip.extras.value(u"mediaType").toString() == u"group";
}

QString clipLinkId(const TimelineClip& clip) { return clip.linkId().value_or(QString()); }

QJsonValue linkIdValue(const TimelineClip& clip) {
    if (clip.linkId()) { return *clip.linkId(); }
    return clip.extras.value(u"linkId");
}

double clipEndMs(const TimelineClip& clip) { return clip.startMsOr() + clip.durationMsOr(); }

double sourceRate(const TimelineClip& clip) {
    if (clip.speedBakedOr(false)) { return 1.0; }
    return std::max(0.0001, clip.speedMultiplierOr(1.0));
}

double clipInPointMs(const TimelineClip& clip) { return clip.inPointMsOr(0.0); }

double clipOutPointMs(const TimelineClip& clip) {
    return clip.outPointMsOr(clipInPointMs(clip) + clip.durationMsOr() * sourceRate(clip));
}

bool hasTimeRemap(const TimelineClip& clip) {
    return clip.timeRemap() && !clip.timeRemap()->get().keyframes.empty();
}

bool isHoldRemap(const TimelineClip& clip) {
    if (!clip.timeRemap()) { return false; }
    const auto& frames = clip.timeRemap()->get().keyframes;
    if (frames.empty() || !frames[0].has(schema::ClipTimeRemapKeyframesItem::Field::SourceMs)) { return false; }
    const double source = frames[0].sourceMs;
    return std::all_of(frames.begin(), frames.end(), [source](const auto& frame) {
        return frame.has(schema::ClipTimeRemapKeyframesItem::Field::SourceMs) && std::abs(frame.sourceMs - source) <= 1e-6;
    });
}

bool hasTimeRemapKey(const TimelineClip& clip) {
    return clip.timeRemap().has_value() ||
           (clip.extras.contains(u"timeRemap") && !clip.extras.value(u"timeRemap").isNull());
}

bool isLooped(const TimelineClip& clip) {
    const double loop = clip.loopLengthMsOr(0.0);
    return loop > 0 && loop < clip.durationMsOr();
}

bool clipFitsTrack(const TimelineClip& clip, const schema::TimelineTrack& track) {
    return clipFitsTrack(clip.mediaTypeOr(), track.typeOr());
}

// ── Clip field writes ──

void setClipStartMs(TimelineClip& clip, double value) {
    clip.startMs = value;
    clip.setOmitted(ClipField::StartMs, false);
    schema::dropExtrasKey(clip.extras, QStringLiteral("startMs"));
}

void setClipDurationMs(TimelineClip& clip, double value) {
    clip.durationMs = value;
    clip.setOmitted(ClipField::DurationMs, false);
    schema::dropExtrasKey(clip.extras, QStringLiteral("durationMs"));
}

void setClipTrackId(TimelineClip& clip, const QString& value) {
    clip.trackId = value;
    clip.setOmitted(ClipField::TrackId, false);
    schema::dropExtrasKey(clip.extras, QStringLiteral("trackId"));
}

void setClipInPointMs(TimelineClip& clip, double value) {
    clip.inPointMs = value;
    schema::dropExtrasKey(clip.extras, QStringLiteral("inPointMs"));
}

void setClipOutPointMs(TimelineClip& clip, double value) {
    clip.outPointMs = value;
    schema::dropExtrasKey(clip.extras, QStringLiteral("outPointMs"));
}

void setClipSpeedMultiplier(TimelineClip& clip, double value) {
    if (clip.speedMultiplier() != value) {
        clip.editCold([value](auto& cold) { cold.speedMultiplier = value; });
    }
    schema::dropExtrasKey(clip.extras, QStringLiteral("speedMultiplier"));
}

void setClipCaption(TimelineClip& clip, schema::ClipCaption caption) {
    if (clip.caption() && clip.caption()->get() == caption) { return; }
    clip.editCold([&caption](auto& cold) { cold.caption = schema::Box<schema::ClipCaption>(std::move(caption)); });
    schema::dropExtrasKey(clip.extras, QStringLiteral("caption"));
}

// ── DocIndex ──

DocIndex::DocIndex(schema::Root root, EmptyLink emptyLink) : m_root(std::move(root)), m_emptyLink(emptyLink) {
    if (!m_root) { m_root = std::make_shared<const schema::Document>(); }
    m_clipById.reserve(static_cast<qsizetype>(m_root->clips.size()));
    for (std::size_t i = 0; i < m_root->clips.size(); ++i) {
        const auto& id = m_root->clips[i]->id;
        if (!m_clipById.contains(id)) { m_clipById.insert(id, i); }
    }
    for (const auto& track : m_root->tracks) {
        if (track->lockedOr()) { m_lockedTracks.insert(track->idOr()); }
    }
}

std::optional<std::size_t> DocIndex::clipIndex(const QString& id) const {
    const auto it = m_clipById.constFind(id);
    return it == m_clipById.cend() ? std::nullopt : std::optional<std::size_t>(*it);
}

const TimelineClip* DocIndex::clip(const QString& id) const {
    const auto index = clipIndex(id);
    return index ? &clipAt(*index) : nullptr;
}

const schema::TimelineTrack* DocIndex::track(const QString& id) const {
    for (const auto& track : m_root->tracks) {
        if (track->idOr() == id) { return &track.get(); }
    }
    return nullptr;
}

std::optional<QString> DocIndex::linkOf(const TimelineClip& clip) const { return linkKey(clip, m_emptyLink); }

bool DocIndex::clipLocked(const TimelineClip& clip) const {
    return clip.lockedOr(false) || m_lockedTracks.count(clip.trackIdOr());
}

const QHash<QString, std::vector<std::size_t>>& DocIndex::links() const {
    if (!m_links) {
        m_links.emplace();
        for (std::size_t i = 0; i < clipCount(); ++i) {
            if (const auto link = linkOf(clipAt(i))) { (*m_links)[*link].push_back(i); }
        }
    }
    return *m_links;
}

const QHash<QString, std::vector<std::size_t>>& DocIndex::children() const {
    if (!m_children) {
        m_children.emplace();
        for (std::size_t i = 0; i < clipCount(); ++i) {
            const auto parent = clipAt(i).parentIdOr();
            if (!parent.isEmpty()) { (*m_children)[parent].push_back(i); }
        }
    }
    return *m_children;
}

const std::vector<std::size_t>& DocIndex::linkMembers(const QString& link) const {
    static const std::vector<std::size_t> none;
    const auto& map = links();
    const auto it = map.constFind(link);
    return it == map.cend() ? none : *it;
}

IdSet DocIndex::editableTargets(const IdSet& targetIds, bool followLinks, bool includeGroupDescendants) const {
    if (targetIds.empty()) { return {}; }
    const std::size_t count = clipCount();
    if (targetIds.size() > 16) {
        std::vector<std::uint8_t> blocked(count, 0);
        std::vector<std::size_t> pending;
        for (std::size_t i = 0; i < count; ++i) {
            if (clipLocked(clipAt(i))) {
                blocked[i] = 1;
                pending.push_back(i);
            }
        }
        if (!pending.empty()) {
            QHash<QString, std::vector<std::size_t>> groupsById;
            if (includeGroupDescendants) {
                for (std::size_t i = 0; i < count; ++i) {
                    const auto& c = clipAt(i);
                    if (isGroupClip(c)) { groupsById[c.id].push_back(i); }
                }
            }
            QSet<QString> visitedLinks;
            while (!pending.empty()) {
                const std::size_t index = pending.back();
                pending.pop_back();
                const auto& c = clipAt(index);
                if (followLinks) {
                    if (const auto link = linkOf(c); link && !visitedLinks.contains(*link)) {
                        visitedLinks.insert(*link);
                        for (const std::size_t j : linkMembers(*link)) {
                            if (!blocked[j]) {
                                blocked[j] = 1;
                                pending.push_back(j);
                            }
                        }
                    }
                }
                if (includeGroupDescendants) {
                    const auto parent = c.parentIdOr();
                    if (!parent.isEmpty()) {
                        const auto it = groupsById.constFind(parent);
                        if (it != groupsById.cend()) {
                            for (const std::size_t g : *it) {
                                if (!blocked[g]) {
                                    blocked[g] = 1;
                                    pending.push_back(g);
                                }
                            }
                        }
                    }
                }
            }
        }
        IdSet editable;
        for (const QString& targetId : targetIds) {
            const auto target = clipIndex(targetId);
            if (target && !blocked[*target]) { editable.insert(targetId); }
        }
        return editable;
    }

    IdSet editable;
    std::vector<std::uint32_t> visitedStamp;
    std::uint32_t stamp = 0;
    for (const QString& targetId : targetIds) {
        const auto target = clipIndex(targetId);
        if (!target) { continue; }
        const auto& rootClip = clipAt(*target);
        if (clipLocked(rootClip)) { continue; }
        const bool needsLink = followLinks && linkOf(rootClip).has_value();
        const bool needsGroup = includeGroupDescendants && isGroupClip(rootClip);
        if (!needsLink && !needsGroup) {
            editable.insert(targetId);
            continue;
        }
        if (visitedStamp.empty()) { visitedStamp.assign(count, 0); }
        ++stamp;
        std::vector<std::size_t> pending{*target};
        QSet<QString> visitedLinks;
        bool blocked = false;
        while (!pending.empty()) {
            const std::size_t index = pending.back();
            pending.pop_back();
            if (visitedStamp[index] == stamp) { continue; }
            visitedStamp[index] = stamp;
            const auto& c = clipAt(index);
            if (clipLocked(c)) {
                blocked = true;
                break;
            }
            if (followLinks) {
                if (const auto link = linkOf(c); link && !visitedLinks.contains(*link)) {
                    visitedLinks.insert(*link);
                    for (const std::size_t j : linkMembers(*link)) {
                        if (visitedStamp[j] != stamp) { pending.push_back(j); }
                    }
                }
            }
            if (includeGroupDescendants && isGroupClip(c)) {
                for (const std::size_t j : children().value(c.id)) {
                    if (visitedStamp[j] != stamp) { pending.push_back(j); }
                }
            }
        }
        if (!blocked) { editable.insert(targetId); }
    }
    return editable;
}

bool DocIndex::editable(const QString& id, bool followLinks, bool includeGroupDescendants) const {
    return editableTargets(IdSet{id}, followLinks, includeGroupDescendants).count(id) > 0;
}

IdSet DocIndex::lockedTargetIds() const {
    const std::size_t count = clipCount();
    std::vector<std::uint8_t> blocked(count, 0);
    std::vector<std::size_t> pending;
    for (std::size_t i = 0; i < count; ++i) {
        if (clipLocked(clipAt(i))) {
            blocked[i] = 1;
            pending.push_back(i);
        }
    }
    if (pending.empty()) { return {}; }

    QHash<QString, std::vector<std::size_t>> groupsById;
    for (std::size_t i = 0; i < count; ++i) {
        const auto& c = clipAt(i);
        if (isGroupClip(c)) { groupsById[c.id].push_back(i); }
    }
    QSet<QString> visitedLinks;
    while (!pending.empty()) {
        const std::size_t index = pending.back();
        pending.pop_back();
        const auto& c = clipAt(index);
        if (const auto link = linkOf(c); link && !visitedLinks.contains(*link)) {
            visitedLinks.insert(*link);
            for (const std::size_t j : linkMembers(*link)) {
                if (!blocked[j]) {
                    blocked[j] = 1;
                    pending.push_back(j);
                }
            }
        }
        const auto parent = c.parentIdOr();
        if (!parent.isEmpty()) {
            const auto it = groupsById.constFind(parent);
            if (it != groupsById.cend()) {
                for (const std::size_t g : *it) {
                    if (!blocked[g]) {
                        blocked[g] = 1;
                        pending.push_back(g);
                    }
                }
            }
        }
    }
    IdSet locked;
    for (std::size_t i = 0; i < count; ++i) {
        const auto firstIdx = clipIndex(clipAt(i).id);
        if (firstIdx && blocked[*firstIdx]) { locked.insert(clipAt(i).id); }
    }
    return locked;
}

IdSet DocIndex::moveUnitIds(const QStringList& rootIds, bool followLinks) const {
    IdSet found;
    QSet<QString> visitedLinks;
    std::vector<QString> pending(rootIds.begin(), rootIds.end());
    while (!pending.empty()) {
        const QString id = pending.back();
        pending.pop_back();
        const auto index = clipIndex(id);
        if (!index || found.count(id)) { continue; }
        found.insert(id);
        for (const std::size_t child : children().value(id)) { pending.push_back(clipAt(child).id); }
        if (followLinks) {
            if (const auto link = linkOf(clipAt(*index)); link && !visitedLinks.contains(*link)) {
                visitedLinks.insert(*link);
                for (const std::size_t j : linkMembers(*link)) { pending.push_back(clipAt(j).id); }
            }
        }
    }
    return found;
}

IdSet DocIndex::linkGroupIds(const TimelineClip& clip, bool followLinks) const {
    IdSet ids{clip.id};
    if (followLinks) {
        if (const auto link = linkOf(clip)) {
            for (const std::size_t j : linkMembers(*link)) { ids.insert(clipAt(j).id); }
        }
    }
    return ids;
}

IdSet DocIndex::groupDescendantIds(const QString& groupId) const {
    IdSet found;
    std::vector<QString> queue{groupId};
    while (!queue.empty()) {
        const QString id = queue.back();
        queue.pop_back();
        for (const std::size_t child : children().value(id)) {
            const auto& childId = clipAt(child).id;
            if (found.count(childId)) { continue; }
            found.insert(childId);
            queue.push_back(childId);
        }
    }
    return found;
}

// ── ClipChanges ──

const TimelineClip& ClipChanges::clip(std::size_t index) const {
    const auto it = m_changed.find(index);
    return it != m_changed.end() ? it->second : m_index.clipAt(index);
}

void ClipChanges::set(std::size_t index, TimelineClip clip) { m_changed.insert_or_assign(index, std::move(clip)); }

std::vector<std::size_t> ClipChanges::changedIndices() const {
    std::vector<std::size_t> indices;
    for (const auto& [index, clip] : m_changed) {
        if (!(clip == m_index.clipAt(index))) { indices.push_back(index); }
    }
    return indices;
}

schema::Root ClipChanges::commit() const {
    const auto& root = m_index.root();
    std::optional<schema::Document> next;
    for (const auto& [index, clip] : m_changed) {
        const auto& old = m_index.clipAt(index);
        if (clip == old) { continue; }
        if (!next) { next.emplace(*root); }
        auto value = clip;
        // An equal cold part or note list keeps the old one, so the undo step copies nothing more (D26).
        if (value.cold_ == old.cold_) { value.cold_ = old.cold_; }
        if (value.notes && old.notes && *value.notes == *old.notes) { value.notes = old.notes; }
        next->clips = next->clips.set(index, schema::Box<TimelineClip>(std::move(value)));
    }
    if (!next) { return {}; }
    next->setOmitted(schema::Document::Field::Clips, false);
    return std::make_shared<const schema::Document>(std::move(*next));
}

// ── Clip operations ──

schema::ClipCaption retimeCaption(const schema::ClipCaption& caption, double offsetMs, double scale) {
    if (offsetMs == 0.0 && scale == 1.0) { return caption; }
    schema::List<schema::CaptionWord> words;
    for (const auto& word : caption.words) {
        words = words.push_back(word.withStartMs(word.startMsOr() * scale + offsetMs)
                                    .withEndMs(word.endMsOr() * scale + offsetMs));
    }
    return caption.withWords(std::move(words));
}

schema::List<schema::ClipAnimation> resliceSourceAnimations(const schema::List<schema::ClipAnimation>& animations,
                                                            double fromMs, double toMs, double clipDurationMs) {
    if (std::none_of(animations.begin(), animations.end(), isSourceAnchoredAnimation)) { return animations; }
    schema::List<schema::ClipAnimation> next;
    for (const auto& animation : animations) {
        next = next.push_back(isSourceAnchoredAnimation(animation)
                                  ? sliceSourceAnimation(animation, fromMs, toMs, clipDurationMs)
                                  : animation);
    }
    return next;
}

TimelineClip trimClip(const TimelineClip& clip, const QString& edge, double deltaMs, std::optional<double> maxDurationMs) {
    if (hasTimeRemap(clip) && !isHoldRemap(clip)) {
        throw OpError("trimClip cannot edit a clip that carries a time remap — the curve is normalized over the clip's "
                      "window, so changing the window would retime every frame. Bake the remap into the media first "
                      "(`bake_time_remap`), or clear `timeRemap` to edit at the clip's rate.");
    }
    if (!std::isfinite(deltaMs)) { throw OpError("trimClip requires a finite deltaMs"); }
    const double rate = sourceRate(clip);
    const double durationMs = clip.durationMsOr();
    const double startMs = clip.startMsOr();
    const double inPointMs = clipInPointMs(clip);
    const double outPointMs = clipOutPointMs(clip);
    if (!std::isfinite(rate) || !std::isfinite(durationMs) || !std::isfinite(startMs) ||
        !std::isfinite(inPointMs) || !std::isfinite(outPointMs) ||
        (maxDurationMs && !std::isfinite(*maxDurationMs))) {
        throw OpError("trimClip requires finite clip timing");
    }
    const bool start = edge == u"start";

    const bool hold = isHoldRemap(clip);
    const double loop = clip.loopLengthMsOr(0.0);
    const bool loopTail = !start && loop > 0 && loop < durationMs;
    const double sourceDeltaMs = hold || loopTail ? 0 : deltaMs * rate;
    if (hold || loopTail) { maxDurationMs.reset(); }
    const double nextStartMs = start ? startMs - deltaMs : startMs;
    const double nextDurationMs = durationMs + deltaMs;
    const double rawInPointMs = start ? inPointMs - sourceDeltaMs : inPointMs;
    const double headOverhangMs = rawInPointMs < 0 && noSourceClock(clip) ? -rawInPointMs : 0.0;
    const double nextInPointMs = rawInPointMs + headOverhangMs;
    const double calculatedOutPointMs = (start ? outPointMs : outPointMs + sourceDeltaMs) + headOverhangMs;
    const double nextOutPointMs = maxDurationMs && calculatedOutPointMs > *maxDurationMs &&
                                          calculatedOutPointMs - *maxDurationMs <= SOURCE_BOUND_TOLERANCE_MS
                                      ? *maxDurationMs
                                      : calculatedOutPointMs;

    if (!std::isfinite(sourceDeltaMs) || !std::isfinite(nextStartMs) || !std::isfinite(nextDurationMs) ||
        (!hold && (!std::isfinite(nextInPointMs) || !std::isfinite(nextOutPointMs)))) {
        throw OpError("trimClip produced non-finite clip timing");
    }
    if (loopTail && nextDurationMs <= loop && !std::isfinite(inPointMs + nextDurationMs * rate)) {
        throw OpError("trimClip produced non-finite clip timing");
    }
    if (nextDurationMs <= 0) { throw OpError("trimClip would result in a non-positive duration"); }
    if (!hold && nextInPointMs < 0) { throw OpError("trimClip cannot extend before source start"); }
    if (nextStartMs < 0) { throw OpError("trimClip cannot start before zero on the timeline"); }
    if (maxDurationMs && sourceDeltaMs > 0 && nextOutPointMs > *maxDurationMs) {
        throw OpError("trimClip cannot extend beyond source out-point");
    }

    TimelineClip next = clip;
    setClipStartMs(next, nextStartMs);
    setClipDurationMs(next, nextDurationMs);
    if (!hold) {
        setClipInPointMs(next, nextInPointMs);
        setClipOutPointMs(next, nextOutPointMs);
    }
    if (loopTail && nextDurationMs <= loop) {
        next.editCold([](auto& cold) { cold.loopLengthMs.reset(); });
        schema::dropExtrasKey(next.extras, QStringLiteral("loopLengthMs"));
        setClipOutPointMs(next, inPointMs + nextDurationMs * rate);
    }
    if (clip.caption() && start) { setClipCaption(next, retimeCaption(clip.caption()->get(), startMs - nextStartMs)); }
    // Hand-set keys and paramCurves keep their instants (keyframes.ts retimeKeyframeAnimations).
    const double headMs = start ? deltaMs : 0;
    if (clip.animations) {
        auto animations = retimeKeyframeAnimations(
            resliceSourceAnimations(*clip.animations, nextInPointMs, nextOutPointMs, nextDurationMs), durationMs,
            nextDurationMs, headMs);
        if (!(animations == *clip.animations)) { next.animations = std::move(animations); }
    }
    if (clip.paramCurves) {
        next.paramCurves = retimeKeyframeCurves(*clip.paramCurves, durationMs, nextDurationMs, headMs);
    }
    return next;
}

double clampEndTrimDeltaToSource(const TimelineClip& clip, double deltaMs, std::optional<double> maxSourceDurationMs) {
    if (isLooped(clip) || isHoldRemap(clip) || !maxSourceDurationMs || deltaMs <= 0) { return deltaMs; }
    const double rate = sourceRate(clip);
    const double maxGrow = std::max(0.0, (*maxSourceDurationMs - clipOutPointMs(clip)) / rate);
    return std::min(deltaMs, maxGrow);
}

// ── Ripple ──

bool planShift(ClipChanges& changes, double fromMs, double deltaMs, const IdSet& excludeIds, const RippleOptions& options) {
    if (deltaMs == 0) { return true; }
    const auto& index = changes.index();
    const std::size_t count = index.clipCount();
    const bool hasExcluded = !excludeIds.empty();
    const bool hasLockedTracks = !options.lockedTrackIds.empty();
    const bool hasLockedClips = !options.lockedClipIds.empty();
    const auto pinned = [&](const TimelineClip& c) {
        return (hasExcluded && excludeIds.count(c.id))
            || (hasLockedTracks && options.lockedTrackIds.count(c.trackIdOr()))
            || (hasLockedClips && options.lockedClipIds.count(c.id));
    };
    std::vector<char> moving(count, 0);
    IdSet movingLinks;
    for (std::size_t i = 0; i < count; ++i) {
        const auto& c = changes.clip(i);
        if (c.startMsOr() < fromMs || pinned(c)) { continue; }
        moving[i] = 1;
        if (const auto link = index.linkOf(c)) { movingLinks.insert(*link); }
    }
    if (!movingLinks.empty()) {
        for (std::size_t i = 0; i < count; ++i) {
            const auto& c = changes.clip(i);
            const auto link = index.linkOf(c);
            if (!link || !movingLinks.count(*link) || (hasExcluded && excludeIds.count(c.id))) { continue; }
            if (pinned(c)) { return false; }
            moving[i] = 1;
        }
    }
    if (deltaMs < 0) {
        const double landingMs = fromMs + deltaMs;
        IdSet frozenTracks;
        for (std::size_t i = 0; i < count; ++i) {
            if (moving[i]) { continue; }
            const auto& c = changes.clip(i);
            if (c.startMsOr() < fromMs && clipEndMs(c) > landingMs) { frozenTracks.insert(c.trackIdOr()); }
        }
        if (!frozenTracks.empty()) {
            const bool hasLinks = !movingLinks.empty();
            for (std::size_t i = 0; i < count; ++i) {
                if (!moving[i]) { continue; }
                const auto& c = changes.clip(i);
                if (!frozenTracks.count(c.trackIdOr())) { continue; }
                if (hasLinks) {
                    if (const auto link = index.linkOf(c); link && movingLinks.count(*link)) { return false; }
                }
                moving[i] = 0;
            }
        }
    }
    if (deltaMs < 0 && !movingLinks.empty()) {
        for (std::size_t i = 0; i < count; ++i) {
            if (moving[i] && changes.clip(i).startMsOr() + deltaMs < 0 && index.linkOf(changes.clip(i))) { return false; }
        }
    }
    for (std::size_t i = 0; i < count; ++i) {
        if (!moving[i]) { continue; }
        auto c = changes.clip(i);
        setClipStartMs(c, std::max(0.0, c.startMsOr() + deltaMs));
        changes.set(i, std::move(c));
    }
    return true;
}

// ── Music resources ──

bool sectionLocked(const schema::Document& doc, const TimelineClip& clip) {
    if (clip.lockedOr()) { return true; }
    const auto trackId = clip.trackIdOr();
    for (const auto& track : doc.tracks) {
        if (track->idOr() == trackId) { return track->lockedOr(); }
    }
    return false;
}

// ── Phase B: one section per group (json-edit conversion). A group adds lines only to its own section. ──

// ── group 1 ──

// ── group 2 ──

// ── group 3 ──

// ── group 4 ──

bool isSourceAnchoredClipAnimation(const schema::ClipAnimation& animation) { return isSourceAnchoredAnimation(animation); }

bool isKeyframeClipAnimation(const schema::ClipAnimation& animation) { return isKeyframeAnimation(animation); }

schema::ClipAnimation sliceSourceClipAnimation(const schema::ClipAnimation& animation, double fromMs, double toMs,
                                               double clipDurationMs) {
    return sliceSourceAnimation(animation, fromMs, toMs, clipDurationMs);
}

// ── group 5 ──

// ── group 6 ──

}  // namespace nt::edit
