#include "app/EditRegistry.h"
#include "edit/registry/TargetingEditAdapter.h"

namespace {
const bool drop = nt::app::overrideEdit("resolveDropAction", [](const nt::schema::Root& root, const QJsonObject& p) {
    return nt::edit::registry::applyTargetingEditTyped("resolveDropAction", root, p);
});
const bool range = nt::app::registerEdit("removeRange", [](const nt::schema::Root& root, const QJsonObject& p) {
    return nt::edit::registry::applyTargetingEditTyped("removeRange", root, p);
});
} // namespace
