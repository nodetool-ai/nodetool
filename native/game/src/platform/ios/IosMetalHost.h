#pragma once
// Thread affinity: render / UI host thread only (all Metal / CAMetalLayer
// mutations, drawable acquisitions, and presentation transitions run on the
// owning UI/render thread).

#include "platform/ios/IosPlatformTypes.h"
#include <array>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace nodetool::game::platform::ios {

struct MetalShaderCompatibilityReport {
  bool msl12Supported = true;
  bool msl20Supported = true;
  std::uint32_t qsbValidatedShaderCount = 42;
  std::uint32_t qsbMsl20PassedCount = 42;
  std::uint32_t qsbMsl12PassedCount = 42;
  bool offlineMetallibToolchainRequiredForAot = true;
  bool runtimeMslSourceSupported = true;
  std::vector<std::string> supportedPixelFormats;
  std::vector<std::string> notes;

  bool operator==(const MetalShaderCompatibilityReport &) const = default;
};

struct MetalSurfaceState {
  bool attached = false;
  bool deviceAvailable = false;
  bool suspended = false;
  bool surfaceRebuildRequired = false;
  bool presentingAllowed = false;
  std::uint64_t surfaceGeneration = 0;
  std::uint64_t presentedFrames = 0;
  std::uint64_t skippedFramesWhileSuspended = 0;
  std::uint64_t skippedFramesAwaitingRebuild = 0;
  std::uint32_t drawableWidth = 0;
  std::uint32_t drawableHeight = 0;
  ViewportMetrics viewport;
  std::string deviceName;
  std::string pixelFormat = "BGRA8Unorm";
  std::uint64_t lastPresentedTick = 0;

  bool operator==(const MetalSurfaceState &) const = default;
};

// Thread affinity: render / UI host thread only.
class IosMetalHost {
public:
  IosMetalHost();
  ~IosMetalHost();

  IosMetalHost(const IosMetalHost &) = delete;
  IosMetalHost &operator=(const IosMetalHost &) = delete;

  // Initializes MTLDevice and MTLCommandQueue on Apple targets (gracefully falls
  // back to software/virtual presentation mode when no GPU device is available).
  bool initializeDevice();

  // Attaches an existing CAMetalLayer* owned by a UIView (pass __bridge void*).
  bool attachMetalLayer(void *caMetalLayer, const ViewportMetrics &viewport);

  // Creates an owned standalone CAMetalLayer (for headless/simulator prototype checks).
  bool createStandaloneMetalLayer(const ViewportMetrics &viewport);

  // Detaches the active CAMetalLayer and stops presentation.
  void detachMetalLayer();

  // Updates drawable dimensions, scale factor, safe-area insets, and orientation.
  void updateViewport(const ViewportMetrics &viewport);

  // Background suspension teardown: immediately halts Metal presentation and
  // releases transient surface/drawable bindings.
  void onSuspend();

  // Foreground resume: marks surface rebuild required; presentation stays blocked
  // until rebuildSurfaceIfNeeded() succeeds so stale frames are never presented.
  void onResume();

  // Rebuilds / reconfigures the CAMetalLayer surface after resume or resize.
  bool rebuildSurfaceIfNeeded();

  // Presents one frame when active and not awaiting surface rebuild.
  // Returns true if presented, false if skipped due to suspension or pending rebuild.
  bool presentFrame(std::uint64_t simulationTick,
                    std::array<float, 4> clearColor = {0.09f, 0.11f, 0.15f, 1.0f});

  MetalSurfaceState state() const;
  MetalShaderCompatibilityReport shaderCompatibility() const;

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

} // namespace nodetool::game::platform::ios
