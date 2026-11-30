#include "app/EditRegistry.h"
#include "edit/EditActions.h"
#include "edit/StructureEdits.h"
#include "edit/TimingEdits.h"
#include "edit/TypedEdits.h"
#include <QJsonArray>
#include <QUuid>
#include <algorithm>
#include <cmath>

namespace {
using namespace nt::edit;
// The clip structure edits on the typed rows (edit/StructureEdits.h). Each copies
// the rule of the EditActions function that it replaced.
nt::app::EditResult clipEdit(const QString& name, const nt::schema::Root& root, const QJsonObject& p) {
    namespace st = nt::edit::structural;
    if (!root) { return {}; }
    const DocIndex index(root);
    const auto work = st::workOf(root);
    const auto owners = st::mediaOwnerIds(*root);
    const auto selected = selectionIds(p);
    const IdSet selectedSet(selected.begin(), selected.end());
    st::Work out = work;
    if (name == u"splitClipAtTime") {
        const auto id = p.value(u"clipId").toString();
        if (!index.editable(id, true, false)) { return {}; }
        out = st::splitClipsLinkAware(work, p.value(u"atMs").toDouble(), {id}, owners, st::tempoBpm(*root),
                                      p.value(u"crossing").toString(QStringLiteral("shorten")), 0);
    } else if (name == u"splitSelectedAtPlayhead") {
        const double timeMs = p.value(u"timeMs").toDouble();
        QStringList requested;
        for (std::size_t i = 0; i < index.clipCount(); ++i) {
            const auto& c = index.clipAt(i);
            const bool wanted = !selectedSet.empty() ? selectedSet.count(c.id) > 0 : !index.lockedTrackIds().count(c.trackIdOr());
            if (wanted && timeMs > c.startMsOr() && timeMs < clipEndMs(c)) { requested.append(c.id); }
        }
        const IdSet targets = index.editableTargets(IdSet(requested.begin(), requested.end()), true, false);
        QStringList targetList;
        for (const auto& id : requested) {
            if (targets.count(id)) { targetList.append(id); }
        }
        out = st::splitClipsLinkAware(work, timeMs, targetList, owners, st::tempoBpm(*root),
                                      p.value(u"crossing").toString(QStringLiteral("shorten")), 0);
    } else if (name == u"deleteSelected" || name == u"rippleDeleteSelected") {
        const IdSet editable = index.editableTargets(st::withoutGroups(index, selectedSet), true, true);
        if (editable.empty()) { return {}; }
        if (name == u"deleteSelected") {
            out = st::removeClipsLinkAware(work, editable);
        } else {
            std::vector<const st::Clip*> removed;
            for (std::size_t i = 0; i < index.clipCount(); ++i) {
                if (editable.count(index.clipAt(i).id)) { removed.push_back(&index.clipAt(i)); }
            }
            RippleOptions options;
            options.lockedTrackIds = index.lockedTrackIds();
            options.lockedClipIds = index.lockedTargetIds();
            out = st::rippleDelete(root, removed, st::removeClipsLinkAware(work, editable), options);
        }
    } else if (name == u"resolveDropAction") {
        if (p.value(u"mode").toString() == u"overlap") { return {}; }
        const IdSet locked = index.lockedTargetIds();
        IdSet moved;
        for (const auto& id : selectedSet) {
            if (!locked.count(id)) { moved.insert(id); }
        }
        if (moved.empty()) { return {}; }
        RippleOptions options;
        options.lockedTrackIds = index.lockedTrackIds();
        options.lockedClipIds = locked;
        options.bpm = st::tempoBpm(*root);
        out = st::resolveDrop(root, work, moved, p.value(u"mode").toString(), options);
        // A drop that would split or remove a clip owning a media track keeps an overlap instead.
        if (!owners.empty()) {
            IdSet kept;
            for (const auto& box : out) { kept.insert(box->id); }
            for (const auto& box : work) {
                if (owners.count(box->id) && !kept.count(box->id)) { return {}; }
            }
        }
    }
    return {st::rootOf(root, out), {}};
}

const bool registered = [] {
    for (const auto& name : QStringList{
             "splitClipAtTime", "splitSelectedAtPlayhead", "deleteSelected", "rippleDeleteSelected", "resolveDropAction"}) {
        nt::app::registerEdit(name, nt::app::BuiltinClipEdit{name, &clipEdit});
    }
    // The trim and timing edits run on the typed rows (TimingEdits.h).
    for (const auto& name : QStringList{
             "moveClip", "moveSelectedClips", "nudge", "trimClipStart", "trimClipEnd", "rippleTrimClipStart",
             "rippleTrimClipEnd", "rollClipEdge", "rateStretchClip", "slideClip", "slipClip"}) {
        nt::app::registerEdit(name, nt::app::BuiltinClipEdit{name, &nt::edit::timing::builtinEdit});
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
