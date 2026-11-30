#include "app/EditRegistry.h"
#include "edit/TimingEdits.h"
#include "edit/groups/GroupOps.h"
namespace {
const bool registered = [] {
    for (const auto &name : QStringList{"groupClips", "ungroupClips"}) {
        nt::app::registerEdit(name, [name](QJsonObject raw, const QJsonObject &payload) {
            return nt::edit::groups::applyGroupEdit(name, std::move(raw), payload);
        });
    }
    nt::app::overrideEdit("deleteSelected", [](QJsonObject raw, const QJsonObject &payload) {
        return nt::edit::groups::applyGroupEdit("deleteSelected", std::move(raw), payload);
    });
    // A group moves and trims as one unit (TimingEdits.h, Mode::groups).
    for (const auto &name :
         QStringList{"moveClip", "moveSelectedClips", "nudge", "trimClipStart", "trimClipEnd", "rollClipEdge"}) {
        nt::app::overrideEdit(name, [name](const nt::schema::Root &root, const QJsonObject &payload) {
            return nt::edit::timing::overrideEdit(name, root, payload);
        });
    }
    return true;
}();
} // namespace
