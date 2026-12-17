#include "Keyframes.h"
#include "app/EditRegistry.h"
namespace {
const bool registered = [] {
    for (const auto& action :
         QStringList{"input", "field", "stopwatch", "toggle", "delete", "key", "move", "easing", "animations",
                     "moveMany", "easingMany", "deleteMany", "bypass"}) {
        nt::app::registerEdit("keyframes." + action, [action](const nt::schema::Root& root, const QJsonObject& request) {
            auto payload = request;
            payload.insert("action", action);
            return nt::keyframes::editTyped(root, payload);
        });
    }
    return true;
}();
} // namespace
