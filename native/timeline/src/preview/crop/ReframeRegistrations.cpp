#include "ReframeEditing.h"
#include "app/EditRegistry.h"
namespace {
const bool registered = [] {
    for (const auto& name :
         {"setClipCropEdge", "setClipReframeSubject", "addClipReframeKeyframe", "clearClipReframe"}) {
        nt::app::registerEdit(name, [action = QString(name)](const nt::schema::Root& root, const QJsonObject& payload) {
            return nt::reframe::editTyped(root, action, payload);
        });
    }
    return true;
}();
} // namespace
