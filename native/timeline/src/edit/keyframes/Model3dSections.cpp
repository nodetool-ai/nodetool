#include "app/PanelRegistry.h"
#include "edit/inspectorsections/InspectorSectionRegistry.h"

namespace {
const bool registered = [] {
    nt::inspector::registerInspectorSection(
        QStringLiteral("model3d"),
        QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/Timeline/qml/Inspector/Model3dStyleSection.qml")), 7,
        QStringLiteral("3D Model"));
    nt::app::registerPanel({
        QStringLiteral("preview"),
        QStringLiteral("model3dCamera"),
        QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/Timeline/qml/preview/Model3dCameraOverlay.qml")),
        15,
        QStringLiteral("3D Camera"),
    });
    return true;
}();
}  // namespace
