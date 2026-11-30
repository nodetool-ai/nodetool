#include "edit/groups/GroupOps.h"
#include "edit/clipboard/ClipboardOps.h"
#include "edit/clipboard/RawDocument.h"
#include <QHash>
#include <algorithm>
#include <limits>

namespace nt::edit::groups {
namespace {
ClipList removeReleasingGroups(const ClipList &clips, const IdSet &ids) {
    IdSet parents;
    for (const auto &clip : clips) {
        if (ids.count(clipId(clip)) && isGroupClip(clip)) {
            parents.insert(clipId(clip));
        }
    }
    auto remaining = clips;
    for (auto &clip : remaining) {
        if (parents.count(clip.value("parentId").toString())) {
            clip.remove("parentId");
        }
    }
    return removeClipsLinkAware(remaining, ids);
}
QJsonObject clampToWindow(const QJsonObject &clip, double startMs, double endMs) {
    auto next = clip;
    try {
        if (clipStartMs(next) < startMs) {
            next = trimClip(next, "start", clipStartMs(next) - startMs);
        }
        const double overhang = clipEndMs(next) - endMs;
        if (overhang > 0) {
            next = trimClip(next, "end", -overhang);
        }
        return next;
    } catch (const OpError &) {
        // The web keeps a child that the new window cannot hold at all.
        return clip;
    }
}
} // namespace
ClipList ungroup(const ClipList &clips, const QString &groupId) {
    auto next = clips;
    for (auto &clip : next) {
        if (clip.value("parentId").toString() == groupId) {
            clip.remove("parentId");
        }
    }
    return next;
}
ClipList trimGroup(const ClipList &clips, const QString &groupId, const QString &edge, double deltaMs) {
    const auto group = std::find_if(clips.begin(), clips.end(), [&](const auto &c) { return clipId(c) == groupId; });
    if (group == clips.end()) {
        return clips;
    }
    const auto trimmed = trimClip(*group, edge, deltaMs);
    const auto descendants = groupDescendantIds(clips, groupId);
    auto next = clips;
    for (auto &clip : next) {
        if (clipId(clip) == groupId) {
            clip = trimmed;
        } else if (descendants.count(clipId(clip))) {
            clip = clampToWindow(clip, clipStartMs(trimmed), clipEndMs(trimmed));
        }
    }
    return next;
}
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
QJsonObject applyGroupEdit(const QString &name, QJsonObject raw, const QJsonObject &p) {
    auto doc = structure::editDocument(raw);
    const auto selected = structure::selectedIds(p);
    const IdSet selectedSet(selected.begin(), selected.end());
    const bool linked = p.value("linked").toBool(true);
    const bool selectedGroup = std::any_of(doc.clips.begin(), doc.clips.end(), [&](const auto &c) {
        return selectedSet.count(clipId(c)) && isGroupClip(c);
    });

    if (name == u"groupClips") {
        const auto editable = editableUserTargets(doc, selectedSet, linked, true);
        ClipList members;
        double start = std::numeric_limits<double>::infinity();
        double end = -std::numeric_limits<double>::infinity();
        for (const auto &c : doc.clips) {
            if (!editable.count(clipId(c))) {
                continue;
            }
            members.push_back(c);
            start = std::min(start, clipStartMs(c));
            end = std::max(end, clipEndMs(c));
        }
        if (members.size() < 2) {
            return raw;
        }
        // The group goes on the member track drawn on top: the lowest `index`,
        // wherever that track sits in the array.
        QHash<QString, double> trackOrder;
        const auto tracks = raw.value("tracks").toArray();
        for (qsizetype i = 0; i < tracks.size(); ++i) {
            const auto track = tracks[i].toObject();
            trackOrder.insert(track.value("id").toString(), track.value("index").toDouble(static_cast<double>(i)));
        }
        const auto top = std::min_element(members.begin(), members.end(), [&](const auto &a, const auto &b) {
            return trackOrder.value(clipTrackId(a), std::numeric_limits<double>::infinity()) <
                   trackOrder.value(clipTrackId(b), std::numeric_limits<double>::infinity());
        });
        const auto group = clipboard::makeClip({{"trackId", clipTrackId(*top)},
                                                {"name", "Group"},
                                                {"mediaType", "group"},
                                                {"sourceType", "imported"},
                                                {"status", "generated"},
                                                {"startMs", start},
                                                {"durationMs", std::max(1.0, end - start)}});
        for (auto &c : doc.clips) {
            if (editable.count(clipId(c))) {
                c.insert("parentId", clipId(group));
            }
        }
        doc.clips.push_back(group);
        return structure::withClips(std::move(raw), doc.clips);
    }
    if (name == u"ungroupClips") {
        QStringList groupIds;
        for (const auto &c : doc.clips) {
            if (selectedSet.count(clipId(c)) && isGroupClip(c)) {
                groupIds.append(clipId(c));
            }
        }
        for (const auto &groupId : groupIds) {
            if (editableUserTargets(doc, {groupId}, true, true).count(groupId)) {
                doc.clips = removeReleasingGroups(doc.clips, {groupId});
            }
        }
        return structure::withClips(std::move(raw), doc.clips);
    }
    if (name == u"deleteSelected" || name == u"rippleDeleteSelected") {
        const bool ripple = name == u"rippleDeleteSelected";
        if (!selectedGroup) {
            return structure::withClips(std::move(raw), ripple ? nt::edit::rippleDeleteSelected(doc, selectedSet)
                                                               : nt::edit::deleteSelected(doc, selectedSet));
        }
        const auto editable = editableUserTargets(doc, selectedSet, true, true);
        if (editable.empty()) {
            return raw;
        }
        const auto survivors = removeReleasingGroups(doc.clips, editable);
        if (!ripple) {
            return structure::withClips(std::move(raw), survivors);
        }
        ClipList removed;
        IdSet editedTracks;
        for (const auto &c : doc.clips) {
            if (editable.count(clipId(c))) {
                removed.push_back(c);
                editedTracks.insert(clipTrackId(c));
            }
        }
        const auto options = structure::rippleOptions(raw, p, doc, editedTracks);
        removed.insert(removed.end(), survivors.begin(), survivors.end());
        return structure::withClips(std::move(raw), rippleDelete(removed, editable, options));
    }
    return raw;
}
} // namespace nt::edit::groups
