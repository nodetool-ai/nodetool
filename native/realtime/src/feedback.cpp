#include "nodetool/realtime/feedback.h"

namespace nt::realtime {
void registerFeedbackModules(Registry& registry) {
    ModuleDefinition frameDelay;
    frameDelay.inputs.emplace("source", TextureInput{"linear", "premultiplied", std::nullopt, false});
    frameDelay.uniforms = 0;
    frameDelay.delayedInputs = true;
    frameDelay.outputAlpha = "premultiplied";
    frameDelay.floatOutput = true;
    registry.modules.insert_or_assign(FRAME_DELAY_MODULE, std::move(frameDelay));
}

bool isFeedbackModule(const Registry& registry, const std::string& module) noexcept {
    const auto found = registry.modules.find(module);
    return found != registry.modules.end() && found->second.delayedInputs;
}

bool isDelayedAudioKernel(const Registry& registry, const std::string& kernel) noexcept {
    const auto found = registry.kernels.find(kernel);
    return found != registry.kernels.end() && found->second.delayedInputs;
}

std::string feedbackBlitShader(unsigned width, unsigned height) {
    return std::string(R"(
@group(0) @binding(0) var source: texture_2d<f32>;
@vertex fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let x = f32((index << 1u) & 2u);
  let y = f32(index & 2u);
  return vec4f(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
}
@fragment fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let dims = textureDimensions(source);
  let uv = position.xy / vec2f()") + std::to_string(width) + "," + std::to_string(height) + R"();
  let pixel = min(vec2u(uv * vec2f(dims)), dims - vec2u(1));
  return textureLoad(source, vec2i(pixel), 0);
}
)";
}
}
