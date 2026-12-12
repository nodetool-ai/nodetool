#include "render/RenderProfile.h"
#include <algorithm>
#include <cmath>

namespace nodetool::game {
namespace {

constexpr std::size_t kMiB = 1024ULL * 1024ULL;
constexpr std::size_t kMinMeshBudgetBytes = 1ULL * kMiB;
constexpr std::size_t kMaxMeshBudgetBytes = 512ULL * kMiB;
constexpr std::size_t kMinDynamicMeshBudgetBytes = 256ULL * 1024ULL;
constexpr std::size_t kMinDynamicMeshEntries = 8;
constexpr std::size_t kMaxDynamicMeshEntries = 1024;
constexpr std::size_t kMinTextureBudgetBytes = 2ULL * kMiB;
constexpr std::size_t kMaxTextureBudgetBytes = 1024ULL * kMiB;
constexpr std::size_t kMinTexturePixelBudget = 256ULL * 1024ULL;
constexpr std::size_t kMaxTexturePixelBudget = 256ULL * 1024ULL * 1024ULL;
constexpr std::size_t kMinPostFxTargetBudgetBytes = 4ULL * kMiB;
constexpr std::size_t kMaxPostFxTargetBudgetBytes = 512ULL * kMiB;

int clampShadowMapSize(int requested) noexcept {
  if (requested <= 512) {
    return 512;
  }
  if (requested <= 1024) {
    return 1024;
  }
  return 2048;
}

float clampFiniteFloat(float value, float minVal, float maxVal, float fallback) noexcept {
  if (!std::isfinite(value)) {
    return std::clamp(fallback, minVal, maxVal);
  }
  return std::clamp(value, minVal, maxVal);
}

double clampFiniteDouble(double value, double minVal, double maxVal, double fallback) noexcept {
  if (!std::isfinite(value)) {
    return std::clamp(fallback, minVal, maxVal);
  }
  return std::clamp(value, minVal, maxVal);
}

} // namespace

RenderProfile makeRenderProfile(RenderProfilePreset preset) noexcept {
  RenderProfile profile;
  profile.preset = preset;
  switch (preset) {
  case RenderProfilePreset::DesktopHigh:
    profile.shadowsEnabled = true;
    profile.maxShadowMapSize = 2048;
    profile.maxShadowCascades = 4;
    profile.localPointShadowsEnabled = true;
    profile.postProcessingEnabled = true;
    profile.bloomEnabled = true;
    profile.smaaEnabled = true;
    profile.vignetteEnabled = true;
    profile.gtaoAllowed = true;
    profile.gtaoResolutionScale = 1.0F;
    profile.resolutionScale = 1.0F;
    profile.minResolutionScale = 0.5F;
    profile.maxResolutionScale = 1.0F;
    profile.dynamicResolutionEnabled = false;
    profile.targetFrameTimeMs = 16.67;
    profile.maxMeshBytes = 128ULL * kMiB;
    profile.maxDynamicMeshBytes = 32ULL * kMiB;
    profile.maxDynamicMeshEntries = 256;
    profile.maxTextureBytes = 256ULL * kMiB;
    profile.maxTexturePixels = 64ULL * 1024ULL * 1024ULL;
    profile.maxPostFxTargetBytes = 512ULL * kMiB;
    break;

  case RenderProfilePreset::DesktopMedium:
    profile.shadowsEnabled = true;
    profile.maxShadowMapSize = 1024;
    profile.maxShadowCascades = 2;
    profile.localPointShadowsEnabled = true;
    profile.postProcessingEnabled = true;
    profile.bloomEnabled = true;
    profile.smaaEnabled = true;
    profile.vignetteEnabled = true;
    profile.gtaoAllowed = true;
    profile.gtaoResolutionScale = 0.5F;
    profile.resolutionScale = 1.0F;
    profile.minResolutionScale = 0.70F;
    profile.maxResolutionScale = 1.0F;
    profile.dynamicResolutionEnabled = true;
    profile.targetFrameTimeMs = 16.67;
    profile.maxMeshBytes = 96ULL * kMiB;
    profile.maxDynamicMeshBytes = 24ULL * kMiB;
    profile.maxDynamicMeshEntries = 192;
    profile.maxTextureBytes = 192ULL * kMiB;
    profile.maxTexturePixels = 48ULL * 1024ULL * 1024ULL;
    profile.maxPostFxTargetBytes = 256ULL * kMiB;
    break;

  case RenderProfilePreset::MobileBaseline:
    profile.shadowsEnabled = true;
    profile.maxShadowMapSize = 512;
    profile.maxShadowCascades = 2;
    profile.localPointShadowsEnabled = false;
    profile.postProcessingEnabled = true;
    profile.bloomEnabled = false;
    profile.smaaEnabled = true;
    profile.vignetteEnabled = true;
    profile.gtaoAllowed = false;
    profile.gtaoResolutionScale = 0.5F;
    profile.resolutionScale = 0.85F;
    profile.minResolutionScale = 0.60F;
    profile.maxResolutionScale = 1.0F;
    profile.dynamicResolutionEnabled = true;
    profile.targetFrameTimeMs = 33.33;
    profile.maxMeshBytes = 64ULL * kMiB;
    profile.maxDynamicMeshBytes = 16ULL * kMiB;
    profile.maxDynamicMeshEntries = 128;
    profile.maxTextureBytes = 96ULL * kMiB;
    profile.maxTexturePixels = 24ULL * 1024ULL * 1024ULL;
    profile.maxPostFxTargetBytes = 128ULL * kMiB;
    break;

  case RenderProfilePreset::MobileLow:
    profile.shadowsEnabled = false;
    profile.maxShadowMapSize = 512;
    profile.maxShadowCascades = 1;
    profile.localPointShadowsEnabled = false;
    profile.postProcessingEnabled = false;
    profile.bloomEnabled = false;
    profile.smaaEnabled = false;
    profile.vignetteEnabled = false;
    profile.gtaoAllowed = false;
    profile.gtaoResolutionScale = 0.5F;
    profile.resolutionScale = 0.65F;
    profile.minResolutionScale = 0.50F;
    profile.maxResolutionScale = 0.85F;
    profile.dynamicResolutionEnabled = true;
    profile.targetFrameTimeMs = 33.33;
    profile.maxMeshBytes = 32ULL * kMiB;
    profile.maxDynamicMeshBytes = 8ULL * kMiB;
    profile.maxDynamicMeshEntries = 64;
    profile.maxTextureBytes = 48ULL * kMiB;
    profile.maxTexturePixels = 12ULL * 1024ULL * 1024ULL;
    profile.maxPostFxTargetBytes = 64ULL * kMiB;
    break;
  }
  return profile;
}

RenderProfile sanitizeRenderProfile(RenderProfile profile) noexcept {
  profile.maxShadowMapSize = clampShadowMapSize(profile.maxShadowMapSize);
  profile.maxShadowCascades = std::clamp(profile.maxShadowCascades, RenderProfile::kMinShadowCascades,
                                         RenderProfile::kMaxShadowCascades);
  profile.gtaoResolutionScale = clampFiniteFloat(profile.gtaoResolutionScale, 0.5F, 1.0F, 1.0F);
  profile.minResolutionScale =
      clampFiniteFloat(profile.minResolutionScale, RenderProfile::kMinAllowedResolutionScale,
                       RenderProfile::kMaxAllowedResolutionScale, 0.5F);
  profile.maxResolutionScale =
      clampFiniteFloat(profile.maxResolutionScale, profile.minResolutionScale,
                       RenderProfile::kMaxAllowedResolutionScale, 1.0F);
  profile.resolutionScale = clampFiniteFloat(profile.resolutionScale, profile.minResolutionScale,
                                             profile.maxResolutionScale, 1.0F);
  profile.targetFrameTimeMs = clampFiniteDouble(profile.targetFrameTimeMs, 4.0, 100.0, 16.67);
  profile.maxMeshBytes =
      std::clamp(profile.maxMeshBytes, kMinMeshBudgetBytes, kMaxMeshBudgetBytes);
  profile.maxDynamicMeshBytes =
      std::clamp(profile.maxDynamicMeshBytes, kMinDynamicMeshBudgetBytes, profile.maxMeshBytes);
  profile.maxDynamicMeshEntries =
      std::clamp(profile.maxDynamicMeshEntries, kMinDynamicMeshEntries, kMaxDynamicMeshEntries);
  profile.maxTextureBytes =
      std::clamp(profile.maxTextureBytes, kMinTextureBudgetBytes, kMaxTextureBudgetBytes);
  profile.maxTexturePixels =
      std::clamp(profile.maxTexturePixels, kMinTexturePixelBudget, kMaxTexturePixelBudget);
  profile.maxPostFxTargetBytes = std::clamp(profile.maxPostFxTargetBytes,
                                            kMinPostFxTargetBudgetBytes,
                                            kMaxPostFxTargetBudgetBytes);
  if (!profile.postProcessingEnabled) {
    profile.bloomEnabled = false;
    profile.smaaEnabled = false;
    profile.vignetteEnabled = false;
  }
  return profile;
}

std::string_view renderProfilePresetName(RenderProfilePreset preset) noexcept {
  switch (preset) {
  case RenderProfilePreset::DesktopHigh:
    return "desktop-high";
  case RenderProfilePreset::DesktopMedium:
    return "desktop-medium";
  case RenderProfilePreset::MobileBaseline:
    return "mobile-baseline";
  case RenderProfilePreset::MobileLow:
    return "mobile-low";
  }
  return "desktop-high";
}

std::optional<RenderProfilePreset> parseRenderProfilePreset(std::string_view name) noexcept {
  if (name == "desktop-high" || name == "DesktopHigh" || name == "high") {
    return RenderProfilePreset::DesktopHigh;
  }
  if (name == "desktop-medium" || name == "DesktopMedium" || name == "medium") {
    return RenderProfilePreset::DesktopMedium;
  }
  if (name == "mobile-baseline" || name == "MobileBaseline" || name == "mobile") {
    return RenderProfilePreset::MobileBaseline;
  }
  if (name == "mobile-low" || name == "MobileLow" || name == "low") {
    return RenderProfilePreset::MobileLow;
  }
  return std::nullopt;
}

QSize computeScaledRenderSize(QSize outputSize, float scale) noexcept {
  if (!outputSize.isValid() || outputSize.width() <= 0 || outputSize.height() <= 0) {
    return outputSize;
  }
  const float clamped = clampFiniteFloat(scale, RenderProfile::kMinAllowedResolutionScale,
                                         RenderProfile::kMaxAllowedResolutionScale, 1.0F);
  if (clamped >= 0.999F) {
    return outputSize;
  }
  const int scaledW = std::clamp(static_cast<int>(std::lround(double(outputSize.width()) * clamped)),
                                 1, outputSize.width());
  const int scaledH =
      std::clamp(static_cast<int>(std::lround(double(outputSize.height()) * clamped)), 1,
                 outputSize.height());
  return {scaledW, scaledH};
}

schema::NativeGameEnvironment3D
applyRenderProfileToEnvironment(const schema::NativeGameEnvironment3D &authored,
                                const RenderProfile &rawProfile) {
  const RenderProfile profile = sanitizeRenderProfile(rawProfile);
  schema::NativeGameEnvironment3D effective = authored;

  if (!effective.omittedFields_.test(2)) {
    if (!profile.shadowsEnabled) {
      effective.shadows.enabled = false;
    } else if (effective.shadows.enabled) {
      int authoredMapSize = 1024;
      if (!effective.shadows.omittedFields_.test(1)) {
        if (const auto *ms = std::get_if<int64_t>(&effective.shadows.mapSize); ms && *ms > 0) {
          authoredMapSize = static_cast<int>(*ms);
        }
      }
      const int effectiveMapSize =
          clampShadowMapSize(std::min(authoredMapSize, profile.maxShadowMapSize));
      effective.shadows.mapSize = static_cast<int64_t>(effectiveMapSize);
      effective.shadows.omittedFields_.reset(1);

      if (effective.shadows.cascades.has_value()) {
        int authoredCascades = 1;
        if (!effective.shadows.cascades->omittedFields_.test(0)) {
          authoredCascades = static_cast<int>(effective.shadows.cascades->count);
        }
        const int clampedCascades = std::clamp(authoredCascades, 1, profile.maxShadowCascades);
        effective.shadows.cascades->count = static_cast<int64_t>(clampedCascades);
        effective.shadows.cascades->omittedFields_.reset(0);
      }
    }
  }

  if (!effective.omittedFields_.test(3)) {
    if (!profile.postProcessingEnabled || !profile.smaaEnabled) {
      effective.postProcessing.bloom.reset();
      effective.postProcessing.vignette.reset();
    } else {
      if (!profile.bloomEnabled) {
        effective.postProcessing.bloom.reset();
      }
      if (!profile.vignetteEnabled) {
        effective.postProcessing.vignette.reset();
      }
    }
  }

  return effective;
}

DynamicResolutionController::DynamicResolutionController() noexcept
    : DynamicResolutionController(makeRenderProfile(RenderProfilePreset::DesktopHigh)) {}

DynamicResolutionController::DynamicResolutionController(const RenderProfile &profile) noexcept {
  configure(profile);
}

float DynamicResolutionController::quantizeScale(float raw, float minScale,
                                                 float maxScale) noexcept {
  const float clamped = clampFiniteFloat(raw, minScale, maxScale, maxScale);
  const float quantized = std::round(clamped * 20.0F) / 20.0F;
  return std::clamp(quantized, minScale, maxScale);
}

void DynamicResolutionController::configure(const RenderProfile &profile) noexcept {
  profile_ = sanitizeRenderProfile(profile);
  currentScale_ =
      quantizeScale(profile_.resolutionScale, profile_.minResolutionScale, profile_.maxResolutionScale);
  smoothedFrameTimeMs_ = 0.0;
  hasSample_ = false;
  consecutiveOverBudget_ = 0;
  consecutiveUnderBudget_ = 0;
}

void DynamicResolutionController::reset() noexcept {
  currentScale_ =
      quantizeScale(profile_.resolutionScale, profile_.minResolutionScale, profile_.maxResolutionScale);
  smoothedFrameTimeMs_ = 0.0;
  hasSample_ = false;
  consecutiveOverBudget_ = 0;
  consecutiveUnderBudget_ = 0;
}

float DynamicResolutionController::observeFrameTimeMs(double frameTimeMs) noexcept {
  if (!std::isfinite(frameTimeMs) || frameTimeMs <= 0.0) {
    return currentScale_;
  }
  constexpr double kEmaAlpha = 0.25;
  if (!hasSample_) {
    smoothedFrameTimeMs_ = frameTimeMs;
    hasSample_ = true;
  } else {
    smoothedFrameTimeMs_ = kEmaAlpha * frameTimeMs + (1.0 - kEmaAlpha) * smoothedFrameTimeMs_;
  }

  if (!profile_.dynamicResolutionEnabled) {
    return currentScale_;
  }

  const double target = profile_.targetFrameTimeMs;
  const double highWatermark = target * 1.05;
  const double severeWatermark = target * 1.25;
  const double lowWatermark = target * 0.80;

  float nextScale = currentScale_;
  if (smoothedFrameTimeMs_ > highWatermark || frameTimeMs > severeWatermark) {
    ++consecutiveOverBudget_;
    consecutiveUnderBudget_ = 0;
    if (consecutiveOverBudget_ >= 2 || frameTimeMs > severeWatermark) {
      const double overshootRatio = std::max(smoothedFrameTimeMs_, frameTimeMs) / target;
      const float step = overshootRatio > 1.5 ? 0.15F : (overshootRatio > 1.25 ? 0.10F : 0.05F);
      nextScale = quantizeScale(currentScale_ - step, profile_.minResolutionScale,
                                profile_.maxResolutionScale);
      consecutiveOverBudget_ = 0;
    }
  } else if (smoothedFrameTimeMs_ < lowWatermark) {
    ++consecutiveUnderBudget_;
    consecutiveOverBudget_ = 0;
    if (consecutiveUnderBudget_ >= 6) {
      nextScale = quantizeScale(currentScale_ + 0.05F, profile_.minResolutionScale,
                                profile_.maxResolutionScale);
      consecutiveUnderBudget_ = 0;
    }
  } else {
    consecutiveOverBudget_ = 0;
    consecutiveUnderBudget_ = 0;
  }

  if (std::abs(nextScale - currentScale_) >= 1e-4F) {
    currentScale_ = nextScale;
    ++scaleChangeCount_;
  }
  return currentScale_;
}

} // namespace nodetool::game
