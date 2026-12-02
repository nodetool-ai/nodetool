#pragma once

#include "preview/StandardHooks.h"

namespace nt::render3d {

// Registers the model3d layer decorator and the "model3d" LayerSource factory.
// UI thread only.
[[nodiscard]] HookRegistrations registerRender3dHooks();

// The render3d hooks the registries do not hold. UI thread only.
QStringList missingRender3dHooks();

}  // namespace nt::render3d
