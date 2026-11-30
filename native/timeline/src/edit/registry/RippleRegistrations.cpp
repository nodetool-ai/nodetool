#include "app/EditRegistry.h"
#include "edit/TimingEdits.h"
#include "edit/clipboard/RawDocument.h"
#include "edit/groups/GroupOps.h"
#include "edit/registry/TargetingEditAdapter.h"
#include "edit/targeting/TrackTargeting.h"
#include <algorithm>

namespace {
QJsonArray jsonIds(const nt::edit::IdSet& ids) {
    QJsonArray result;
    for (const auto& id : ids) {
        result.append(id);
    }
    return result;
}
bool targetsGroup(const QString& action, const QJsonObject& raw, const QJsonObject& payload) {
    // Gap edits target a track. Trims use the primary clip, deletes use the selection.
    if (action == u"closeGapAt") {
        return false;
    }
    const auto selected = action == u"rippleDeleteSelected" ? nt::edit::structure::selectedIds(payload)
                                                          : QStringList{payload.value("clipId").toString()};
    const nt::edit::IdSet targets(selected.begin(), selected.end());
    const auto clips = raw.value("clips").toArray();
    return std::any_of(clips.begin(), clips.end(), [&](const auto& value) {
        const auto clip = value.toObject();
        return targets.contains(nt::edit::clipId(clip)) && nt::edit::isGroupClip(clip);
    });
}
// The targeting state of the app, for a payload that does not carry it.
QJsonObject withTargeting(QJsonObject payload) {
    const auto& state = nt::targeting::TrackTargeting::current().state();
    if (!payload.contains("untargetedTrackIds")) {
        payload.insert("untargetedTrackIds", jsonIds(state.untargetedTrackIds));
    }
    if (!payload.contains("syncLockOffTrackIds")) {
        payload.insert("syncLockOffTrackIds", jsonIds(state.syncLockOffTrackIds));
    }
    return payload;
}
QJsonObject applyRippleEdit(const QString& action, QJsonObject raw, QJsonObject payload) {
    payload = withTargeting(std::move(payload));
    if (targetsGroup(action, raw, payload)) {
        return nt::edit::groups::applyGroupEdit(action, std::move(raw), payload);
    }
    return nt::edit::registry::applyTargetingEdit(action, std::move(raw), payload);
}
const bool registered = [] {
    nt::app::overrideEdit("rippleDeleteSelected", [](QJsonObject raw, const QJsonObject& payload) {
        return applyRippleEdit("rippleDeleteSelected", std::move(raw), payload);
    });
    for (const auto& name : QStringList{"rippleTrimClipStart", "rippleTrimClipEnd"}) {
        nt::app::overrideEdit(name, [name](const nt::schema::Root& root, const QJsonObject& payload) {
            return nt::edit::timing::overrideEdit(name, root, withTargeting(payload));
        });
    }
    nt::app::registerEdit("closeGapAt", [](QJsonObject raw, const QJsonObject& payload) {
        return applyRippleEdit("closeGapAt", std::move(raw), payload);
    });
    return true;
}();
} // namespace
