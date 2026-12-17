#pragma once
// Thread affinity: pure value types and deterministic helpers (safe to read/copy
// on any thread; DynamicResolutionController is render-thread-only per instance).
// Strictly JSON-free.

#include "NativeGameTypes.h"
#include <QSize>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string_view>

namespace nodetool::game {

enum class RenderProfilePreset : std::uint8_t {
  DesktopHigh = 0,
  DesktopMedium = 1,
  MobileBaseline = 2,
  MobileLow = 3,
};

struct RenderProfile {
  static constexpr float kMinAllowedResolutionScale = 0.50F;
  static constexpr float kMaxAllowedResolutionScale = 1.00F;
  static constexpr int kMinShadowMapSize = 512;
  static constexpr int kMaxShadowMapSize = 2048;
  static constexpr int kMinShadowCascades = 1;
  static constexpr int kMaxShadowCascades = 4;

  RenderProfilePreset preset = RenderProfilePreset::DesktopHigh;

  // Shadow quality settings.
  bool shadowsEnabled = true;
  int maxShadowMapSize = 2048;
  int maxShadowCascades = 4;
  bool localPointShadowsEnabled = true;

  // Post-processing quality settings.
  bool postProcessingEnabled = true;
  bool bloomEnabled = true;
  bool smaaEnabled = true;
  bool vignetteEnabled = true;
  bool gtaoAllowed = true;
  float gtaoResolutionScale = 1.0F;

  // Dynamic resolution scaling settings ([0.5..1.0]).
  float resolutionScale = 1.0F;
  float minResolutionScale = 0.5F;
  float maxResolutionScale = 1.0F;
  bool dynamicResolutionEnabled = false;
  double targetFrameTimeMs = 16.67;

  // GPU resource / memory budget ceilings.
  std::size_t maxMeshBytes = 128ULL * 1024ULL * 1024ULL;
  std::size_t maxDynamicMeshBytes = 32ULL * 1024ULL * 1024ULL;
  std::size_t maxDynamicMeshEntries = 256;
  std::size_t maxTextureBytes = 256ULL * 1024ULL * 1024ULL;
  std::size_t maxTexturePixels = 64ULL * 1024ULL * 1024ULL;
  std::size_t maxPostFxTargetBytes = 512ULL * 1024ULL * 1024ULL;

  bool operator==(const RenderProfile &) const = default;
};

[[nodiscard]] RenderProfile makeRenderProfile(RenderProfilePreset preset) noexcept;
[[nodiscard]] RenderProfile sanitizeRenderProfile(RenderProfile profile) noexcept;
[[nodiscard]] std::string_view renderProfilePresetName(RenderProfilePreset preset) noexcept;
[[nodiscard]] std::optional<RenderProfilePreset>
parseRenderProfilePreset(std::string_view name) noexcept;

// Computes internal 3D render target dimensions from display output size and
// scale factor clamped to [0.5, 1.0]. Never returns dimensions larger than
// outputSize or smaller than 1x1 (for valid outputSize).
[[nodiscard]] QSize computeScaledRenderSize(QSize outputSize, float scale) noexcept;

// Produces an effective environment configuration constrained by profile shadow
// and post-processing caps without mutating the authored game document.
[[nodiscard]] schema::NativeGameEnvironment3D
applyRenderProfileToEnvironment(const schema::NativeGameEnvironment3D &authored,
                                const RenderProfile &profile);

// Thread affinity: Qt RHI render thread only.
// Hysteretic dynamic resolution controller driven by measured GPU/frame time
// against the active RenderProfile's target frame budget.
class DynamicResolutionController {
public:
  DynamicResolutionController() noexcept;
  explicit DynamicResolutionController(const RenderProfile &profile) noexcept;

  void configure(const RenderProfile &profile) noexcept;
  void reset() noexcept;

  // Records a completed frame duration in milliseconds and returns the updated
  // quantized resolution scale factor in [minResolutionScale, maxResolutionScale].
  float observeFrameTimeMs(double frameTimeMs) noexcept;

  [[nodiscard]] float currentScale() const noexcept { return currentScale_; }
  [[nodiscard]] double smoothedFrameTimeMs() const noexcept { return smoothedFrameTimeMs_; }
  [[nodiscard]] std::uint64_t scaleChangeCount() const noexcept { return scaleChangeCount_; }
  [[nodiscard]] const RenderProfile &profile() const noexcept { return profile_; }

private:
  static float quantizeScale(float raw, float minScale, float maxScale) noexcept;

  RenderProfile profile_;
  float currentScale_ = 1.0F;
  double smoothedFrameTimeMs_ = 0.0;
  bool hasSample_ = false;
  int consecutiveOverBudget_ = 0;
  int consecutiveUnderBudget_ = 0;
  std::uint64_t scaleChangeCount_ = 0;
};

} // namespace nodetool::game
