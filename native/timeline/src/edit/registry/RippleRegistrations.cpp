#include "app/EditRegistry.h"
#include "edit/TimingEdits.h"
#include "edit/TypedEdits.h"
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
bool targetsGroup(const QString& action, const nt::schema::Root& root, const QJsonObject& payload) {
    // Gap edits target a track. Deletes use the selection.
    if (action == u"closeGapAt" || !root) {
        return false;
    }
    const auto selected = nt::edit::selectionIds(payload);
    const nt::edit::IdSet targets(selected.begin(), selected.end());
    return std::any_of(root->clips.begin(), root->clips.end(), [&](const auto& box) {
        return targets.contains(box->id) && nt::edit::isGroupClip(box.get());
    });
}
// The targeting state of the app, for a payload that does not carry it.
QJsonObject withTargeting(QJsonObject payload) {
    if (payload.contains("untargetedTrackIds") && payload.contains("syncLockOffTrackIds")) {
        return payload;
    }
    const auto& state = nt::targeting::TrackTargeting::current().state();
    if (!payload.contains("untargetedTrackIds")) {
        payload.insert("untargetedTrackIds", jsonIds(state.untargetedTrackIds));
    }
    if (!payload.contains("syncLockOffTrackIds")) {
        payload.insert("syncLockOffTrackIds", jsonIds(state.syncLockOffTrackIds));
    }
    return payload;
}
nt::app::EditResult applyRippleEdit(const QString& action, const nt::schema::Root& root, QJsonObject payload) {
    payload = withTargeting(std::move(payload));
    if (targetsGroup(action, root, payload)) {
        return nt::edit::groups::rippleDeleteSelected(root, payload);
    }
    return nt::edit::registry::applyTargetingEditTyped(action, root, payload);
}
const bool registered = [] {
    nt::app::overrideEdit("rippleDeleteSelected", [](const nt::schema::Root& root, const QJsonObject& payload) {
        return applyRippleEdit("rippleDeleteSelected", root, payload);
    });
    for (const auto& name : QStringList{"rippleTrimClipStart", "rippleTrimClipEnd"}) {
        nt::app::overrideEdit(name, [name](const nt::schema::Root& root, const QJsonObject& payload) {
            return nt::edit::timing::overrideEdit(name, root, withTargeting(payload));
        });
    }
    nt::app::registerEdit("closeGapAt", [](const nt::schema::Root& root, const QJsonObject& payload) {
        return applyRippleEdit("closeGapAt", root, payload);
    });
    return true;
}();
} // namespace
