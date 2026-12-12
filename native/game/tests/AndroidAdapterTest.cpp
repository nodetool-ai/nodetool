#include "core/Error.h"
#include "platform/android/AndroidAudioAdapter.h"
#include "platform/android/AndroidGraphicsHost.h"
#include "platform/android/AndroidInputAdapter.h"
#include "platform/android/AndroidPlatformAdapter.h"

#include <atomic>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <filesystem>
#include <iostream>
#include <limits>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

using namespace nodetool::game;
using namespace nodetool::game::platform::android;

namespace {

void require(bool condition, const char *message) {
  if (!condition) {
    throw std::runtime_error(std::string("AndroidAdapterTest failed: ") + message);
  }
}

bool approx(double a, double b, double eps = 1e-4) { return std::abs(a - b) <= eps; }

bool hasAction(const TickInput &input, const char *name) {
  const auto it = input.actions.find(name);
  return it != input.actions.end() && it->second;
}

// --- Test doubles for RAII verification ---

struct TrackingWindowToken {
  std::atomic<int> *releaseCount = nullptr;
  std::vector<std::string> *eventLog = nullptr;
};

void releaseTrackingWindow(void *raw) noexcept {
  if (raw != nullptr) {
    auto *token = static_cast<TrackingWindowToken *>(raw);
    if (token->releaseCount != nullptr) {
      token->releaseCount->fetch_add(1);
    }
    if (token->eventLog != nullptr) {
      token->eventLog->push_back("window_released");
    }
  }
}

// Thread affinity: owned and accessed under AndroidAudioAdapter::mutex_.
class TrackingAudioStream final : public IAudioOutputStream {
public:
  TrackingAudioStream(std::atomic<int> &liveStreams, std::atomic<float> &lastGain)
      : liveStreams_(liveStreams), lastGain_(lastGain) {
    liveStreams_.fetch_add(1);
  }
  ~TrackingAudioStream() override { liveStreams_.fetch_sub(1); }

  void setGain(float linearGain) noexcept override { lastGain_.store(linearGain); }
  bool isRunning() const noexcept override { return true; }

private:
  std::atomic<int> &liveStreams_;
  std::atomic<float> &lastGain_;
};

// Thread affinity: owned and accessed under AndroidGraphicsHost::mutex_.
class TrackingSurfaceResource final : public IGraphicsSurfaceResource {
public:
  TrackingSurfaceResource(GraphicsBackend backend, std::atomic<int> &liveSurfaces,
                          std::vector<std::string> &eventLog,
                          std::atomic<bool> &injectOutOfDate)
      : backend_(backend), liveSurfaces_(liveSurfaces), eventLog_(eventLog),
        injectOutOfDate_(injectOutOfDate) {
    liveSurfaces_.fetch_add(1);
    eventLog_.push_back("surface_created");
  }
  ~TrackingSurfaceResource() override {
    liveSurfaces_.fetch_sub(1);
    eventLog_.push_back("surface_destroyed");
  }

  GraphicsBackend backend() const noexcept override { return backend_; }

  SurfacePresentStatus present(std::uint64_t frameTick, std::uint64_t surfaceGeneration,
                               const SurfaceDescriptor &descriptor) override {
    (void)frameTick;
    (void)surfaceGeneration;
    (void)descriptor;
    if (injectOutOfDate_.exchange(false)) {
      return SurfacePresentStatus::OutOfDate;
    }
    return SurfacePresentStatus::Ok;
  }

private:
  GraphicsBackend backend_;
  std::atomic<int> &liveSurfaces_;
  std::vector<std::string> &eventLog_;
  std::atomic<bool> &injectOutOfDate_;
};

// --- 1. AndroidInputAdapter tests ---

void testMultiTouchSimultaneousAndActionCancel() {
  AndroidInputAdapter input;
  ViewportLayout vp;
  vp.widthPx = 1000;
  vp.heightPx = 500;
  vp.safeArea.left = 50.0;
  vp.safeArea.right = 50.0;
  vp.safeArea.top = 20.0;
  vp.safeArea.bottom = 20.0;
  input.setViewport(vp);

  // Pointer 10: left movement stick
  input.onTouchEvent(TouchAction::Down, 10, 200.0, 300.0);
  // Pointer 20: right camera drag
  input.onTouchEvent(TouchAction::PointerDown, 20, 650.0, 220.0);
  // Pointer 30: default jump button at normalized (0.88, 0.78) in safe area [50..950] x [20..480]
  const double jumpX = 50.0 + 0.88 * 900.0;
  const double jumpY = 20.0 + 0.78 * 460.0;
  input.onTouchEvent(TouchAction::PointerDown, 30, jumpX, jumpY);

  const auto snap = input.snapshot();
  require(snap.activeTouchPointers == 3, "Expected 3 simultaneous active touch pointers");
  require(snap.moveStickActive && snap.cameraDragActive, "Stick and camera drag must be active");

  // Drag stick forward-right and drag camera simultaneously.
  input.onTouchEvent(TouchAction::Move, 10, 260.0, 200.0);
  input.onTouchEvent(TouchAction::Move, 20, 680.0, 205.0);

  const TickInput tick1 = input.consumeTickInput(/*is2D=*/false);
  const auto *move3d = tick1.move ? std::get_if<Vec3>(&*tick1.move) : nullptr;
  require(move3d != nullptr, "Expected 3D movement vector");
  require((*move3d)[0] > 0.2, "Expected positive X (right) movement from left stick");
  require((*move3d)[2] < -0.5, "Expected negative Z (forward) movement from upward stick drag");
  require(tick1.jump && hasAction(tick1, "jump"), "Expected simultaneous jump button active");
  require(tick1.look.has_value() && approx(tick1.look->x, 30.0) && approx(tick1.look->y, -15.0),
          "Expected exact one-shot camera drag delta");

  // Second tick without new drag must NOT repeat look impulse, while held stick/jump remain active.
  const TickInput tick2 = input.consumeTickInput(/*is2D=*/false);
  require(!tick2.look.has_value(), "Look delta must be one-shot and never repeat");
  require(tick2.jump, "Held jump button should remain active until released or cancelled");

  // ACTION_CANCEL must immediately clear ALL held touches with zero stuck controls.
  input.onTouchEvent(TouchAction::Cancel, -1, 0.0, 0.0);
  const auto snapAfterCancel = input.snapshot();
  require(snapAfterCancel.activeTouchPointers == 0, "ACTION_CANCEL must clear all touch pointers");
  require(!snapAfterCancel.moveStickActive && !snapAfterCancel.cameraDragActive,
          "ACTION_CANCEL must deactivate stick and camera drag");

  const TickInput tick3 = input.consumeTickInput(/*is2D=*/false);
  const auto *moveAfterCancel = tick3.move ? std::get_if<Vec3>(&*tick3.move) : nullptr;
  require(moveAfterCancel != nullptr && approx((*moveAfterCancel)[0], 0.0) &&
              approx((*moveAfterCancel)[2], 0.0),
          "Movement must be zero after ACTION_CANCEL");
  require(!tick3.jump && !hasAction(tick3, "jump"), "Jump must not stick after ACTION_CANCEL");
  require(!tick3.look.has_value(), "Look delta must be empty after ACTION_CANCEL");

  // Regression (F2): Down + ACTION_CANCEL on a touch button before consumeTickInput
  // must NOT fire a phantom tap, while a non-touch key tap remains intact.
  input.onKeyEvent(keycode::kE, true);
  input.onKeyEvent(keycode::kE, false);
  input.onTouchEvent(TouchAction::Down, 40, jumpX, jumpY);
  input.onTouchEvent(TouchAction::Cancel, -1, 0.0, 0.0);
  const TickInput tickAfterCancelledTap = input.consumeTickInput(/*is2D=*/false);
  require(!tickAfterCancelledTap.jump && !hasAction(tickAfterCancelledTap, "jump"),
          "Cancelled touch button must not fire a phantom tap");
  require(hasAction(tickAfterCancelledTap, "interact"),
          "Touch ACTION_CANCEL must not wipe unrelated hardware key tap");
}

void testQuickTapAndGamepadAndKeyEvents() {
  AndroidInputAdapter input;
  ViewportLayout vp;
  vp.widthPx = 1000;
  vp.heightPx = 500;
  input.setViewport(vp);

  // Quick tap on interact button (Down + Up before tick consumption).
  const double interactX = 0.75 * 1000.0;
  const double interactY = 0.84 * 500.0;
  input.onTouchEvent(TouchAction::Down, 1, interactX, interactY);
  input.onTouchEvent(TouchAction::Up, 1, interactX, interactY);

  const TickInput tapTick = input.consumeTickInput(/*is2D=*/true);
  require(hasAction(tapTick, "interact"), "Quick tap between ticks must be captured");
  const TickInput nextTick = input.consumeTickInput(/*is2D=*/true);
  require(!hasAction(nextTick, "interact"), "Quick tap must not repeat on subsequent tick");

  // Gamepad axes + NaN sanitization + triggers.
  GamepadAxes axes;
  axes.leftX = 0.8;
  axes.leftY = -0.6; // up -> forward
  axes.rightX = 0.5;
  axes.rightY = std::numeric_limits<double>::quiet_NaN();
  axes.rightTrigger = 0.9;
  axes.leftTrigger = 0.8;
  input.onGamepadAxes(axes);
  input.onKeyEvent(keycode::kButtonA, true);

  const PlayerInputFrame pFrame = input.consumePlayerInputFrame(/*playerId=*/7, /*is2D=*/false);
  require(pFrame.playerId == 7 && pFrame.sequence == 1, "PlayerInputFrame metadata mismatch");
  require(pFrame.input.jump, "Gamepad Button A must map to jump");
  require(hasAction(pFrame.input, "fire") && hasAction(pFrame.input, "aim"),
          "Gamepad triggers must map to fire/aim");
  const auto *gpMove = pFrame.input.move ? std::get_if<Vec3>(&*pFrame.input.move) : nullptr;
  require(gpMove != nullptr && (*gpMove)[0] > 0.5 && (*gpMove)[2] < -0.3,
          "Gamepad left stick movement mismatch");
  require(pFrame.input.look.has_value() && pFrame.input.look->x > 0.0 &&
              approx(pFrame.input.look->y, 0.0),
          "Gamepad right stick should sanitize NaN Y to 0 while preserving X");

  // clearAll clears keys, gamepad, and touch together.
  input.clearAll();
  const PlayerInputFrame pFrame2 = input.consumePlayerInputFrame(7, false);
  require(pFrame2.sequence == 2, "Input sequence must advance monotonically");
  require(!pFrame2.input.jump && !hasAction(pFrame2.input, "fire") && !pFrame2.input.look.has_value(),
          "clearAll must clear every gamepad axis and held key");

  // Regression (A4-F35): onGamepadDisconnected clears gamepad axes, triggers, and held gamepad
  // buttons while preserving unrelated active touch pointers and keyboard keys.
  input.onTouchEvent(TouchAction::Down, 50, 200.0, 300.0);
  input.onTouchEvent(TouchAction::Move, 50, 200.0, 200.0); // forward touch stick
  input.onKeyEvent(keycode::kE, true);                     // keyboard interact
  input.onKeyEvent(keycode::kButtonA, true);               // gamepad jump
  GamepadAxes pad;
  pad.leftX = 0.9;
  pad.rightX = 0.6;
  pad.rightTrigger = 1.0;
  pad.leftTrigger = 1.0;
  input.onGamepadAxes(pad);

  input.onGamepadDisconnected();
  const TickInput afterDisconnect = input.consumeTickInput(/*is2D=*/false);
  require(!afterDisconnect.jump && !hasAction(afterDisconnect, "jump"),
          "Gamepad disconnect must release held gamepad jump button");
  require(!hasAction(afterDisconnect, "fire") && !hasAction(afterDisconnect, "aim"),
          "Gamepad disconnect must clear triggers");
  require(!afterDisconnect.look.has_value(),
          "Gamepad disconnect must clear right-stick look axes");
  const auto *touchPreserved =
      afterDisconnect.move ? std::get_if<Vec3>(&*afterDisconnect.move) : nullptr;
  require(touchPreserved != nullptr && approx((*touchPreserved)[0], 0.0) &&
              (*touchPreserved)[2] < -0.5,
          "Gamepad disconnect must clear gamepad X axis while preserving touch forward stick");
  require(hasAction(afterDisconnect, "interact"),
          "Gamepad disconnect must preserve unrelated keyboard keys");
  input.clearAll();

  // Regression (A4-F36): Camera-look touch-up must apply the final coordinate delta before
  // erasing the pointer, while TouchAction::Cancel continues to discard it.
  input.onTouchEvent(TouchAction::Down, 70, 600.0, 200.0);
  input.onTouchEvent(TouchAction::Move, 70, 620.0, 200.0);
  input.onTouchEvent(TouchAction::Up, 70, 660.0, 190.0);
  const TickInput finalLookTick = input.consumeTickInput(/*is2D=*/false);
  require(finalLookTick.look.has_value() && approx(finalLookTick.look->x, 60.0) &&
              approx(finalLookTick.look->y, -10.0),
          "Camera drag Up event must include final delta (60, -10)");

  // Direct flick (Down -> Up without intermediate Move).
  input.onTouchEvent(TouchAction::Down, 71, 600.0, 200.0);
  input.onTouchEvent(TouchAction::Up, 71, 640.0, 205.0);
  const TickInput flickTick = input.consumeTickInput(/*is2D=*/false);
  require(flickTick.look.has_value() && approx(flickTick.look->x, 40.0) &&
              approx(flickTick.look->y, 5.0),
          "Camera flick Down->Up must produce exact look delta");

  // Cancelled camera drag discards pending delta.
  input.onTouchEvent(TouchAction::Down, 72, 600.0, 200.0);
  input.onTouchEvent(TouchAction::Move, 72, 635.0, 200.0);
  input.onTouchEvent(TouchAction::Cancel, -1, 0.0, 0.0);
  const TickInput cancelledLookTick = input.consumeTickInput(/*is2D=*/false);
  require(!cancelledLookTick.look.has_value(),
          "Cancelled camera drag must discard pending look delta");
}

// --- 2. AndroidAudioAdapter tests ---

void testAudioFocusStateMachineAndNoDuplicateStreams() {
  std::atomic<int> liveStreams{0};
  std::atomic<float> lastGain{0.0f};
  int focusRequests = 0;
  int focusAbandons = 0;

  auto factory = [&](std::uint32_t) -> std::unique_ptr<IAudioOutputStream> {
    return std::make_unique<TrackingAudioStream>(liveStreams, lastGain);
  };
  auto focusCb = [&](bool request) -> bool {
    if (request) {
      ++focusRequests;
      return true;
    }
    ++focusAbandons;
    return true;
  };

  {
    AndroidAudioAdapter audio(48000, factory, focusCb);
    audio.setPlaybackWanted(true);
    audio.onResume();

    auto st = audio.state();
    require(st.streamOpen && st.activeStreamCount == 1 && liveStreams.load() == 1,
            "Resume with focus must open exactly one audio stream");
    require(approx(st.outputGain, 1.0f) && approx(lastGain.load(), 1.0f),
            "Full gain expected after AUDIOFOCUS_GAIN");

    // Repeated onResume & AUDIOFOCUS_GAIN must NEVER open a second stream.
    audio.onResume();
    audio.onAudioFocusChanged(AudioFocusChange::Gain);
    audio.onAudioFocusChanged(AudioFocusChange::Gain);
    st = audio.state();
    require(st.activeStreamCount == 1 && liveStreams.load() == 1 && st.totalStreamsOpened == 1,
            "Duplicate audio stream opened on repeated resume/focus gain");

    // Transient ducking lowers gain without recreating stream.
    audio.onAudioFocusChanged(AudioFocusChange::LossTransientCanDuck);
    st = audio.state();
    require(st.focusState == AudioFocusState::Ducked && st.activeStreamCount == 1 &&
                approx(st.outputGain, AndroidAudioAdapter::kDuckedGain),
            "AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK must duck without duplicating stream");

    // Transient loss closes stream cleanly.
    audio.onAudioFocusChanged(AudioFocusChange::LossTransient);
    st = audio.state();
    require(!st.streamOpen && st.activeStreamCount == 0 && liveStreams.load() == 0,
            "AUDIOFOCUS_LOSS_TRANSIENT must close active stream");

    // Regaining focus reopens single stream cleanly.
    audio.onAudioFocusChanged(AudioFocusChange::Gain);
    st = audio.state();
    require(st.streamOpen && st.activeStreamCount == 1 && liveStreams.load() == 1,
            "AUDIOFOCUS_GAIN after transient loss must reopen single stream");

    // Permanent loss closes stream and prevents auto-hijack on resume until explicit re-request.
    audio.onAudioFocusChanged(AudioFocusChange::Loss);
    st = audio.state();
    require(!st.streamOpen && st.focusState == AudioFocusState::LostPermanent &&
                liveStreams.load() == 0,
            "AUDIOFOCUS_LOSS must close stream permanently");
    audio.onSuspend();
    audio.onResume(true);
    st = audio.state();
    require(!st.streamOpen && liveStreams.load() == 0,
            "Resume after permanent AUDIOFOCUS_LOSS must not auto-hijack audio focus");

    // Explicit focus request restores single stream.
    require(audio.requestAudioFocus(), "Explicit audio focus request should succeed");
    require(audio.state().streamOpen && liveStreams.load() == 1,
            "Explicit audio focus request must reopen single stream");

    // Suspend releases audio focus and destroys stream.
    audio.onSuspend();
    st = audio.state();
    require(!st.streamOpen && st.activeStreamCount == 0 && liveStreams.load() == 0 &&
                st.focusState == AudioFocusState::Released,
            "Suspend must close audio stream and release focus");
    require(st.totalStreamsOpened == st.totalStreamsClosed,
            "Every opened audio stream must be closed on suspend");
  }

  require(liveStreams.load() == 0, "Audio stream leaked after AndroidAudioAdapter destruction");
  require(focusRequests >= 2 && focusAbandons >= 1, "Focus callbacks must be paired");

  // Regression (A4-F25): Denied audio focus on resume must not open a stream or mark focus Gained,
  // including when no native focus callback is registered (Kotlin manages focus externally).
  {
    AndroidPlatformAdapter host;
    host.audio().setPlaybackWanted(true);
    host.onStart();
    host.onResume(/*audioFocusGranted=*/false);
    auto st = host.audio().state();
    require(!st.streamOpen && st.activeStreamCount == 0 && st.focusState != AudioFocusState::Gained &&
                approx(st.outputGain, 0.0f),
            "onResume(false) must not treat denied audio focus as granted");

    // Re-asserting playbackWanted while foregrounded with denied focus must also stay closed.
    host.audio().setPlaybackWanted(true);
    st = host.audio().state();
    require(!st.streamOpen && st.activeStreamCount == 0 && st.focusState != AudioFocusState::Gained,
            "setPlaybackWanted(true) after onResume(false) must not self-grant audio focus");

    // Explicit platform AUDIOFOCUS_GAIN later opens exactly one stream cleanly.
    host.onAudioFocusChanged(AudioFocusChange::Gain);
    st = host.audio().state();
    require(st.streamOpen && st.activeStreamCount == 1 && st.focusState == AudioFocusState::Gained,
            "Explicit AUDIOFOCUS_GAIN after denied resume must open single stream");
  }
}

// --- 3. AndroidGraphicsHost tests ---

void testVulkanAndGles3FallbackPolicy() {
  // High-tier Vulkan 1.1+ device -> Vulkan with standard mobile caps.
  AndroidGpuCapabilities highVulkan;
  highVulkan.androidApiLevel = 34;
  highVulkan.vulkanLoaderAvailable = true;
  highVulkan.vulkanApiMajor = 1;
  highVulkan.vulkanApiMinor = 3;
  highVulkan.vulkanSwapchainSupported = true;
  highVulkan.vulkanHardwareLevelSupported = true;
  highVulkan.gles3Supported = true;
  highVulkan.deviceRamMiB = 8192;
  const auto highSel = evaluateAndroidGraphicsPolicy(highVulkan);
  require(highSel.backend == GraphicsBackend::Vulkan, "Expected Vulkan on high-tier Android");
  require(highSel.caps.maxShadowMapSize == 2048 && highSel.caps.msaaSamples == 4 &&
              highSel.caps.bloomEnabled,
          "Unexpected high-tier Vulkan caps");

  // Mid-memory (3 GiB) Vulkan 1.1 device -> Vulkan with scaled-down profile.
  AndroidGpuCapabilities midVulkan = highVulkan;
  midVulkan.deviceRamMiB = 3072;
  const auto midSel = evaluateAndroidGraphicsPolicy(midVulkan);
  require(midSel.backend == GraphicsBackend::Vulkan && midSel.caps.maxShadowMapSize == 1024 &&
              !midSel.caps.bloomEnabled,
          "Expected mid-memory Vulkan profile");

  // Low-memory (< 2 GiB) Android device -> GLES3 fallback.
  AndroidGpuCapabilities lowRam = highVulkan;
  lowRam.deviceRamMiB = 1536;
  const auto lowSel = evaluateAndroidGraphicsPolicy(lowRam);
  require(lowSel.backend == GraphicsBackend::Gles3, "Low-RAM Android device must fall back to GLES3");
  require(lowSel.caps.maxShadowMapSize == 512 && lowSel.caps.msaaSamples == 1 &&
              !lowSel.caps.hdrOutputEnabled,
          "GLES3 fallback caps mismatch");

  // Vulkan 1.0 only -> GLES3 fallback.
  AndroidGpuCapabilities vk10 = highVulkan;
  vk10.vulkanApiMinor = 0;
  require(evaluateAndroidGraphicsPolicy(vk10).backend == GraphicsBackend::Gles3,
          "Vulkan 1.0 must fall back to GLES3");

  // Denylisted Vulkan driver -> GLES3 fallback.
  AndroidGpuCapabilities denied = highVulkan;
  denied.driverDenylisted = true;
  require(evaluateAndroidGraphicsPolicy(denied).backend == GraphicsBackend::Gles3,
          "Denylisted driver must fall back to GLES3");

  // Explicit GLES3 override -> GLES3 fallback.
  AndroidGpuCapabilities forcedGles = highVulkan;
  forcedGles.preferGles3Fallback = true;
  require(evaluateAndroidGraphicsPolicy(forcedGles).backend == GraphicsBackend::Gles3,
          "Explicit preferGles3Fallback must select GLES3");

  // Neither Vulkan nor GLES3 -> Unavailable.
  AndroidGpuCapabilities none = highVulkan;
  none.vulkanLoaderAvailable = false;
  none.gles3Supported = false;
  require(evaluateAndroidGraphicsPolicy(none).backend == GraphicsBackend::Unavailable,
          "Missing Vulkan and GLES3 must report Unavailable");
}

void testGraphicsSurfaceLifecycleAndOutOfDateAndRaiiOrder() {
  std::atomic<int> liveSurfaces{0};
  std::atomic<int> windowReleases{0};
  std::atomic<bool> injectOutOfDate{false};
  std::vector<std::string> eventLog;
  TrackingWindowToken windowToken{&windowReleases, &eventLog};

  auto factory = [&](GraphicsBackend backend, void *, const SurfaceDescriptor &,
                     const GraphicsFeatureCaps &) -> std::unique_ptr<IGraphicsSurfaceResource> {
    return std::make_unique<TrackingSurfaceResource>(backend, liveSurfaces, eventLog,
                                                     injectOutOfDate);
  };

  {
    AndroidGraphicsHost host({}, factory);
    SurfaceDescriptor desc;
    desc.widthPx = 1920;
    desc.heightPx = 1080;
    desc.density = 2.75f;
    desc.orientation = DisplayOrientation::LandscapeLeft;
    desc.safeArea.left = 88.0; // display cutout on left edge in landscape

    require(host.onSurfaceCreated(NativeWindowHandle(&windowToken, &releaseTrackingWindow), desc),
            "Surface creation should succeed");
    auto st = host.state();
    require(st.surfaceReady && st.surfaceGeneration == 1 && liveSurfaces.load() == 1,
            "Expected live surface generation 1");

    // Publish and present a frame.
    host.publishFrame(1, 1, 1, schema::NativeFrame3D{});
    require(host.presentLatestFrame() == PresentOutcome::Presented, "Frame presentation failed");
    require(host.state().framesPresented == 1, "Expected 1 presented frame");

    // Simulate VK_ERROR_OUT_OF_DATE_KHR during present -> automatic swapchain rebuild.
    injectOutOfDate.store(true);
    host.publishFrame(2, 1, 1, schema::NativeFrame3D{});
    require(host.presentLatestFrame() == PresentOutcome::RecreatedAfterOutOfDate,
            "VK_ERROR_OUT_OF_DATE_KHR must trigger automatic swapchain rebuild");
    st = host.state();
    require(st.surfaceReady && st.surfaceGeneration == 2 && st.outOfDateRecreations == 1 &&
                liveSurfaces.load() == 1,
            "Swapchain generation must increment after OUT_OF_DATE");

    // Suspend tears down GPU surface and drops pending frames so stale frames never show on resume.
    host.publishFrame(3, 1, 1, schema::NativeFrame3D{});
    host.onSuspend();
    st = host.state();
    require(st.suspended && !st.surfaceReady && !st.hasPendingFrame && liveSurfaces.load() == 0,
            "Suspend must destroy GPU surface and drop pending frames");
    require(host.presentLatestFrame() == PresentOutcome::SkippedSuspended,
            "Must never present while suspended");

    // Resume rebuilds surface cleanly with incremented generation.
    require(host.onResume(), "Resume with live window must rebuild surface");
    st = host.state();
    require(!st.suspended && st.surfaceReady && st.surfaceGeneration == 3 &&
                liveSurfaces.load() == 1,
            "Resume must recreate surface generation 3");
    require(host.presentLatestFrame() == PresentOutcome::SkippedNoFrame,
            "No stale pre-suspend frame may be presented after resume");

    // Orientation + safe-area change rebuilds surface.
    SurfaceDescriptor rotated = desc;
    rotated.widthPx = 1080;
    rotated.heightPx = 1920;
    rotated.orientation = DisplayOrientation::Portrait;
    rotated.safeArea.left = 0.0;
    rotated.safeArea.top = 96.0;
    require(host.onSurfaceChanged(rotated), "Orientation change should rebuild surface");
    require(host.state().surfaceGeneration == 4 &&
                host.state().descriptor.orientation == DisplayOrientation::Portrait &&
                approx(host.state().descriptor.safeArea.top, 96.0),
            "Surface descriptor must reflect new portrait safe area");

    // Regression (A4-F34): 180-degree same-dimension rotation where onSafeAreaChanged() arrives
    // before onSurfaceChanged() must still detect the orientation change and recreate the surface.
    schema::NativeGameUiFrameInsets upsideDownInsets;
    upsideDownInsets.bottom = 96.0;
    host.publishFrame(4, 1, 1, schema::NativeFrame3D{});
    host.onSafeAreaChanged(upsideDownInsets, DisplayOrientation::PortraitUpsideDown);
    SurfaceDescriptor rotated180 = rotated;
    rotated180.orientation = DisplayOrientation::PortraitUpsideDown;
    rotated180.safeArea = upsideDownInsets;
    require(host.onSurfaceChanged(rotated180),
            "180-degree same-dimension rotation after onSafeAreaChanged must rebuild surface");
    require(host.state().surfaceGeneration == 5 && !host.state().hasPendingFrame &&
                host.state().descriptor.orientation == DisplayOrientation::PortraitUpsideDown,
            "onSurfaceChanged must increment generation and invalidate pending frame on 180-deg rotation");

    // Destroy surface: GPU surface must be destroyed strictly BEFORE ANativeWindow release.
    eventLog.clear();
    host.onSurfaceDestroyed();
    require(liveSurfaces.load() == 0 && windowReleases.load() == 1,
            "Surface and native window must both be released");
    require(eventLog.size() == 2 && eventLog[0] == "surface_destroyed" &&
                eventLog[1] == "window_released",
            "GPU surface resource MUST be destroyed before ANativeWindow_release");
  }
}

// --- 4. Asset readers, storage paths, host registry, and multiplayer hooks ---

void testAssetReadersStorageAndRegistry() {
  require(isSafeRelativePath("game.json"), "Valid root asset path rejected");
  require(isSafeRelativePath("scenes/level1.glb"), "Valid nested asset path rejected");
  require(!isSafeRelativePath(""), "Empty path must be rejected");
  require(!isSafeRelativePath("/etc/passwd"), "Absolute path must be rejected");
  require(!isSafeRelativePath("../secret.json"), "Parent traversal must be rejected");
  require(!isSafeRelativePath("a/../b.json"), "Nested parent traversal must be rejected");
  require(!isSafeRelativePath("a\\b.json"), "Backslash path must be rejected");

  auto memReader = MemoryAssetReader::fromStrings({
      {"hello.txt", "android-packaged"},
      {"big.bin", std::string(128, 'x')},
  });
  require(memReader.exists("hello.txt") && !memReader.exists("missing.txt"),
          "MemoryAssetReader existence check mismatch");
  require(memReader.readText("hello.txt") == "android-packaged",
          "MemoryAssetReader content mismatch");

  bool threwLimit = false;
  try {
    (void)memReader.readBytes("big.bin", /*maxBytes=*/32);
  } catch (const Error &e) {
    threwLimit = (e.code == "resource_limit");
  }
  require(threwLimit, "Asset size limit violation must throw resource_limit");

  AndroidPlatformConfig cfg;
  cfg.storagePaths.internalFilesDir = "/data/user/0/ai.nodetool.game/files";
  cfg.storagePaths.cacheDir = "/data/user/0/ai.nodetool.game/cache";
  AndroidPlatformAdapter host(cfg, std::make_unique<MemoryAssetReader>(memReader));
  require(host.resolveInternalFilePath("saves/slot1.bin") ==
              std::filesystem::path("/data/user/0/ai.nodetool.game/files/saves/slot1.bin"),
          "Internal storage path resolution mismatch");
  bool threwTraversal = false;
  try {
    (void)host.resolveCacheFilePath("../escape.bin");
  } catch (const Error &e) {
    threwTraversal = (e.code == "invalid_path");
  }
  require(threwTraversal, "Storage traversal must throw invalid_path");

  // Regression (A4-F23): assetReader() returns shared ownership snapshot safe against concurrent
  // setAssetReader() swaps across threads.
  {
    std::shared_ptr<IAssetReader> heldReader = host.assetReader();
    require(heldReader != nullptr && heldReader->exists("hello.txt"),
            "Initial assetReader snapshot must be valid");
    host.setAssetReader(
        std::make_unique<MemoryAssetReader>(MemoryAssetReader::fromStrings({{"v2.txt", "next"}})));
    require(heldReader->readText("hello.txt") == "android-packaged",
            "Previous assetReader snapshot must stay alive after setAssetReader swap");
    require(host.assetReader() != nullptr && host.assetReader()->readText("v2.txt") == "next",
            "New assetReader snapshot must reflect swapped reader");

    std::atomic<bool> doneSwapping{false};
    std::thread swapper([&]() {
      for (int i = 0; i < 100; ++i) {
        host.setAssetReader(std::make_unique<MemoryAssetReader>(
            MemoryAssetReader::fromStrings({{"k.txt", std::to_string(i)}})));
      }
      doneSwapping.store(true);
    });
    while (!doneSwapping.load()) {
      auto snap = host.assetReader();
      if (snap) {
        (void)snap->exists("k.txt");
      }
    }
    swapper.join();
  }

  // AndroidHostRegistry RAII ownership & stale-handle safety.
  AndroidHostRegistry registry;
  const std::int64_t h1 = registry.registerHost(std::make_unique<AndroidPlatformAdapter>());
  require(h1 > 0 && registry.size() == 1, "Failed to register host");
  require(registry.acquire(h1) != nullptr, "Failed to acquire valid handle");
  require(registry.acquire(999999) == nullptr, "Invalid handle must return nullptr");
  require(registry.destroy(h1) && registry.size() == 0, "Failed to destroy valid handle");
  require(!registry.destroy(h1), "Double destroy must return false safely");
  require(registry.acquire(h1) == nullptr, "Destroyed handle must not resolve");
}

void testMultiplayerHooksAndResyncLifecycle() {
  AndroidPlatformAdapter host;
  int pumpCalls = 0;
  int suspendCalls = 0;
  int resyncCalls = 0;
  std::vector<PlayerInputFrame> sentFrames;

  MultiplayerTransportHooks hooks;
  hooks.onLocalInputFrame = [&](const PlayerInputFrame &frame) { sentFrames.push_back(frame); };
  hooks.onPumpTransport = [&](double) { ++pumpCalls; };
  hooks.onSuspended = [&]() { ++suspendCalls; };
  hooks.onResyncRequested = [&]() { ++resyncCalls; };

  host.setMultiplayerMode(/*localPlayerId=*/42, std::move(hooks));
  host.onStart();
  host.onResume();

  host.onKeyEvent(keycode::kW, true);
  host.onKeyEvent(keycode::kSpace, true);
  const auto r1 = host.stepFrame(1.0 / 60.0);
  require(r1.ticksSimulated == 1 && sentFrames.size() == 1 && pumpCalls == 1,
          "Multiplayer hook must emit one sequenced frame per 60 Hz step");
  require(sentFrames[0].playerId == 42 && sentFrames[0].sequence == 1 && sentFrames[0].input.jump,
          "Multiplayer outbound input frame mismatch");

  // Suspend notifies transport hook and stops emitting frames even if stepFrame is called.
  host.onPause();
  require(suspendCalls == 1, "onPause must notify multiplayer suspend hook");
  const auto rSuspended = host.stepFrame(5.0);
  require(rSuspended.suspended && rSuspended.ticksSimulated == 0 && sentFrames.size() == 1,
          "Suspended host must never emit multiplayer frames or accumulate time");

  // Resume flags state resync and invokes resync hook; held keys were cleared on pause!
  host.onResume();
  require(resyncCalls == 1, "onResume after pause must request multiplayer state resync");
  require(host.consumeMultiplayerResyncRequest(), "Resync flag must be set on resume");
  require(!host.consumeMultiplayerResyncRequest(), "Resync flag must clear after consumption");

  // Regression (A4-F26): Full Android background cycle (onPause -> onStop -> onStart -> onResume)
  // must preserve pending multiplayer resync across the Stopped -> Started transition.
  host.onPause();
  host.onStop();
  host.onStart();
  host.onResume();
  require(resyncCalls == 2,
          "Full background cycle (onPause->onStop->onStart->onResume) must invoke onResyncRequested");
  require(host.consumeMultiplayerResyncRequest(),
          "Full background cycle must set multiplayerResyncRequired");

  const auto r2 = host.stepFrame(1.0 / 60.0);
  require(r2.ticksSimulated == 1 && sentFrames.size() == 2,
          "Post-resume step should emit fresh input frame");
  require(!sentFrames[1].input.jump && !hasAction(sentFrames[1].input, "forward"),
          "Keys held before pause must NOT stick after resume");

  // Regression (A4-F27a): If onPumpTransport synchronously suspends or leaves multiplayer mode,
  // queued outbound input frames from the same step must NOT be dispatched.
  {
    int staleFrames = 0;
    MultiplayerTransportHooks pumpSuspendHooks;
    pumpSuspendHooks.onPumpTransport = [&](double) { host.onPause(); };
    pumpSuspendHooks.onLocalInputFrame = [&](const PlayerInputFrame &) { ++staleFrames; };
    host.setMultiplayerMode(42, std::move(pumpSuspendHooks));
    (void)host.stepFrame(1.0 / 60.0);
    require(staleFrames == 0,
            "onLocalInputFrame must not run after onPumpTransport transitions to Paused");
    host.onResume();
  }

  // Regression (A4-F27b): Cross-thread onPause() racing against an in-flight stepFrame() dispatch
  // must wait for in-flight transport callbacks before firing onSuspended(), and must cancel any
  // remaining queued outbound input frames so none fire after pause/destroy.
  {
    std::mutex syncMtx;
    std::condition_variable syncCv;
    bool inPump = false;
    bool releasePump = false;
    std::atomic<bool> onSuspendedCalled{false};
    std::atomic<bool> pumpExited{false};
    std::atomic<bool> suspendedBeforePumpExited{false};
    std::atomic<int> staleInputAfterPause{0};

    MultiplayerTransportHooks raceHooks;
    raceHooks.onPumpTransport = [&](double) {
      {
        std::scoped_lock lk(syncMtx);
        inPump = true;
      }
      syncCv.notify_all();
      std::unique_lock lk(syncMtx);
      syncCv.wait(lk, [&]() { return releasePump; });
      pumpExited.store(true);
    };
    raceHooks.onLocalInputFrame = [&](const PlayerInputFrame &) {
      staleInputAfterPause.fetch_add(1);
    };
    raceHooks.onSuspended = [&]() {
      if (!pumpExited.load()) {
        suspendedBeforePumpExited.store(true);
      }
      onSuspendedCalled.store(true);
    };

    host.setMultiplayerMode(42, std::move(raceHooks));
    std::thread frameThread([&]() { (void)host.stepFrame(2.0 / 60.0); });

    // Wait deterministically until frameThread is inside onPumpTransport.
    {
      std::unique_lock lk(syncMtx);
      syncCv.wait(lk, [&]() { return inPump; });
    }

    // Launch UI thread onPause() while frameThread is still inside onPumpTransport.
    std::thread pauseThread([&]() { host.onPause(); });

    // Wait deterministically until onPause() has marked lifecycle Paused under stateMutex_.
    while (host.snapshot().lifecycle != LifecycleState::Paused) {
      std::this_thread::yield();
    }
    require(!onSuspendedCalled.load(),
            "onPause() must not invoke onSuspended() while another thread is dispatching");

    // Release onPumpTransport and verify serialization & cancellation of queued input frames.
    {
      std::scoped_lock lk(syncMtx);
      releasePump = true;
    }
    syncCv.notify_all();

    frameThread.join();
    pauseThread.join();

    require(onSuspendedCalled.load(), "onPause() must invoke onSuspended() once dispatch completes");
    require(!suspendedBeforePumpExited.load(),
            "onSuspended() must run strictly after in-flight onPumpTransport exits");
    require(staleInputAfterPause.load() == 0,
            "Queued onLocalInputFrame callbacks must be cancelled once onPause() runs");
    host.onResume();
  }

  // Regression (A4-F27c): Cross-thread onDestroy() waits for in-flight dispatch and guarantees
  // zero callbacks execute after onDestroy() returns.
  {
    AndroidPlatformAdapter destroyHost;
    std::mutex syncMtx;
    std::condition_variable syncCv;
    bool inPump = false;
    bool releasePump = false;
    std::atomic<bool> destroyed{false};
    std::atomic<int> callbacksAfterDestroy{0};

    MultiplayerTransportHooks destroyHooks;
    destroyHooks.onPumpTransport = [&](double) {
      {
        std::scoped_lock lk(syncMtx);
        inPump = true;
      }
      syncCv.notify_all();
      std::unique_lock lk(syncMtx);
      syncCv.wait(lk, [&]() { return releasePump; });
      if (destroyed.load()) {
        callbacksAfterDestroy.fetch_add(1);
      }
    };
    destroyHooks.onLocalInputFrame = [&](const PlayerInputFrame &) {
      callbacksAfterDestroy.fetch_add(1);
    };

    destroyHost.setMultiplayerMode(9, std::move(destroyHooks));
    destroyHost.onStart();
    destroyHost.onResume();

    std::thread frameThread([&]() { (void)destroyHost.stepFrame(1.0 / 60.0); });
    {
      std::unique_lock lk(syncMtx);
      syncCv.wait(lk, [&]() { return inPump; });
    }

    std::thread destroyThread([&]() {
      destroyHost.onDestroy();
      destroyed.store(true);
    });

    while (destroyHost.snapshot().lifecycle != LifecycleState::Destroyed) {
      std::this_thread::yield();
    }
    require(!destroyed.load(),
            "onDestroy() must wait for in-flight dispatch to finish before returning");

    {
      std::scoped_lock lk(syncMtx);
      releasePump = true;
    }
    syncCv.notify_all();

    frameThread.join();
    destroyThread.join();
    require(callbacksAfterDestroy.load() == 0,
            "Zero multiplayer callbacks may run after onDestroy() begins/returns");
  }

  // Regression (F1): Re-entrant AndroidPlatformAdapter calls inside onPumpTransport and
  // onLocalInputFrame must not self-deadlock on stateMutex_.
  bool pumpReentered = false;
  bool frameReentered = false;
  MultiplayerTransportHooks reentrantHooks;
  reentrantHooks.onPumpTransport = [&](double) {
    const auto snap = host.snapshot();
    require(snap.mode == RuntimeMode::Multiplayer, "Snapshot inside onPumpTransport mismatch");
    (void)host.consumeMultiplayerResyncRequest();
    pumpReentered = true;
  };
  reentrantHooks.onLocalInputFrame = [&](const PlayerInputFrame &) {
    const auto snap = host.snapshot();
    require(snap.lifecycle == LifecycleState::Running,
            "Snapshot inside onLocalInputFrame mismatch");
    host.onPause();
    frameReentered = true;
  };
  host.setMultiplayerMode(42, std::move(reentrantHooks));
  const auto r3 = host.stepFrame(1.0 / 60.0);
  require(r3.ticksSimulated == 1 && pumpReentered && frameReentered,
          "Re-entrant multiplayer transport callbacks must run outside stateMutex_");
  require(host.snapshot().lifecycle == LifecycleState::Paused,
          "onPause called from onLocalInputFrame must take effect cleanly");
}

// --- 5. Full offline multiplayer-playground.json verification ---

void testOfflineMultiplayerPlaygroundEndToEnd() {
#ifndef GAME_PLAYGROUND_FIXTURE
  require(false, "GAME_PLAYGROUND_FIXTURE compile definition is missing");
#else
  const std::filesystem::path fixturePath(GAME_PLAYGROUND_FIXTURE);
  require(std::filesystem::is_regular_file(fixturePath),
          "multiplayer-playground.json fixture missing");

  auto fsReader = std::make_unique<FilesystemAssetReader>(fixturePath.parent_path());
  AndroidPlatformConfig config;
  config.gpuCapabilities.androidApiLevel = 34;
  config.gpuCapabilities.deviceRamMiB = 6144;

  std::atomic<int> liveStreams{0};
  std::atomic<float> lastGain{0.0f};
  std::atomic<int> liveSurfaces{0};
  std::atomic<int> windowReleases{0};
  std::atomic<bool> injectOutOfDate{false};
  std::vector<std::string> gpuLog;
  TrackingWindowToken windowToken{&windowReleases, &gpuLog};

  AndroidPlatformAdapter host(
      config, std::move(fsReader),
      [&](std::uint32_t) { return std::make_unique<TrackingAudioStream>(liveStreams, lastGain); },
      [](bool) { return true; },
      [&](GraphicsBackend b, void *, const SurfaceDescriptor &, const GraphicsFeatureCaps &) {
        return std::make_unique<TrackingSurfaceResource>(b, liveSurfaces, gpuLog, injectOutOfDate);
      });

  host.loadDocumentFromAsset(fixturePath.filename().string());
  host.onStart();
  host.onResume();

  SurfaceDescriptor surf;
  surf.widthPx = 1280;
  surf.heightPx = 720;
  surf.density = 2.0f;
  surf.orientation = DisplayOrientation::LandscapeLeft;
  surf.safeArea.left = 64.0;
  require(host.onSurfaceCreated(NativeWindowHandle(&windowToken, &releaseTrackingWindow), surf),
          "Playground surface creation failed");

  const auto initialInspection = host.inspectSession();
  require(initialInspection.has_value() && initialInspection->sceneId == "playground" &&
              initialInspection->tick == 0,
          "multiplayer-playground.json did not initialize cleanly at tick 0");

  auto findEntityPos = [](const schema::NativeFrame &frame, const std::string &id) -> Vec3 {
    const auto *f3d = std::get_if<schema::NativeFrame3D>(&frame);
    require(f3d != nullptr, "Expected 3D NativeFrame for multiplayer-playground");
    for (const auto &ent : f3d->entities) {
      if (ent.id == id) {
        return ent.transform.position;
      }
    }
    throw std::runtime_error("Entity not found in playground frame: " + id);
  };

  const Vec3 startPlayerPos = findEntityPos(*host.latestFrame(), "player_1");

  // Simultaneous multi-touch walk + camera drag + jump.
  host.onTouchEvent(TouchAction::Down, 1, 200.0, 420.0);
  host.onTouchEvent(TouchAction::Move, 1, 200.0, 280.0); // full forward
  host.onTouchEvent(TouchAction::PointerDown, 2, 700.0, 300.0);
  host.onTouchEvent(TouchAction::Move, 2, 740.0, 295.0); // turn right
  const double jumpX = 64.0 + 0.88 * (1280.0 - 64.0);
  const double jumpY = 0.78 * 720.0;
  host.onTouchEvent(TouchAction::PointerDown, 3, jumpX, jumpY);

  // Step 30 ticks via Choreographer timestamps at 60 Hz (16.666667 ms steps).
  std::int64_t tsNs = 1'000'000'000LL;
  const auto firstFrame = host.stepFrameAtTimestampNs(tsNs);
  require(firstFrame.ticksSimulated == 0, "First Choreographer timestamp establishes baseline only");
  for (int i = 0; i < 30; ++i) {
    tsNs += 16'666'667LL;
    const auto step = host.stepFrameAtTimestampNs(tsNs);
    require(step.ticksSimulated == 1 && step.presentOutcome == PresentOutcome::Presented,
            "Expected 1 simulated tick and Presented outcome per 60 Hz frame");
  }

  const auto midInspection = host.inspectSession();
  require(midInspection.has_value() && midInspection->tick == 30,
          "Expected exactly 30 offline playground ticks");
  const Vec3 movedPlayerPos = findEntityPos(*host.latestFrame(), "player_1");
  const double horizMoved =
      std::hypot(movedPlayerPos[0] - startPlayerPos[0], movedPlayerPos[2] - startPlayerPos[2]);
  require(horizMoved > 0.25, "player_1 did not move under multi-touch virtual stick input");

  // Background the app for 25 seconds: zero ticks simulated, audio closed, surface torn down,
  // all held touches cleared.
  host.onPause();
  require(liveStreams.load() == 0 && liveSurfaces.load() == 0,
          "onPause must tear down audio stream and GPU surface");
  require(host.snapshot().input.activeTouchPointers == 0,
          "onPause must clear all active touch pointers");

  tsNs += 25'000'000'000LL; // 25 seconds suspended
  const auto duringPause = host.stepFrameAtTimestampNs(tsNs);
  require(duringPause.suspended && duringPause.ticksSimulated == 0,
          "No simulation allowed during suspension");

  // Resume after 25s: first post-resume timestamp must NEVER simulate the 25s suspended interval!
  host.onResume();
  require(liveStreams.load() == 1 && liveSurfaces.load() == 1,
          "onResume must restore single audio stream and rebuild GPU surface");
  tsNs += 5'000'000'000LL; // another 5s before first Choreographer callback
  const auto postResume0 = host.stepFrameAtTimestampNs(tsNs);
  require(postResume0.ticksSimulated == 0,
          "First Choreographer callback after resume must NOT simulate suspended time");
  require(host.inspectSession()->tick == 30,
          "Offline session tick count must stay at 30 across 30s suspend/resume");

  // Next normal 60 Hz frame resumes cleanly at tick 31.
  tsNs += 16'666'667LL;
  const auto postResume1 = host.stepFrameAtTimestampNs(tsNs);
  require(postResume1.ticksSimulated == 1 && host.inspectSession()->tick == 31,
          "Simulation must resume smoothly at 60 Hz after resume");

  // Frame delta spike clamp: 2.5s stall clamps to maxTicksPerFrame (4) and leaves zero runaway backlog.
  const auto clamped = host.stepFrame(2.5);
  require(clamped.ticksSimulated == 4 && clamped.remainingAccumulatorSeconds < 1.0 / 60.0,
          "Large frame delta must clamp to maxTicksPerFrame without backlog");

  host.onDestroy();
  require(liveStreams.load() == 0 && liveSurfaces.load() == 0 && windowReleases.load() == 1,
          "onDestroy must release all streams, surfaces, and ANativeWindow handles");
#endif
}

void testConcurrentUiAndSimulationThreadSafety() {
  AndroidHostRegistry registry;
  const std::int64_t handle = registry.registerHost(std::make_unique<AndroidPlatformAdapter>());
  require(handle > 0, "Failed to register concurrent test host");

  auto host = registry.acquire(handle);
  require(host != nullptr, "Failed to acquire concurrent test host");
  host->setMultiplayerMode(1, {});
  host->onStart();
  host->onResume();

  std::atomic<bool> stop{false};
  std::thread uiThread([&]() {
    for (int i = 0; i < 200; ++i) {
      auto h = registry.acquire(handle);
      if (!h) {
        break;
      }
      h->onTouchEvent(TouchAction::Down, 1, 150.0, 350.0);
      h->onTouchEvent(TouchAction::Move, 1, 180.0, 290.0);
      h->onTouchEvent(TouchAction::Cancel, -1, 0.0, 0.0);
      h->onAudioFocusChanged(i % 2 == 0 ? AudioFocusChange::LossTransientCanDuck
                                        : AudioFocusChange::Gain);
      schema::NativeGameUiFrameInsets insets;
      insets.left = static_cast<double>(i % 48);
      h->onSafeAreaChanged(insets, DisplayOrientation::LandscapeLeft);
    }
    stop.store(true);
  });

  std::thread simThread([&]() {
    while (!stop.load()) {
      auto h = registry.acquire(handle);
      if (!h) {
        break;
      }
      (void)h->stepFrame(1.0 / 60.0);
    }
  });

  uiThread.join();
  simThread.join();

  host.reset();
  require(registry.destroy(handle), "Concurrent host destroy failed");
  require(registry.size() == 0, "Registry must be empty after destroy");
}

} // namespace

int main() {
  try {
    testMultiTouchSimultaneousAndActionCancel();
    testQuickTapAndGamepadAndKeyEvents();
    testAudioFocusStateMachineAndNoDuplicateStreams();
    testVulkanAndGles3FallbackPolicy();
    testGraphicsSurfaceLifecycleAndOutOfDateAndRaiiOrder();
    testAssetReadersStorageAndRegistry();
    testMultiplayerHooksAndResyncLifecycle();
    testOfflineMultiplayerPlaygroundEndToEnd();
    testConcurrentUiAndSimulationThreadSafety();
    std::cout << "AndroidAdapterTest: all 9 test groups passed.\n";
    return 0;
  } catch (const std::exception &ex) {
    std::cerr << ex.what() << "\n";
    return 1;
  }
}
