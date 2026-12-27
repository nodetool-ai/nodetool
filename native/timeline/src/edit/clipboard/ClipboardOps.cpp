#include "edit/clipboard/ClipboardOps.h"
#include "edit/clipboard/RawDocument.h"
#include "scene/ParamCurves.h"
#include "app/EditRegistry.h"
#include "edit/StructureEdits.h"
#include "edit/TimingEdits.h"
#include <QHash>
#include <algorithm>
#include <cmath>
#include <limits>

namespace nt::edit::clipboard {
namespace {
// native-rules #14: mutable namespace-scope clipboard shared by every caller
ClipList clipboard;
const QMap<QString, QStringList> fields{{"motion", {"transform", "crop", "borderRadius"}},
                                        {"opacity", {"opacity", "blendMode"}},
                                        {"effects", {"effects"}},
                                        {"animations", {"animations"}},
                                        {"volume", {"volumeDb"}},
                                        {"audioEffects", {"audioEffects"}}};
} // namespace
int copyClipsToClipboard(const ClipList &clips) {
    // QJsonObject is implicitly shared and detaches on write, including nested values.
    clipboard = clips;
    return static_cast<int>(clipboard.size());
}
bool hasClipboardClips() {
    return !clipboard.empty();
}
int clipboardClipCount() {
    return static_cast<int>(clipboard.size());
}
QJsonArray clipboardSnapshot() {
    return structure::clipsToJson(clipboard);
}
std::optional<QJsonObject> firstClipboardClip() {
    return clipboard.empty() ? std::nullopt : std::optional<QJsonObject>(clipboard.front());
}
void clearClipClipboard() {
    clipboard.clear();
}
QJsonObject makeClip(const QJsonObject &overrides) {
    QJsonObject clip{{"id", overrides.contains("id") ? overrides.value("id") : QJsonValue(newId())},
                     {"trackId", ""},
                     {"name", ""},
                     {"startMs", 0},
                     {"durationMs", 0},
                     {"mediaType", "video"},
                     {"sourceType", "generated"},
                     {"status", "draft"},
                     {"locked", false},
                     {"versions", QJsonArray{}}};
    for (auto it = overrides.begin(); it != overrides.end(); ++it) {
        clip.insert(it.key(), it.value());
    }
    return clip;
}
ClipList cloneClips(const ClipList &clips) {
    QHash<QString, int> groupCount;
    QHash<QString, QString> freshIds;
    ClipList copies;
    copies.reserve(clips.size());
    for (const auto &clip : clips) {
        auto copy = clip;
        copy.insert("id", newId());
        copies.push_back(makeClip(copy));
        freshIds.insert(clipId(clip), clipId(copies.back()));
        if (clip.contains("linkId")) {
            ++groupCount[clip.value("linkId").toString()];
        }
    }
    QHash<QString, QString> freshLinks;
    for (auto &clip : copies) {
        if (clip.contains("parentId")) {
            const auto parent = freshIds.constFind(clip.value("parentId").toString());
            if (parent == freshIds.cend()) {
                clip.remove("parentId");
            } else {
                clip.insert("parentId", *parent);
            }
        }
        const auto link = clip.value("linkId").toString();
        if (clip.contains("linkId") && groupCount.value(link) >= 2) {
            if (!freshLinks.contains(link)) {
                freshLinks.insert(link, newId());
            }
            clip.insert("linkId", freshLinks.value(link));
        } else {
            clip.remove("linkId");
        }
    }
    return copies;
}
ClipList cloneClipsToTrack(const ClipList &clips, const QString &trackId) {
    auto copies = cloneClips(clips);
    for (auto &clip : copies) {
        clip.insert("trackId", trackId);
    }
    return copies;
}
ClipList buildPastedClips(const QJsonArray &tracks, double atMs, const std::optional<IdSet> &targetedTrackIds) {
    if (clipboard.empty()) {
        return {};
    }
    double minStart = std::numeric_limits<double>::infinity();
    for (const auto &clip : clipboard) {
        minStart = std::min(minStart, clipStartMs(clip));
    }
    auto sorted = structure::clipsFromJson(tracks);
    std::stable_sort(sorted.begin(), sorted.end(), [](const auto &a, const auto &b) {
        return a.value("index").toDouble() < b.value("index").toDouble();
    });
    IdSet writable;
    for (const auto &track : sorted) {
        const auto id = track.value("id").toString();
        if (!track.value("locked").toBool() && (!targetedTrackIds || targetedTrackIds->count(id))) {
            writable.insert(id);
        }
    }
    ClipList pasted;
    for (auto clip : clipboard) {
        auto track = clipTrackId(clip);
        if (!writable.count(track)) {
            const auto fallback = std::find_if(sorted.begin(), sorted.end(), [&](const auto &t) {
                return writable.count(t.value("id").toString()) &&
                       clipFitsTrack(clip.value("mediaType").toString(), t.value("type").toString());
            });
            if (fallback == sorted.end()) {
                continue;
            }
            track = fallback->value("id").toString();
        }
        clip.insert("trackId", track);
        const double anchored = atMs + (clipStartMs(clip) - minStart);
        const double lower = std::floor(anchored);
        const double rounded = anchored - lower < 0.5 ? lower : lower + 1;
        clip.insert("startMs", std::max(0.0, rounded));
        pasted.push_back(clip);
    }
    return cloneClips(pasted);
}
QStringList pasteAttributeGroups() {
    return {"motion", "opacity", "effects", "animations", "speed", "volume", "audioEffects"};
}
bool attributeGroupApplies(const QString &group, const QJsonObject &target) {
    const auto type = target.value("mediaType").toString();
    if (group == u"speed") {
        return type == u"video" || type == u"audio";
    }
    if (group == u"volume" || group == u"audioEffects") {
        return type == u"video" || type == u"audio" || type == u"midi";
    }
    return type != u"audio" && type != u"midi";
}
namespace {
// The Paste Attributes group whose parameter a param curve keys.
QString curveGroup(const QString &property) {
    if (scene::parseEffectCurveName(property)) {
        return QStringLiteral("effects");
    }
    return property == u"volumeDb" ? QStringLiteral("volume") : QStringLiteral("animations");
}
// Param curves travel with the group they belong to. So a volume key reaches a sound clip, which
// takes no animations, an effect's keys arrive with the effect, and pasting animations leaves the
// target's own volume and effect keys alone. `pasteAttributes.ts` does the same on the web.
void patchParamCurves(AttributePatch &patch, const QJsonObject &source, const QJsonObject &target, const IdSet &groups) {
    const auto sourceCurves = source.value("paramCurves").toArray();
    const auto targetCurves = target.value("paramCurves").toArray();
    if (sourceCurves.isEmpty() && targetCurves.isEmpty()) {
        return;
    }
    const auto taken = [&](const QJsonValue &curve) {
        const auto group = curveGroup(curve.toObject().value("property").toString());
        return groups.count(group) > 0 && attributeGroupApplies(group, target);
    };
    QJsonArray curves;
    for (const auto &value : targetCurves) {
        if (!taken(value)) {
            curves.append(value);
        }
    }
    for (const auto &value : sourceCurves) {
        if (taken(value)) {
            curves.append(value);
        }
    }
    // An undefined value removes the field when the patch is applied.
    patch.insert("paramCurves", curves.isEmpty() ? QJsonValue(QJsonValue::Undefined) : QJsonValue(curves));
}
}  // namespace
AttributePatch attributePatch(const QJsonObject &source, const QJsonObject &target, const IdSet &groups) {
    AttributePatch patch;
    for (const auto &group : groups) {
        if (group == u"speed" || !attributeGroupApplies(group, target)) {
            continue;
        }
        for (const auto &field : fields.value(group)) {
            patch.insert(field, source.value(field));
        }
    }
    patchParamCurves(patch, source, target, groups);
    return patch;
}
QStringList marqueeSelection(const ClipList &clips, const std::vector<TrackBounds> &rows, double startMs, double endMs,
                             double top, double bottom, const QStringList &baseSelection) {
    QHash<QString, TrackBounds> bounds;
    for (const auto &row : rows) {
        bounds.insert(row.trackId, row);
    }
    QStringList selected;
    IdSet seen;
    for (const auto &id : baseSelection) {
        if (seen.insert(id).second) {
            selected.append(id);
        }
    }
    for (const auto &clip : clips) {
        const auto lane = bounds.constFind(clipTrackId(clip));
        if (lane == bounds.cend() || lane->top > bottom || lane->bottom < top) {
            continue;
        }
        if (clipEndMs(clip) > startMs && clipStartMs(clip) < endMs && seen.insert(clipId(clip)).second) {
            selected.append(clipId(clip));
        }
    }
    return selected;
}
} // namespace nt::edit::clipboard

namespace nt::edit::clipboard {
namespace {
namespace st = nt::edit::structural;

// The ids and, for a group, every descendant (withDescendants over typed rows).
IdSet withDescendantsOf(const DocIndex &index, IdSet ids) {
    QHash<QString, QStringList> children;
    QStringList pending;
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        const auto &clip = index.clipAt(i);
        const auto parent = clip.parentIdOr();
        if (!parent.isEmpty()) {
            children[parent].append(clip.id);
        }
        if (ids.count(clip.id) && isGroupClip(clip)) {
            pending.append(clip.id);
        }
    }
    IdSet visited;
    while (!pending.isEmpty()) {
        const auto parent = pending.takeLast();
        if (!visited.insert(parent).second) {
            continue;
        }
        for (const auto &child : children.value(parent)) {
            ids.insert(child);
            pending.append(child);
        }
    }
    return ids;
}

std::vector<st::Clip> clipsOf(const DocIndex &index, const IdSet &ids) {
    std::vector<st::Clip> result;
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        if (ids.count(index.clipAt(i).id)) {
            result.push_back(index.clipAt(i));
        }
    }
    return result;
}

// The root with `clips` appended.
nt::schema::Root appended(const nt::schema::Root &root, const std::vector<st::Clip> &clips) {
    auto work = st::workOf(root);
    for (const auto &clip : clips) {
        work.emplace_back(clip);
    }
    return st::materialize(root, work);
}

// The clipboard holds clip JSON: a boundary. Its clips enter the typed rows here, by the generated decode.
std::vector<st::Clip> clipboardClips(const ClipList& source) {
    std::vector<st::Clip> clips;
    clips.reserve(source.size());
    for (const auto &clip : source) {
        clips.push_back(st::Clip::fromJson(clip));  // json-boundary: the clipboard
    }
    return clips;
}

// buildPastedClips over typed rows: the clipboard clips, placed on writable tracks and cloned.
std::vector<st::Clip> pastedClips(const nt::schema::Root &root, double atMs, const IdSet &targeted,
                                 const ClipList& contents) {
    if (contents.empty()) {
        return {};
    }
    const auto source = clipboardClips(contents);
    double minStart = std::numeric_limits<double>::infinity();
    for (const auto &clip : source) {
        minStart = std::min(minStart, clip.startMsOr());
    }
    std::vector<const nt::schema::TimelineTrack *> sorted;
    for (const auto &track : root->tracks) {
        sorted.push_back(&track.get());
    }
    std::stable_sort(sorted.begin(), sorted.end(), [](const auto *a, const auto *b) {
        return static_cast<double>(a->indexOr(0)) < static_cast<double>(b->indexOr(0));
    });
    IdSet writable;
    for (const auto *track : sorted) {
        if (!track->lockedOr() && targeted.count(track->idOr())) {
            writable.insert(track->idOr());
        }
    }
    std::vector<st::Clip> pasted;
    for (auto clip : source) {
        auto track = clip.trackIdOr();
        if (!writable.count(track)) {
            const auto fallback = std::find_if(sorted.begin(), sorted.end(), [&](const auto *t) {
                return writable.count(t->idOr()) && clipFitsTrack(clip.mediaTypeOr(), t->typeOr());
            });
            if (fallback == sorted.end()) {
                continue;
            }
            track = (*fallback)->idOr();
        }
        setClipTrackId(clip, track);
        const double anchored = atMs + (clip.startMsOr() - minStart);
        const double lower = std::floor(anchored);
        const double rounded = anchored - lower < 0.5 ? lower : lower + 1;
        setClipStartMs(clip, std::max(0.0, rounded));
        pasted.push_back(std::move(clip));
    }
    return st::cloneClips(pasted);
}

bool groupApplies(const QString &group, const QString &type) {
    if (group == u"speed") {
        return type == u"video" || type == u"audio";
    }
    if (group == u"volume" || group == u"audioEffects") {
        return type == u"video" || type == u"audio" || type == u"midi";
    }
    return type != u"audio" && type != u"midi";
}

// A JSON `insert(key, source.value(key))` on typed rows: the source value, or no key when the source has none.
template <typename Get, typename Set>
void copyField(st::Clip &target, const st::Clip &source, const QString &key, Get get, Set set) {
    set(target, get(source));
    nt::schema::dropExtrasKey(target.extras, key);
    if (!get(source).has_value() && source.extras.contains(key)) {
        target.extras.insert(key, source.extras.value(key));
    }
}

// attributePatch on typed rows: the fields of each group that applies to the target.
st::Clip patchedAttributes(st::Clip target, const st::Clip &source, const IdSet &groups) {
    const auto type = target.mediaTypeOr();
    for (const auto &group : groups) {
        if (group == u"speed" || !groupApplies(group, type)) {
            continue;
        }
        if (group == u"motion") {
            copyField(target, source, QStringLiteral("transform"), [](const st::Clip &c) { return c.transform; },
                      [](st::Clip &c, auto v) { c.transform = std::move(v); });
            copyField(target, source, QStringLiteral("crop"), [](const st::Clip &c) { return c.crop(); },
                      [](st::Clip &c, auto v) { c.editCold([&](auto &cold) { cold.crop = std::move(v); }); });
            copyField(target, source, QStringLiteral("borderRadius"), [](const st::Clip &c) { return c.borderRadius(); },
                      [](st::Clip &c, auto v) { c.editCold([&](auto &cold) { cold.borderRadius = v; }); });
        } else if (group == u"opacity") {
            copyField(target, source, QStringLiteral("opacity"), [](const st::Clip &c) { return c.opacity; },
                      [](st::Clip &c, auto v) { c.opacity = v; });
            copyField(target, source, QStringLiteral("blendMode"), [](const st::Clip &c) { return c.blendMode(); },
                      [](st::Clip &c, auto v) { c.editCold([&](auto &cold) { cold.blendMode = v; }); });
        } else if (group == u"effects") {
            copyField(target, source, QStringLiteral("effects"), [](const st::Clip &c) { return c.effects; },
                      [](st::Clip &c, auto v) { c.effects = std::move(v); });
        } else if (group == u"animations") {
            copyField(target, source, QStringLiteral("animations"), [](const st::Clip &c) { return c.animations; },
                      [](st::Clip &c, auto v) { c.animations = std::move(v); });
        } else if (group == u"volume") {
            copyField(target, source, QStringLiteral("volumeDb"), [](const st::Clip &c) { return c.volumeDb; },
                      [](st::Clip &c, auto v) { c.volumeDb = v; });
        } else if (group == u"audioEffects") {
            copyField(target, source, QStringLiteral("audioEffects"), [](const st::Clip &c) { return c.audioEffects; },
                      [](st::Clip &c, auto v) { c.audioEffects = std::move(v); });
        }
    }
    // patchParamCurves: a curve travels with the group of the parameter that it keys.
    const bool sourceCurves = source.paramCurves.has_value() && !source.paramCurves->empty();
    const bool targetCurves = target.paramCurves.has_value() && !target.paramCurves->empty();
    if (!sourceCurves && !targetCurves) {
        return target;
    }
    const auto taken = [&](const nt::schema::AnimationPropertyCurve &curve) {
        const auto group = curveGroup(curve.property);
        return groups.count(group) > 0 && groupApplies(group, type);
    };
    nt::schema::List<nt::schema::AnimationPropertyCurve> curves;
    if (targetCurves) {
        for (const auto &curve : *target.paramCurves) {
            if (!taken(curve)) { curves = std::move(curves).push_back(curve); }
        }
    }
    if (sourceCurves) {
        for (const auto &curve : *source.paramCurves) {
            if (taken(curve)) { curves = std::move(curves).push_back(curve); }
        }
    }
    target.paramCurves = curves.empty() ? std::nullopt : std::optional(std::move(curves));
    nt::schema::dropExtrasKey(target.extras, QStringLiteral("paramCurves"));
    return target;
}
} // namespace

nt::app::EditResult applyClipboardEditTyped(const QString &name, const nt::schema::Root &root, const QJsonObject &p) {
    if (!root) {
        return {};
    }
    const DocIndex index(root);
    const auto selection = selectionIds(p);
    const IdSet ids(selection.begin(), selection.end());
    const bool linked = p.value("linked").toBool(true);
    const auto settled = [&](const nt::schema::Root &base, const IdSet &requested, const QString &mode) {
        const auto next = st::settleDrop(base, p, requested, mode);
        return nt::app::EditResult{next ? next : base, {}};
    };
    if (name == u"copy" || name == u"cut" || name == u"copyForCut") {
        if (ids.empty()) {
            return {};
        }
        auto copiedIds = withDescendantsOf(index, ids);
        if (name != u"copy") {
            for (const auto &id : index.lockedTargetIds()) {
                copiedIds.erase(id);
            }
        }
        ClipList copied;
        for (const auto &clip : clipsOf(index, copiedIds)) {
            copied.push_back(clip.toJson());  // json-boundary: the clipboard
        }
        copyClipsToClipboard(copied);
        if (name == u"cut") {
            const auto remove = nt::app::findEdit("deleteSelected");
            if (remove) {
                return remove(root, p);
            }
        }
        return {};
    }
    if (name == u"paste" || name == u"pasteInsert") {
        const auto untargeted = st::stateIds(*root, p, "untargetedTrackIds");
        IdSet targets;
        for (const auto &track : root->tracks) {
            if (!track->lockedOr() && !untargeted.count(track->idOr())) {
                targets.insert(track->idOr());
            }
        }
        const auto& contents = p.contains(u"clips") ? structure::clipsFromJson(p.value(u"clips").toArray()) : clipboard;
        const auto pasted = pastedClips(root, p.value("atMs").toDouble(), targets, contents);
        if (pasted.empty()) {
            return {};
        }
        IdSet pastedIds;
        for (const auto &clip : pasted) {
            pastedIds.insert(clip.id);
        }
        const auto mode = name == u"pasteInsert" ? QStringLiteral("insert") : p.value("mode").toString("overlap");
        return settled(appended(root, pasted), pastedIds, mode);
    }
    if (name == u"duplicateSelected" || name == u"duplicate" || name == u"duplicateWithGap") {
        const auto requested = withDescendantsOf(index, ids);
        const auto sources = clipsOf(index, index.editableTargets(requested, false, false));
        if (sources.empty()) {
            return {};
        }
        double start = std::numeric_limits<double>::infinity();
        double end = -std::numeric_limits<double>::infinity();
        for (const auto &clip : sources) {
            start = std::min(start, clip.startMsOr());
            end = std::max(end, clipEndMs(clip));
        }
        auto copies = st::cloneClips(sources);
        const double offset = name == u"duplicateWithGap" ? 1000 : p.value("offsetMs").toDouble();
        const double spanMs = end - start;
        IdSet copyIds;
        for (auto &clip : copies) {
            setClipStartMs(clip, clip.startMsOr() + spanMs + offset);
            copyIds.insert(clip.id);
        }
        // The copies drop like a paste, in the timeline's drop mode. Without a mode they overwrite.
        return settled(appended(root, copies), copyIds, p.value("mode").toString("overwrite"));
    }
    if (name == u"altDragCopy") {
        const auto primaryId = p.value("clipId").toString();
        if (!index.clip(primaryId) || !index.editable(primaryId, false, false)) {
            return {};
        }
        const bool multi = ids.count(primaryId) && ids.size() > 1;
        auto roots = withDescendantsOf(index, multi ? ids : IdSet{primaryId});
        if (linked) {
            IdSet links;
            for (std::size_t i = 0; i < index.clipCount(); ++i) {
                const auto &clip = index.clipAt(i);
                if (roots.count(clip.id) && st::hasLinkKey(clip)) {
                    links.insert(clipLinkId(clip));
                }
            }
            for (std::size_t i = 0; i < index.clipCount(); ++i) {
                const auto &clip = index.clipAt(i);
                if (st::hasLinkKey(clip) && links.count(clipLinkId(clip))) {
                    roots.insert(clip.id);
                }
            }
        }
        const auto copies = st::cloneClips(clipsOf(index, roots));
        auto current = appended(root, copies);
        const auto move = nt::app::findEdit(multi ? "moveSelectedClips" : "moveClip");
        if (move) {
            const auto moved = move(current, p);
            if (moved.root) {
                current = moved.root;
            }
        }
        return settled(current, multi ? ids : IdSet{primaryId}, p.value("mode").toString("overlap"));
    }
    if (name == u"pasteClipAttributes" || name == u"pasteAttributes") {
        const auto sourceJson =
            p.contains("source") ? p.value("source").toObject() : firstClipboardClip().value_or(QJsonObject{});
        if (sourceJson.isEmpty()) {
            return {};
        }
        // The source clip is payload or clipboard JSON: a boundary, decoded once.
        const auto source = st::Clip::fromJson(sourceJson);  // json-boundary: the clipboard
        const auto sourceId = sourceJson.value("id").toString();
        IdSet groups;
        for (const auto &value : p.value("groups").toArray()) {
            groups.insert(value.toString());
        }
        const auto editable = index.editableTargets(ids, false, false);
        auto work = st::workOf(root);
        for (auto &box : work) {
            if (!editable.count(box->id) || box->id == sourceId) {
                continue;
            }
            auto next = patchedAttributes(box.get(), source, groups);
            if (!(next == box.get())) {
                box = st::ClipBox(std::move(next));
            }
        }
        auto current = st::rootOf(root, work);
        // D3 supplies the store's retiming path. Keep the whole action in this call for one undo entry.
        if (groups.count("speed")) {
            for (const auto& id : selection) {
                if (!editable.count(id) || id == sourceId) { continue; }
                const auto base = current ? current : root;
                const auto* target = nt::app::findClip(base, id);
                if (target && groupApplies("speed", target->mediaTypeOr())) {
                    const auto result = nt::edit::timing::setClipSpeed(
                        base, {{"clipId", id}, {"speedMultiplier", sourceRate(source)}});
                    if (result.root) { current = result.root; }
                }
            }
        }
        return {current, {}};
    }
    return {};
}
} // namespace nt::edit::clipboard
