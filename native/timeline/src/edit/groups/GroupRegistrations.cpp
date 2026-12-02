#include "app/EditRegistry.h"
#include "edit/TimingEdits.h"
#include "edit/groups/GroupOps.h"
namespace {
const bool registered = [] {
    nt::app::registerEdit("groupClips", nt::edit::groups::groupClips);
    nt::app::registerEdit("ungroupClips", nt::edit::groups::ungroupClips);
    nt::app::overrideEdit("deleteSelected", nt::edit::groups::deleteSelected);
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
