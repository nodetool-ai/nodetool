#pragma once
#include "plan.h"
#include <string>

namespace nt::realtime {
// Canonical built-in feedback identifiers (RT-F37, sections 5.3, 9.4, 9.5, 11.3).
inline constexpr const char* FRAME_DELAY_MODULE = "feedback.frameDelay@1";
inline constexpr const char* BLOCK_DELAY_KERNEL = "block-delay";

// Prepare thread only. Registers built-in delayed-input render feedback modules
// (FrameDelay) into the plan registry without mutating existing custom entries.
void registerFeedbackModules(Registry& registry);

// Prepare thread only. Returns true when `module` is declared with delayedInputs.
bool isFeedbackModule(const Registry& registry, const std::string& module) noexcept;

// Prepare thread only. Returns true when `kernel` is declared with delayedInputs.
bool isDelayedAudioKernel(const Registry& registry, const std::string& kernel) noexcept;

// Prepare thread only. Returns a WGSL fullscreen blit shader that copies one
// 2D texture into a feedback pair's write target (supports rgba8unorm and
// rgba16float inputs/outputs without requiring float32-filterable).
std::string feedbackBlitShader(unsigned width, unsigned height);
}
