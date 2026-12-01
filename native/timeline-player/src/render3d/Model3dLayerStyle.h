#pragma once

// Typed 3D layer style attached to ActiveLayer::model3d during scene evaluation.
// Reads strictly from generated schema::ClipModel3DStyle fields (zero raw JSON).

#include "model/generated/TimelineSchema.h"
#include "preview/SceneEval.h"
#include "render3d/CameraMath.h"

#include <array>
#include <memory>
#include <string>

namespace nt::render3d {

enum class Model3dRenderPass {
    Beauty,
    Clay,
    Depth,
    Normal,
};

inline bool operator==(const ResolvedCamera3d& a, const ResolvedCamera3d& b) noexcept {
    return a.mode == b.mode &&
           a.azimuthDeg == b.azimuthDeg &&
           a.elevationDeg == b.elevationDeg &&
           a.fovDeg == b.fovDeg &&
           a.zoom == b.zoom &&
           a.targetOffset == b.targetOffset &&
           a.sceneCameraName == b.sceneCameraName &&
           a.position == b.position &&
           a.target == b.target &&
           a.rollDeg == b.rollDeg;
}

// Immutable value type attached to ActiveLayer::model3d; thread-safe for concurrent reads.
struct Model3dLayerStyle {
    ResolvedCamera3d camera{};
    std::string animationClipName;
    bool animationLoop = true;
    float animationSpeed = 1.0f;
    schema::ClipModel3DStyleLighting lighting = schema::ClipModel3DStyleLighting::Studio;
    float lightIntensity = 1.0f;
    bool backgroundTransparent = true;
    std::array<float, 3> backgroundColor{0.0f, 0.0f, 0.0f};  // sRGB 0..1
    Model3dRenderPass pass = Model3dRenderPass::Beauty;
    std::string mediaPath;
    std::string assetId;

    bool operator==(const Model3dLayerStyle&) const = default;
};

// Parse a CSS background color string into sRGB floats in [0, 1].
// Returns false and leaves `out` unchanged if the string cannot be parsed.
bool parseModel3dBackgroundColor(const QString& cssColor, std::array<float, 3>& out) noexcept;

// Resolve a typed schema::ClipModel3DStyle + sampled clip animations into Model3dLayerStyle.
Model3dLayerStyle resolveModel3dLayerStyle(const schema::ClipModel3DStyle& style,
                                           const scene::AnimationSample& sample,
                                           const std::string& mediaPath = {},
                                           const std::string& assetId = {});

// Scene LayerDecorator callback: attaches Model3dLayerStyle to `layer.model3d` for model3d clips.
void decorateModel3dLayer(ActiveLayer& layer, const Clip& clip, double timeMs);

// Extract the decorated Model3dLayerStyle from an ActiveLayer, or nullptr if absent/wrong kind.
// Shared immutable payload: owned jointly by ActiveLayer copies and callers.
std::shared_ptr<const Model3dLayerStyle> model3dLayerStyle(const ActiveLayer& layer);

}  // namespace nt::render3d
