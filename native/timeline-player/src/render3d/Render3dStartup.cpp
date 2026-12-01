// The startup registrar of the render3d hooks, built as the object library
// nodetool_timeline_render3d_registrar. Its object links into every executable
// that links that library and registers the model3d hooks for the process lifetime.
#include "render3d/Render3dRegistrations.h"

#include <QCoreApplication>

namespace {
void registerRender3dAtStartup() { nt::render3d::registerRender3dHooks().keepForProcess(); }
Q_COREAPP_STARTUP_FUNCTION(registerRender3dAtStartup)
}  // namespace
