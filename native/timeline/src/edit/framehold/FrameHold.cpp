// Behaviour ported from FilmCraft (https://github.com/storytold/filmcraft), MIT OR Apache-2.0.
#include "FrameHold.h"
#include "edit/StructureEdits.h"
#include "edit/clipboard/RawDocument.h"
#include "scene/TimeRemap.h"
#include "edit/targeting/TargetingEdits.h"
#include <algorithm>
#include <cmath>
#include <map>

namespace nt::framehold {
namespace {
using namespace nt::edit;
const QString curveError = "Clear the time remap on this clip first.";
const QString targetError = "Place the playhead over a video clip.";
}
bool isHold(const QJsonObject& clip) { return nt::edit::isHoldRemap(clip); }
double sourceMsAt(const QJsonObject& clip, double requestedMs) {
    // A stepped clip shows the frame at the start of its step, as SceneEval's steppedTime does.
    double timelineMs = requestedMs;
    const auto steppedFps = clip.value("steppedTime").toObject().value("fps").toDouble();
    if (std::isfinite(steppedFps) && steppedFps > 0) {
        const double step = 1000 / steppedFps;
        timelineMs = clipStartMs(clip) + std::floor((requestedMs - clipStartMs(clip)) / step) * step;
    }
    if (const auto remap = nt::speed::parseTimeRemap(clip.value("timeRemap"))) {
        const double t = clipDurationMs(clip) > 0 ? (timelineMs - clipStartMs(clip)) / clipDurationMs(clip) : 0;
        if (const auto source = nt::speed::evaluateTimeRemapMs(remap->keyframes, t)) { return std::max(0.0, *source); }
    }
    return std::max(0.0, clip.value("inPointMs").toDouble() + (timelineMs - clipStartMs(clip)) * sourceRate(clip));
}

namespace {
namespace st = nt::edit::structural;
using Clip = st::Clip;
const QString unlockError = "Unlock the clip and its track before adding a frame hold.";
const QString splitError = "This clip and its linked clips could not be split here.";

// sourceMsAt on a typed clip: the stepped clock, then the time remap, else the source rate.
double sourceMsOf(const Clip& clip, double requestedMs) {
    double timelineMs = requestedMs;
    const double steppedFps = clip.steppedTime() ? clip.steppedTime()->get().fpsOr(0) : clip.extras.value(u"steppedTime").toObject().value(u"fps").toDouble();
    const double start = clip.startMsOr();
    if (std::isfinite(steppedFps) && steppedFps > 0) {
        const double step = 1000 / steppedFps;
        timelineMs = start + std::floor((requestedMs - start) / step) * step;
    }
    // parseTimeRemap reads any remap object, also one with no keyframes.
    if (clip.timeRemap()) {
        std::vector<TimeRemapKeyframe> keyframes;
        for (const auto& frame : clip.timeRemap()->get().keyframes) {
            keyframes.push_back({frame.tOr(0), frame.sourceMsOr(0), frame.easingOr().toStdString()});
        }
        const double duration = clip.durationMsOr();
        const double t = duration > 0 ? (timelineMs - start) / duration : 0;
        if (const auto source = nt::speed::evaluateTimeRemapMs(keyframes, t)) { return std::max(0.0, *source); }
    }
    return std::max(0.0, clip.inPointMsOr(0) + (timelineMs - start) * sourceRate(clip));
}

// holdRemap on typed rows: two keys that hold one source time.
nt::schema::Box<nt::schema::ClipTimeRemap> holdRemapBox(double sourceMs) {
    nt::schema::ClipTimeRemap remap;
    for (const double t : {0.0, 1.0}) {
        nt::schema::ClipTimeRemapKeyframesItem key;
        key.t = t;
        key.sourceMs = sourceMs;
        remap.keyframes = std::move(remap.keyframes).push_back(std::move(key));
    }
    return nt::schema::Box<nt::schema::ClipTimeRemap>(std::move(remap));
}

void setHold(Clip& clip, double sourceMs) {
    clip.editCold([&](auto& cold) { cold.timeRemap = holdRemapBox(sourceMs); });
    nt::schema::dropExtrasKey(clip.extras, QStringLiteral("timeRemap"));
}

void clearRemap(Clip& clip) {
    if (clip.timeRemap()) { clip.editCold([](auto& cold) { cold.timeRemap.reset(); }); }
    nt::schema::dropExtrasKey(clip.extras, QStringLiteral("timeRemap"));
}

void writeWindow(Clip& clip) {
    const double in = clipInPointMs(clip);
    const double out = clipOutPointMs(clip);
    setClipInPointMs(clip, in);
    setClipOutPointMs(clip, out);
}

bool spansAt(const Clip& clip, double atMs) {
    return std::isfinite(atMs) && clip.startMsOr() <= atMs && atMs < clipEndMs(clip);
}

bool isVideo(const Clip& clip) { return clip.mediaTypeOr() == u"video"; }

bool anchored(const nt::schema::ClipAnimation& animation) {
    return animation.presetOr() == u"custom" && animation.custom &&
           animation.custom->get().timeBase == nt::schema::CustomClipAnimationTimeBase::Source &&
           !animation.custom->get().curves.empty();
}

void restoreCurves(Clip& piece, const Clip& original, double fromMs) {
    if (!original.animations || !piece.animations) { return; }
    const double out = clipOutPointMs(original);
    const auto whole = resliceSourceAnimations(*original.animations, fromMs, out, piece.durationMsOr());
    std::vector<nt::schema::ClipAnimation> curves;
    for (const auto& animation : whole) {
        if (anchored(animation)) { curves.push_back(animation); }
    }
    nt::schema::List<nt::schema::ClipAnimation> own;
    std::size_t next = 0;
    for (const auto& animation : *piece.animations) {
        if (anchored(animation) && next < curves.size()) {
            own = std::move(own).push_back(curves[next++].withId(animation.id));
        } else {
            own = std::move(own).push_back(animation);
        }
    }
    piece.animations = std::move(own);
}

struct SplitOutcome {
    st::Work work;
    std::map<QString, QString> rightIds;
};

// splitSelectedAtPlayhead: the selected clips split at `atMs`, and each right half by its original.
SplitOutcome splitAtTyped(const nt::schema::Root& root, const DocIndex& index, const QStringList& ids, double atMs) {
    const IdSet selected(ids.begin(), ids.end());
    QStringList requested;
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        const auto& c = index.clipAt(i);
        const bool wanted = !selected.empty() ? selected.count(c.id) > 0 : !index.lockedTrackIds().count(c.trackIdOr());
        if (wanted && atMs > c.startMsOr() && atMs < clipEndMs(c)) { requested.append(c.id); }
    }
    const IdSet targets = index.editableTargets(IdSet(requested.begin(), requested.end()), true, false);
    QStringList targetList;
    for (const auto& id : requested) {
        if (targets.count(id)) { targetList.append(id); }
    }
    SplitOutcome result;
    result.work = st::splitClipsLinkAware(st::workOf(root), atMs, targetList, st::mediaOwnerIds(*root),
                                          st::tempoBpm(*root), QStringLiteral("shorten"), st::tempoOffsetMs(*root));
    std::size_t at = 0;
    for (std::size_t i = 0; i < index.clipCount() && at < result.work.size(); ++i) {
        if (result.work[at]->id == index.clipAt(i).id) {
            ++at;
        } else if (at + 1 < result.work.size()) {
            result.rightIds.emplace(index.clipAt(i).id, result.work[at + 1]->id);
            at += 2;
        }
    }
    return result;
}

TypedResult failure(const QString& error, bool unchanged = false) { return {{}, {}, error, unchanged}; }

IdSet frozenOf(const DocIndex& index, const IdSet& edited, const IdSet& syncLockOffTrackIds) {
    IdSet result;
    for (const auto& track : index.doc().tracks) {
        const auto id = track->idOr();
        if (track->lockedOr() || (syncLockOffTrackIds.contains(id) && !edited.contains(id))) { result.insert(id); }
    }
    return result;
}
}  // namespace

TypedResult addFrameHoldTyped(const nt::schema::Root& root, const QStringList& ids, double atMs) {
    if (!root) { return failure({}); }
    const DocIndex index(root);
    std::map<QString, double> sources;
    QStringList selected;
    for (const auto& id : ids) {
        const auto* clip = index.clip(id);
        if (!clip) { continue; }
        if (!spansAt(*clip, atMs) || !isVideo(*clip)) { continue; }
        if (hasTimeRemap(*clip) && !isHoldRemap(*clip)) { return failure(curveError); }
        if (sources.emplace(id, sourceMsOf(*clip, atMs)).second) { selected.append(id); }
    }
    if (selected.isEmpty()) { return failure(targetError); }
    if (index.editableTargets(IdSet(selected.begin(), selected.end()), true, false).size() != sources.size()) {
        return failure(unlockError);
    }
    auto split = splitAtTyped(root, index, selected, atMs);
    QStringList heldIds;
    std::map<QString, double> heldSources;
    for (const auto& id : selected) {
        const auto& original = *index.clip(id);
        const auto found = split.rightIds.find(id);
        if (original.startMsOr() < atMs && found == split.rightIds.end()) {
            return failure("This clip and its linked clips could not be split here.");
        }
        const auto target = found == split.rightIds.end() ? id : found->second;
        heldSources.emplace(target, sources.at(id));
        heldIds.append(target);
        // A stepped clip holds a frame from before the cut, so the piece needs the curve from there.
        if (found != split.rightIds.end() &&
            sources.at(id) < clipInPointMs(original) + (atMs - original.startMsOr()) * sourceRate(original)) {
            for (auto& box : split.work) {
                if (box->id != target) { continue; }
                auto piece = box.get();
                restoreCurves(piece, original, sources.at(id));
                box = st::ClipBox(std::move(piece));
            }
        }
    }
    for (auto& box : split.work) {
        const auto source = heldSources.find(box->id);
        if (source == heldSources.end()) { continue; }
        auto clip = box.get();
        writeWindow(clip);
        setHold(clip, source->second);
        box = st::ClipBox(std::move(clip));
    }
    return {st::rootOf(root, split.work), heldIds, {}};
}

TypedResult insertFrameHoldSegmentTyped(const nt::schema::Root& root, const QString& id, double atMs, double durationMs,
                                        const std::optional<QStringList>& syncLockOffTrackIds) {
    if (!root) { return failure({}); }
    if (!std::isfinite(durationMs) || durationMs <= 0) { return failure("Enter a positive duration for the frame hold."); }
    const DocIndex index(root);
    const auto* found = index.clip(id);
    if (!found || !spansAt(*found, atMs)) { return failure(targetError); }
    const Clip original = *found;
    if (!isVideo(original)) { return failure(targetError); }
    if (!index.editable(id, true, false)) { return failure(unlockError); }
    if (hasTimeRemap(original) && !isHoldRemap(original)) { return failure(curveError); }
    const double fps = root->fpsOr(30);
    const double duration = std::max(durationMs, 1000.0 / (std::isfinite(fps) && fps > 0 ? fps : 30));
    const double source = sourceMsOf(original, atMs);
    auto split = splitAtTyped(root, index, {id}, atMs);
    if (atMs > original.startMsOr() && !split.rightIds.contains(id)) { return failure(splitError); }
    const auto owners = st::mediaOwnerIds(*root);
    // At the video's first frame nothing splits, so linked audio that started earlier must be cut here.
    // Its tail stays linked to the video, and the head stays in place as a clip of its own.
    if (atMs == original.startMsOr() && !clipLinkId(original).isEmpty()) {
        st::Work cut;
        for (const auto& box : split.work) {
            const auto& clip = box.get();
            if (clip.id == id || clipLinkId(clip) != clipLinkId(original) || !(clip.startMsOr() < atMs && atMs < clipEndMs(clip))) {
                cut.push_back(box);
                continue;
            }
            // Its media tracks name this clip by id, and a split gives it new ids (the same refusal as an ordinary split).
            if (owners.count(clip.id)) {
                return failure("A linked clip with motion tracking spans this point. Remove the tracking or choose another position.");
            }
            try {
                auto [head, tail] = st::splitClip(clip, atMs);
                cut.emplace_back(st::withoutLinkId(std::move(head)));
                cut.emplace_back(std::move(tail));
            } catch (const OpError&) { return failure(splitError); }
        }
        split.work = std::move(cut);
    }
    const auto segmentId = nt::edit::newId();
    const double originalIn = clipInPointMs(original);
    const double originalOut = clipOutPointMs(original);
    // A hold may show a frame outside the clip's source window. The window stays valid, and it is what Disable plays.
    const bool inside = source < originalOut;
    // The segment is a copy of the clip without its link, captions, animations, curves, transitions and fades.
    auto segment = original.withId(segmentId).withStartMs(atMs).withDurationMs(duration);
    setClipInPointMs(segment, inside ? source : originalIn);
    setClipOutPointMs(segment, inside ? std::min(source + duration * sourceRate(original), originalOut) : originalOut);
    setHold(segment, source);
    segment.animations.reset();
    segment.paramCurves.reset();
    segment.fadeInMs.reset();
    segment.fadeOutMs.reset();
    segment.editCold([](auto& cold) {
        cold.linkId.reset();
        cold.caption.reset();
        cold.transitionIn.reset();
        cold.fadeInShape.reset();
        cold.fadeOutShape.reset();
    });
    for (const auto* key : {"linkId", "caption", "animations", "paramCurves", "transitionIn", "transitionOut", "transitions",
                            "fadeInMs", "fadeOutMs", "fadeInShape", "fadeOutShape", "markers"}) {
        nt::schema::dropExtrasKey(segment.extras, QLatin1String(key));
    }
    auto work = split.work;
    work.emplace_back(segment);
    const auto unresolved = work;
    const auto current = st::materialize(root, work);
    const DocIndex currentIndex(current);
    const auto syncLockOff = syncLockOffTrackIds
        ? IdSet(syncLockOffTrackIds->begin(), syncLockOffTrackIds->end())
        : nt::targeting::TrackTargeting::current().state().syncLockOffTrackIds;
    const QString blocked = "A locked or linked clip is in the way. Unlock it or choose another position.";
    {
        const auto locked = currentIndex.lockedTargetIds();
        IdSet moved;
        if (!locked.count(segmentId)) { moved.insert(segmentId); }
        if (!moved.empty()) {
            RippleOptions options;
            options.lockedTrackIds = frozenOf(currentIndex, {segment.trackIdOr()}, syncLockOff);
            options.lockedClipIds = locked;
            options.bpm = st::tempoBpm(*root);
            options.gridOffsetMs = st::tempoOffsetMs(*root);
            try {
                auto resolved = st::resolveDrop(current, work, moved, QStringLiteral("insert"), options);
                IdSet kept;
                for (const auto& box : resolved) { kept.insert(box->id); }
                bool ownersKept = true;
                for (const auto& box : work) {
                    if (owners.count(box->id) && !kept.count(box->id)) { ownersKept = false; }
                }
                if (ownersKept) { work = std::move(resolved); }
            } catch (const OpError&) { return failure(blocked); }
        }
    }
    const auto sameWork = [&](const st::Work& a, const st::Work& b) {
        if (a.size() != b.size()) { return false; }
        for (std::size_t i = 0; i < a.size(); ++i) {
            if (!(a[i].get() == b[i].get())) { return false; }
        }
        return true;
    };
    const auto resolvedRoot = st::materialize(root, work);
    const DocIndex resolvedIndex(resolvedRoot);
    if (sameWork(work, unresolved)) {
        const auto frozen = frozenOf(resolvedIndex, {segment.trackIdOr()}, syncLockOff);
        const auto locked = resolvedIndex.lockedTargetIds();
        for (const auto& box : work) {
            const auto& c = box.get();
            if (c.id != segmentId && c.startMsOr() >= atMs && !frozen.contains(c.trackIdOr()) && !locked.contains(c.id)) {
                return failure(blocked);
            }
        }
    }
    for (const auto& box : work) {
        const auto& c = box.get();
        if (c.id != segmentId && c.trackIdOr() == segment.trackIdOr() && c.startMsOr() < atMs + duration && atMs < clipEndMs(c)) {
            return failure(blocked);
        }
    }
    return {st::rootOf(root, work), {segmentId}, {}};
}

TypedResult setFrameHoldOptionsTyped(const nt::schema::Root& root, const OptionsRequest& request) {
    if (!root) { return failure({}); }
    const QStringList modes{"in", "out", "playhead", "sequenceTime", "sourceTime"};
    if (request.enabled && (!modes.contains(request.holdOn) ||
        (request.holdOn == "playhead" && !std::isfinite(request.playheadMs)) ||
        ((request.holdOn == "sequenceTime" || request.holdOn == "sourceTime") && !std::isfinite(request.timeMs)))) {
        return failure("Choose a valid frame to hold.");
    }
    const DocIndex index(root);
    const IdSet ids(request.clipIds.begin(), request.clipIds.end());
    const auto editable = index.editableTargets(ids, false, false);
    const double fps = root->fpsOr(30);
    const double frame = 1000.0 / (std::isfinite(fps) && fps > 0 ? fps : 30);
    QStringList changed;
    auto work = st::workOf(root);
    for (auto& box : work) {
        const Clip& clip = box.get();
        if (!ids.contains(clip.id) || !isVideo(clip)) { continue; }
        if (!editable.contains(clip.id)) { return failure(unlockError); }
        Clip next = clip;
        if (!request.enabled) {
            if (!isHoldRemap(clip)) { continue; }
            clearRemap(next);
            // A hold can run past its source window. In motion the clip ends where the window does.
            const double in = clipInPointMs(clip);
            const double rate = sourceRate(clip);
            const double window = (clipOutPointMs(clip) - in) / rate;
            if (window > 0 && clip.durationMsOr() > window) {
                setClipDurationMs(next, window);
                if (next.animations) { next.animations = resliceSourceAnimations(*next.animations, in, in + window * rate, window); }
            }
        } else {
            Clip moving = clip;
            if (isHoldRemap(moving)) { clearRemap(moving); }
            const double start = clip.startMsOr();
            const double end = clipEndMs(clip);
            const double in = clipInPointMs(clip);
            const double rate = sourceRate(clip);
            const double out = clipOutPointMs(clip);
            const double lastSource = std::max(in, out - frame * rate);
            // A hold can outlast its source window, so a time mapped at the clip's rate can land past the media.
            const auto at = [&](double time) {
                const double mapped = sourceMsOf(moving, std::clamp(time, start, std::max(start, std::nextafter(end, start))));
                return hasTimeRemap(moving) ? mapped : std::min(mapped, lastSource);
            };
            double source = at(start);
            if (request.holdOn == "out") {
                source = at(std::max(start, end - frame));
            } else if (request.holdOn == "playhead") { source = at(request.playheadMs); }
            else if (request.holdOn == "sequenceTime") { source = at(request.timeMs); }
            else if (request.holdOn == "sourceTime") { source = std::max(0.0, request.timeMs); }
            writeWindow(next);
            setHold(next, source);
        }
        if (!(next == clip)) {
            changed.append(clip.id);
            box = st::ClipBox(std::move(next));
        }
    }
    if (changed.isEmpty()) { return failure("No frame holds changed.", true); }
    return {st::rootOf(root, work), changed, {}};
}
}
