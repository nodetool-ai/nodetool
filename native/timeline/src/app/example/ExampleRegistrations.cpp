#include "app/CliModes.h"
#include "app/EditRegistry.h"
#include "app/PanelRegistry.h"
#include "app/MenuRegistry.h"

namespace {
const bool cli = nt::app::registerCliMode({"--seam-example", [](int, char**) { return 37; }});
const bool edit = nt::app::registerEdit("example.rename", [](const nt::schema::Root& root, const QJsonObject& payload) {
    const QString name = payload.value(u"name").toString();
    if (!root || (root->has(nt::schema::Document::Field::Name) && root->name() == name)) { return nt::app::EditResult{}; }
    return nt::app::EditResult{std::make_shared<const nt::schema::Document>(root->withName(name)), {}};
});
const bool panel = nt::app::registerPanel({"left", "example", QUrl("qrc:/example/ExamplePanel.qml"), 1, "Example"});
const bool menu = nt::app::registerMenuItem({"clip", "example.rename", "Example", "Ctrl+E",
    [](const QVariantMap& context) { return context.value("editable").toBool(); }});
}
