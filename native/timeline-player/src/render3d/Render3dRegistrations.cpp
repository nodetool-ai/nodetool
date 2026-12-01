#include "render3d/Render3dRegistrations.h"

#include "preview/layers/LayerRegistry.h"
#include "preview/layers/SceneHooks.h"
#include "render3d/Model3dLayerStyle.h"
#include "render3d/Model3dSource.h"

#include <memory>

namespace nt::render3d {

HookRegistrations registerRender3dHooks() {
    HookRegistrations hooks;
    const auto decoratorToken = registerLayerDecorator(decorateModel3dLayer);
    hooks.add([decoratorToken] { unregisterSceneHook(decoratorToken); });

    const auto sourceToken = registerLayerSource("model3d", [](const ActiveLayer& layer) {
        return std::make_unique<Model3dSource>(layer);
    });
    hooks.add([sourceToken] { unregisterLayerSource(sourceToken); });
    return hooks;
}

QStringList missingRender3dHooks() {
    QStringList missing;
    if (!registeredLayerSourceFactory("model3d").factory) {
        missing.append(QStringLiteral("layer-source:model3d"));
    }
    return missing;
}

}  // namespace nt::render3d
