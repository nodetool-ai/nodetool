#include "edit/groups/GroupOps.h"
#include "edit/StructureEdits.h"
#include <QHash>
#include <algorithm>
#include <limits>

namespace nt::edit::groups {
std::optional<Gap> childSpanMs(const ClipList &clips, const QString &groupId) {
    const auto descendants = groupDescendantIds(clips, groupId);
    double start = std::numeric_limits<double>::infinity();
    double end = -std::numeric_limits<double>::infinity();
    for (const auto &clip : clips) {
        if (!descendants.count(clipId(clip))) {
            continue;
        }
        start = std::min(start, clipStartMs(clip));
        end = std::max(end, clipEndMs(clip));
    }
    return end > start ? std::optional<Gap>({start, end}) : std::nullopt;
}
nt::app::EditResult groupClips(const nt::schema::Root &root, const QJsonObject &p) {
    namespace st = nt::edit::structural;
    if (!root) { return {}; }
    const DocIndex index(root);
    const auto selected = selectionIds(p);
    const IdSet selectedSet(selected.begin(), selected.end());
    const IdSet editable = index.editableTargets(selectedSet, p.value("linked").toBool(true), true);
    std::vector<const st::Clip *> members;
    double start = std::numeric_limits<double>::infinity();
    double end = -std::numeric_limits<double>::infinity();
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        const auto &c = index.clipAt(i);
        if (!editable.count(c.id)) { continue; }
        members.push_back(&c);
        start = std::min(start, c.startMsOr());
        end = std::max(end, clipEndMs(c));
    }
    if (members.size() < 2) { return {}; }
    // The group goes on the member track drawn on top: the lowest `index`,
    // wherever that track sits in the array.
    QHash<QString, double> trackOrder;
    for (std::size_t i = 0; i < root->tracks.size(); ++i) {
        const auto &track = root->tracks[i].get();
        trackOrder.insert(track.idOr(), static_cast<double>(track.indexOr(static_cast<int64_t>(i))));
    }
    const auto top = std::min_element(members.begin(), members.end(), [&](const auto *a, const auto *b) {
        return trackOrder.value(a->trackIdOr(), std::numeric_limits<double>::infinity()) <
               trackOrder.value(b->trackIdOr(), std::numeric_limits<double>::infinity());
    });
    const auto group = st::newClip(newId())
                           .withTrackId((*top)->trackIdOr())
                           .withName(QStringLiteral("Group"))
                           .withMediaType(nt::schema::TimelineClipMediaType::Group)
                           .withSourceType(nt::schema::TimelineClipSourceType::Imported)
                           .withStatus(nt::schema::TimelineClipStatus::Generated)
                           .withStartMs(start)
                           .withDurationMs(std::max(1.0, end - start));
    auto work = st::workOf(root);
    for (auto &box : work) {
        if (editable.count(box->id)) { box = st::ClipBox(st::withParentId(box.get(), group.id)); }
    }
    work.emplace_back(group);
    return {st::rootOf(root, work), {}};
}

nt::app::EditResult ungroupClips(const nt::schema::Root &root, const QJsonObject &p) {
    namespace st = nt::edit::structural;
    if (!root) { return {}; }
    const auto selected = selectionIds(p);
    const IdSet selectedSet(selected.begin(), selected.end());
    QStringList groupIds;
    for (const auto &box : root->clips) {
        if (selectedSet.count(box->id) && isGroupClip(box.get())) { groupIds.append(box->id); }
    }
    auto work = st::workOf(root);
    for (const auto &groupId : groupIds) {
        // Each release reads the document as the earlier releases left it.
        const DocIndex index(st::materialize(root, work));
        if (index.editable(groupId, true, true)) { work = st::removeReleasingGroups(work, {groupId}); }
    }
    return {st::rootOf(root, work), {}};
}

nt::app::EditResult deleteSelected(const nt::schema::Root &root, const QJsonObject &p) {
    namespace st = nt::edit::structural;
    if (!root) { return {}; }
    const DocIndex index(root);
    const auto selected = selectionIds(p);
    const IdSet editable = index.editableTargets(IdSet(selected.begin(), selected.end()), true, true);
    if (editable.empty()) { return {}; }
    return {st::rootOf(root, st::removeReleasingGroups(st::workOf(root), editable)), {}};
}

nt::app::EditResult rippleDeleteSelected(const nt::schema::Root &root, const QJsonObject &p) {
    namespace st = nt::edit::structural;
    if (!root) { return {}; }
    const DocIndex index(root);
    const auto selected = selectionIds(p);
    const IdSet editable = index.editableTargets(IdSet(selected.begin(), selected.end()), true, true);
    if (editable.empty()) { return {}; }
    const auto survivors = st::removeReleasingGroups(st::workOf(root), editable);
    std::vector<const st::Clip *> removed;
    IdSet editedTracks;
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        if (!editable.count(index.clipAt(i).id)) { continue; }
        removed.push_back(&index.clipAt(i));
        editedTracks.insert(index.clipAt(i).trackIdOr());
    }
    const auto options = st::payloadRippleOptions(index, p, editedTracks);
    return {st::rootOf(root, st::rippleDelete(root, removed, survivors, options)), {}};
}

} // namespace nt::edit::groups
