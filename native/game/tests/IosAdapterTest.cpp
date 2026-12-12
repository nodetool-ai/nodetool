#include "platform/ios/IosPlatformAdapter.h"

#include "core/Error.h"

#include <cmath>
#include <cstdlib>
#include <filesystem>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace ios_host = nodetool::game::platform::ios;
using namespace nodetool::game;

namespace {

void require(bool condition, const char *message, int line) {
  if (!condition) {
    throw std::runtime_error(std::string("Assertion failed at line ") + std::to_string(line) +
                             ": " + message);
  }
}

#define CHECK(cond) require((cond), #cond, __LINE__)

bool approx(double a, double b, double eps = 1e-6) {
  return std::abs(a - b) <= eps;
}

std::filesystem::path benchmarksDir() {
#ifdef GAME_IOS_BENCHMARKS_DIR
  return std::filesystem::path(GAME_IOS_BENCHMARKS_DIR);
#else
  return std::filesystem::path("native/game/benchmarks");
#endif
}

const schema::NativeFrameEntity3D *findEntity3D(const schema::NativeFrame3D &frame,
                                                std::string_view id) {
  for (const auto &entity : frame.entities) {
    if (entity.id == id) {
      return &entity;
    }
  }
  return nullptr;
}

void testSimultaneousMoveLookJumpTouches() {
  ios_host::IosInputAdapter input;
  ios_host::ViewportMetrics vp;
  vp.widthPoints = 844.0;
  vp.heightPoints = 390.0;
  vp.scaleFactor = 3.0;
  vp.safeArea = {.top = 0.0, .left = 47.0, .bottom = 21.0, .right = 47.0};
  vp.orientation = ios_host::InterfaceOrientation::LandscapeLeft;
  input.setViewport(vp);

  // Safe area rectangle: x in [47, 797] (w=750), y in [0, 369] (h=369).
  // Touch 1: move stick in left zone, pushed up (+Y forward) and right (+X).
  input.onTouchBegan(101, 160.0, 260.0);
  input.onTouchMoved(101, 160.0 + 48.0, 260.0 - 48.0);

  // Touch 2: camera look drag in right zone (outside action buttons).
  input.onTouchBegan(202, 520.0, 140.0);
  input.onTouchMoved(202, 538.0, 134.0); // dx = +18, dy = -6

  // Touch 3: jump button (normX=0.80..0.96 -> x in [647, 767], normY=0.68..0.92 -> y in [251, 339]).
  input.onTouchBegan(303, 700.0, 290.0);

  CHECK(input.activeTouchCount() == 3);
  CHECK(input.hasAnyActiveControl());

  const TickInput tick1 = input.consumeTickInput(/*is2D=*/false);
  CHECK(tick1.move.has_value());
  const auto *move3d = std::get_if<Vec3>(&*tick1.move);
  CHECK(move3d != nullptr);
  CHECK((*move3d)[0] > 0.5);  // right (+X)
  CHECK((*move3d)[2] < -0.5); // forward (-Z)
  CHECK(tick1.jump);
  CHECK(tick1.actions.at("jump"));
  CHECK(tick1.actions.at("forward"));
  CHECK(tick1.actions.at("right"));
  CHECK(tick1.look.has_value());
  CHECK(approx(tick1.look->x, 18.0));
  CHECK(approx(tick1.look->y, -6.0));

  // Next tick with touches still held but no new look motion: look impulse must NOT repeat.
  const TickInput tick2 = input.consumeTickInput(/*is2D=*/false);
  CHECK(!tick2.look.has_value());
  CHECK(tick2.jump);
  const auto *move3d2 = std::get_if<Vec3>(&*tick2.move);
  CHECK(move3d2 != nullptr);
  CHECK((*move3d2)[0] > 0.5);
  CHECK((*move3d2)[2] < -0.5);

  // Verify sequenced PlayerInputFrame for multiplayer and 2D coordinate mapping.
  const PlayerInputFrame pFrame1 = input.consumePlayerInputFrame(/*playerId=*/7, /*is2D=*/true);
  CHECK(pFrame1.playerId == 7);
  CHECK(pFrame1.sequence == 1);
  CHECK(pFrame1.input.move.has_value());
  const auto *move2d = std::get_if<schema::NativeGame2dVector>(&*pFrame1.input.move);
  CHECK(move2d != nullptr);
  CHECK(move2d->x > 0.5);
  CHECK(move2d->y > 0.5);

  const PlayerInputFrame pFrame2 = input.consumePlayerInputFrame(/*playerId=*/7, /*is2D=*/false);
  CHECK(pFrame2.sequence == 2);

  // Regression (A4-F36): Ending a camera-look touch must apply the final coordinate delta.
  input.onTouchEnded(202, 578.0, 124.0); // final delta from (538, 134) -> (+40, -10)
  const TickInput releaseLook = input.consumeTickInput(/*is2D=*/false);
  CHECK(releaseLook.look.has_value());
  CHECK(approx(releaseLook.look->x, 40.0));
  CHECK(approx(releaseLook.look->y, -10.0));

  // Direct flick (Began -> Ended with no intermediate Moved) must still produce look delta.
  input.onTouchBegan(404, 500.0, 150.0);
  input.onTouchEnded(404, 540.0, 155.0);
  const TickInput flickLook = input.consumeTickInput(/*is2D=*/false);
  CHECK(flickLook.look.has_value());
  CHECK(approx(flickLook.look->x, 40.0));
  CHECK(approx(flickLook.look->y, 5.0));
}

void testTouchesCancelledZeroStuckControls() {
  ios_host::IosInputAdapter input;
  ios_host::ViewportMetrics vp;
  vp.widthPoints = 844.0;
  vp.heightPoints = 390.0;
  vp.safeArea = {.top = 0.0, .left = 47.0, .bottom = 21.0, .right = 47.0};
  input.setViewport(vp);

  input.onTouchBegan(1, 150.0, 250.0);
  input.onTouchMoved(1, 150.0, 180.0); // full forward
  input.onTouchBegan(2, 500.0, 150.0);
  input.onTouchMoved(2, 525.0, 160.0); // look drag
  input.onTouchBegan(3, 700.0, 290.0); // jump button

  // Cancel individual touch 3 first.
  input.onTouchCancelled(3);
  CHECK(input.activeTouchCount() == 2);

  // Cancel remaining touches (e.g. system gesture / notification pull-down).
  input.onTouchCancelled(1);
  input.onTouchCancelled(2);
  CHECK(input.activeTouchCount() == 0);
  CHECK(!input.hasAnyActiveControl());

  const TickInput cleared = input.consumeTickInput(/*is2D=*/false);
  const auto *move3d = std::get_if<Vec3>(&*cleared.move);
  CHECK(move3d != nullptr);
  CHECK(approx((*move3d)[0], 0.0));
  CHECK(approx((*move3d)[1], 0.0));
  CHECK(approx((*move3d)[2], 0.0));
  CHECK(!cleared.jump);
  CHECK(!cleared.look.has_value());
  CHECK(!cleared.actions.at("forward"));
  CHECK(!cleared.actions.at("right"));

  // Verify cancelAllTouches also clears explicit overlay actions and pending taps.
  input.onTouchBegan(9, 700.0, 290.0);
  input.setTouchActionPressed("interact", true);
  input.cancelAllTouches();
  CHECK(input.activeTouchCount() == 0);
  CHECK(!input.hasAnyActiveControl());
  const TickInput clearedAll = input.consumeTickInput(/*is2D=*/false);
  CHECK(!clearedAll.jump);
  CHECK(clearedAll.actions.find("interact") == clearedAll.actions.end());
}

void testHardwareControllerUnifiedActions() {
  ios_host::IosInputAdapter input;
  ios_host::GameControllerState pad;
  pad.connected = true;
  pad.leftStickX = 0.0;
  pad.leftStickY = 1.0;
  pad.rightStickX = 0.5;
  pad.rightStickY = 0.25;
  pad.jump = true;
  pad.interact = true;
  pad.switchScene = true;
  input.updateController(pad);

  CHECK(input.hasAnyActiveControl());
  const PlayerInputFrame frame = input.consumePlayerInputFrame(/*playerId=*/2, /*is2D=*/false);
  CHECK(frame.playerId == 2);
  CHECK(frame.sequence == 1);
  CHECK(frame.input.jump);
  CHECK(frame.input.actions.at("jump"));
  CHECK(frame.input.actions.at("interact"));
  CHECK(frame.input.actions.at("switch_scene"));
  CHECK(frame.input.actions.at("forward"));
  const auto *move3d = std::get_if<Vec3>(&*frame.input.move);
  CHECK(move3d != nullptr);
  CHECK((*move3d)[2] < -0.9);
  CHECK(frame.input.look.has_value());
  CHECK(frame.input.look->x > 0.0);
  CHECK(frame.input.look->y < 0.0);

  input.onControllerDisconnected();
  CHECK(!input.hasAnyActiveControl());
  const TickInput afterDisconnect = input.consumeTickInput(/*is2D=*/false);
  CHECK(!afterDisconnect.jump);
  CHECK(!afterDisconnect.look.has_value());
}

void testSafeAreaAndOrientationChanges() {
  ios_host::IosPlatformAdapter host(std::make_unique<ios_host::MemoryAssetLoader>(),
                                    std::make_unique<ios_host::MemorySaveStorage>());

  ios_host::ViewportMetrics portrait;
  portrait.widthPoints = 390.0;
  portrait.heightPoints = 844.0;
  portrait.scaleFactor = 3.0;
  portrait.safeArea = {.top = 59.0, .left = 0.0, .bottom = 34.0, .right = 0.0};
  portrait.orientation = ios_host::InterfaceOrientation::Portrait;

  CHECK(host.metal().createStandaloneMetalLayer(portrait));
  host.updateViewport(portrait);
  const auto st1 = host.metal().state();
  CHECK(st1.drawableWidth == 1170);
  CHECK(st1.drawableHeight == 2532);
  CHECK(host.status().viewport == portrait);

  ios_host::ViewportMetrics landscape;
  landscape.widthPoints = 844.0;
  landscape.heightPoints = 390.0;
  landscape.scaleFactor = 3.0;
  landscape.safeArea = {.top = 0.0, .left = 59.0, .bottom = 21.0, .right = 59.0};
  landscape.orientation = ios_host::InterfaceOrientation::LandscapeLeft;

  host.updateViewport(landscape);
  const auto st2 = host.metal().state();
  CHECK(st2.drawableWidth == 2532);
  CHECK(st2.drawableHeight == 1170);
  CHECK(st2.surfaceGeneration > st1.surfaceGeneration);
  CHECK(host.status().viewport == landscape);

  // Verify jump button moved with safe-area rotation to landscape bottom-right.
  // Safe area x=[59, 785] (w=726), y=[0, 369] (h=369). Jump normX=0.80..0.96 -> [639.8, 756.0].
  host.input().onTouchBegan(55, 690.0, 290.0);
  const TickInput jumpInLandscape = host.input().consumeTickInput(false);
  CHECK(jumpInLandscape.jump);
  host.input().cancelAllTouches();
}

void testAudioInterruptionNoDuplicateStreams() {
  int starts = 0;
  int stops = 0;
  int running = 0;
  int maxConcurrent = 0;

  ios_host::AudioStreamCallbacks callbacks;
  callbacks.onStartStream = [&]() {
    ++starts;
    ++running;
    if (running > maxConcurrent) {
      maxConcurrent = running;
    }
    return true;
  };
  callbacks.onStopStream = [&]() {
    ++stops;
    --running;
    CHECK(running >= 0);
  };

  ios_host::IosAudioSession audio(std::move(callbacks));
  audio.attachSystemNotifications();
  audio.attachSystemNotifications(); // Re-attach must swap and destroy previous bridge cleanly.

  CHECK(audio.activate());
  CHECK(audio.activate()); // Idempotent: must not start a duplicate stream.
  CHECK(starts == 1);
  CHECK(running == 1);
  CHECK(audio.activeStreamCount() == 1);
  CHECK(audio.isAudioActive());

  // Interruption begin (e.g. incoming phone call).
  audio.onInterruptionBegan();
  CHECK(stops == 1);
  CHECK(running == 0);
  CHECK(audio.activeStreamCount() == 0);
  CHECK(audio.telemetry().state == ios_host::AudioSessionState::Interrupted);

  // Activate while interrupted must not start a stream.
  CHECK(!audio.activate());
  CHECK(running == 0);
  CHECK(audio.activeStreamCount() == 0);

  // Interruption end without shouldResume stays inactive.
  audio.onInterruptionEnded(/*shouldResume=*/false);
  CHECK(running == 0);
  CHECK(audio.activeStreamCount() == 0);

  // Reactivate explicitly, then interrupt and resume with shouldResume=true.
  CHECK(audio.activate());
  CHECK(starts == 2);
  CHECK(running == 1);

  audio.onInterruptionBegan();
  CHECK(running == 0);
  audio.onInterruptionEnded(/*shouldResume=*/true);
  CHECK(starts == 3);
  CHECK(running == 1);
  CHECK(audio.activeStreamCount() == 1);

  // Route change (headphones unplugged) pauses cleanly without leaks.
  audio.onRouteChange(/*outputUnavailable=*/true);
  CHECK(running == 0);
  CHECK(audio.activeStreamCount() == 0);

  // Re-activate, suspend, receive spurious interruption end while suspended, then resume.
  CHECK(audio.activate());
  CHECK(running == 1);
  audio.onSuspend();
  CHECK(running == 0);
  audio.onInterruptionEnded(/*shouldResume=*/true);
  CHECK(running == 0); // Must stay paused while app is suspended.
  audio.onResume(/*allowRestoreAudio=*/true);
  CHECK(running == 1);
  CHECK(audio.activeStreamCount() == 1);
  CHECK(maxConcurrent == 1);

  // Regression (A4-F29): onInterruptionEnded(false) received while suspended must persist so
  // returning to the foreground does not erroneously restart audio.
  audio.onInterruptionBegan();
  CHECK(running == 0);
  audio.onSuspend();
  audio.onInterruptionEnded(/*shouldResume=*/false);
  audio.onResume(/*allowRestoreAudio=*/true);
  CHECK(running == 0);
  CHECK(audio.activeStreamCount() == 0);
  CHECK(!audio.isAudioActive());
  CHECK(audio.telemetry().state == ios_host::AudioSessionState::Inactive);
  // Explicit activate() clears the interruption block and starts playback again.
  CHECK(audio.activate());
  CHECK(running == 1);
  CHECK(audio.isAudioActive());

  audio.detachSystemNotifications();

  // Regression (A4-F30): Unset or failing audio stream callbacks must report inactive audio
  // and zero active streams rather than fabricating an active session.
  ios_host::IosAudioSession emptyAudio;
  CHECK(!emptyAudio.activate());
  CHECK(!emptyAudio.isAudioActive());
  CHECK(emptyAudio.activeStreamCount() == 0);
  CHECK(!emptyAudio.telemetry().audioFocusHeld);
  CHECK(emptyAudio.telemetry().state == ios_host::AudioSessionState::Inactive);

  ios_host::AudioStreamCallbacks failingCallbacks;
  failingCallbacks.onStartStream = []() { return false; };
  ios_host::IosAudioSession failingAudio(std::move(failingCallbacks));
  CHECK(!failingAudio.activate());
  CHECK(!failingAudio.isAudioActive());
  CHECK(failingAudio.activeStreamCount() == 0);
  CHECK(!failingAudio.telemetry().audioFocusHeld);
}

void testSuspendResumeOfflineAndMultiplayer() {
  int audioRunning = 0;
  ios_host::IosPlatformConfig cfg;
  cfg.audioCallbacks.onStartStream = [&]() {
    ++audioRunning;
    CHECK(audioRunning == 1);
    return true;
  };
  cfg.audioCallbacks.onStopStream = [&]() {
    --audioRunning;
    CHECK(audioRunning == 0);
  };

  auto assets = std::make_unique<ios_host::FilesystemAssetLoader>(benchmarksDir());
  auto saves = std::make_unique<ios_host::MemorySaveStorage>();
  ios_host::IosPlatformAdapter host(std::move(assets), std::move(saves), std::move(cfg));

  ios_host::ViewportMetrics vp;
  vp.widthPoints = 844.0;
  vp.heightPoints = 390.0;
  vp.scaleFactor = 2.0;
  CHECK(host.metal().createStandaloneMetalLayer(vp));
  host.updateViewport(vp);
  CHECK(host.audio().activate());
  host.loadBundledDocument("multiplayer-playground.json", 7);

  // Cold-start onResume (UIKit applicationDidBecomeActive on launch when not suspended)
  // must be a no-op: no surface rebuild forced, no spurious resume count.
  host.onResume(/*allowRestoreAudio=*/true);
  CHECK(!host.status().suspended);
  CHECK(!host.status().needsSurfaceRebuild);
  CHECK(host.status().resumeCount == 0);
  CHECK(audioRunning == 1);

  // Hold movement & jump before stepping.
  host.input().onTouchBegan(1, 150.0, 260.0);
  host.input().onTouchMoved(1, 150.0, 200.0);
  host.input().onTouchBegan(2, 700.0, 290.0);

  const auto r1 = host.advanceFrame(ios_host::kFixedStepSeconds * 3.0);
  CHECK(r1.ticksExecuted == 3);
  CHECK(r1.presented);
  CHECK(r1.currentTick == 3);

  // Paired UIKit WillResignActive + DidEnterBackground: second onSuspend must be idempotent.
  host.onSuspend();
  host.onSuspend();
  CHECK(host.status().suspended);
  CHECK(host.status().suspendCount == 1);
  CHECK(!host.input().hasAnyActiveControl());
  CHECK(audioRunning == 0);
  CHECK(!host.audio().isAudioActive());
  CHECK(!host.metal().state().presentingAllowed);

  // Large elapsed intervals while suspended MUST NEVER simulate locally.
  const auto rs1 = host.advanceFrame(5.0);
  const auto rs2 = host.advanceFrame(30.0);
  CHECK(rs1.ticksExecuted == 0);
  CHECK(rs1.skippedSuspended);
  CHECK(!rs1.presented);
  CHECK(rs2.ticksExecuted == 0);
  CHECK(rs2.skippedSuspended);
  CHECK(host.status().totalTicksSimulated == 3);
  CHECK(approx(host.status().accumulatorSeconds, 0.0));
  CHECK(host.session()->inspectTyped().tick == 3);

  // Paired UIKit WillEnterForeground + DidBecomeActive: second onResume must be idempotent.
  host.onResume(/*allowRestoreAudio=*/true);
  host.onResume(/*allowRestoreAudio=*/true);
  CHECK(!host.status().suspended);
  CHECK(host.status().resumeCount == 1);
  CHECK(host.status().needsSurfaceRebuild);
  CHECK(audioRunning == 1);
  CHECK(host.audio().isAudioActive());
  CHECK(host.metal().state().surfaceRebuildRequired);

  const auto beforeRebuild = host.advanceFrame(ios_host::kFixedStepSeconds);
  CHECK(beforeRebuild.ticksExecuted == 1);
  CHECK(!beforeRebuild.presented);
  CHECK(beforeRebuild.awaitingSurfaceRebuild);

  const auto genBefore = host.metal().state().surfaceGeneration;
  CHECK(host.rebuildSurface());
  CHECK(!host.status().needsSurfaceRebuild);
  CHECK(host.metal().state().surfaceGeneration > genBefore);

  // Spurious onResume after surface rebuild must not re-invalidate the surface.
  host.onResume(/*allowRestoreAudio=*/true);
  CHECK(!host.status().needsSurfaceRebuild);
  CHECK(host.status().resumeCount == 1);

  const auto afterRebuild = host.advanceFrame(ios_host::kFixedStepSeconds);
  CHECK(afterRebuild.ticksExecuted == 1);
  CHECK(afterRebuild.presented);
  CHECK(afterRebuild.currentTick == 5); // 3 + 1 + 1, zero catch-up for the 35s suspended gap.

  // Multiplayer transport hook + state resync on resume (with idempotent paired callbacks).
  std::vector<PlayerInputFrame> sentInputs;
  std::vector<std::uint32_t> resyncEpochs;
  int transportSuspended = 0;
  int transportResumed = 0;

  ios_host::MultiplayerTransportHook hook;
  hook.sendInput = [&](const PlayerInputFrame &frame) { sentInputs.push_back(frame); };
  hook.requestStateResync = [&](std::uint32_t epoch) { resyncEpochs.push_back(epoch); };
  hook.onSuspended = [&]() { ++transportSuspended; };
  hook.onResumed = [&]() { ++transportResumed; };

  host.configureMultiplayer(/*enabled=*/true, /*localPlayerId=*/4, /*matchEpoch=*/1,
                            std::move(hook));
  // Cold-start / active onResume in multiplayer must not trigger resync.
  host.onResume(/*allowRestoreAudio=*/true);
  CHECK(transportResumed == 0);
  CHECK(resyncEpochs.empty());
  CHECK(!host.status().needsMultiplayerResync);

  const auto mp1 = host.advanceFrame(ios_host::kFixedStepSeconds * 2.0);
  CHECK(mp1.ticksExecuted == 2);
  CHECK(sentInputs.size() == 2);
  CHECK(sentInputs[0].playerId == 4);
  CHECK(sentInputs[0].sequence == 1);
  CHECK(sentInputs[1].sequence == 2);

  host.onSuspend();
  host.onSuspend();
  CHECK(transportSuspended == 1);
  (void)host.advanceFrame(12.0);
  CHECK(sentInputs.size() == 2);

  host.onResume(/*allowRestoreAudio=*/true);
  host.onResume(/*allowRestoreAudio=*/true);
  CHECK(transportResumed == 1);
  CHECK(resyncEpochs.size() == 1);
  CHECK(resyncEpochs[0] == 1);
  CHECK(host.status().needsMultiplayerResync);

  // Blocked from sending new inputs or presenting stale frame until resync acknowledged.
  const auto mpWaiting = host.advanceFrame(ios_host::kFixedStepSeconds);
  CHECK(mpWaiting.ticksExecuted == 0);
  CHECK(mpWaiting.awaitingMultiplayerResync);
  CHECK(!mpWaiting.presented);
  CHECK(sentInputs.size() == 2);

  host.acknowledgeMultiplayerResync(/*matchEpoch=*/2);
  CHECK(host.rebuildSurface());
  CHECK(!host.status().needsMultiplayerResync);
  const auto mpRecovered = host.advanceFrame(ios_host::kFixedStepSeconds);
  CHECK(mpRecovered.ticksExecuted == 1);
  CHECK(mpRecovered.presented);
  CHECK(sentInputs.size() == 3);

  // Regression (A4-F28): Delayed older-epoch resync acknowledgements must not roll matchEpoch_
  // backward, wipe the latest authoritative frame, or admit subsequent stale frames.
  schema::NativeFrame3D epoch8Frame;
  epoch8Frame.tick = 80;
  host.receiveAuthoritativeFrame(epoch8Frame, /*matchEpoch=*/8);
  CHECK(host.status().matchEpoch == 8);
  CHECK(host.latestFrame().has_value());

  host.acknowledgeMultiplayerResync(/*matchEpoch=*/7);
  CHECK(host.status().matchEpoch == 8);
  CHECK(host.latestFrame().has_value());
  const auto *preserved = std::get_if<schema::NativeFrame3D>(&*host.latestFrame());
  CHECK(preserved != nullptr && preserved->tick == 80);

  // Stale epoch 7 authoritative frame must still be rejected.
  schema::NativeFrame3D staleEpoch7Frame;
  staleEpoch7Frame.tick = 70;
  host.receiveAuthoritativeFrame(staleEpoch7Frame, /*matchEpoch=*/7);
  const auto *stillEpoch8 = std::get_if<schema::NativeFrame3D>(&*host.latestFrame());
  CHECK(stillEpoch8 != nullptr && stillEpoch8->tick == 80);

  // Delayed older-epoch ack must also not clear an active resync requirement for epoch 8.
  host.onSuspend();
  host.onResume(/*allowRestoreAudio=*/true);
  CHECK(host.status().needsMultiplayerResync);
  host.acknowledgeMultiplayerResync(/*matchEpoch=*/7);
  CHECK(host.status().matchEpoch == 8);
  CHECK(host.status().needsMultiplayerResync);
  host.acknowledgeMultiplayerResync(/*matchEpoch=*/8);
  CHECK(!host.status().needsMultiplayerResync);

  // Regression (A4-F31): Failed or unattached Metal presentation must return false without
  // incrementing presentedFrames or updating lastPresentedTick.
  ios_host::IosMetalHost unattachedMetal;
  CHECK(!unattachedMetal.attachMetalLayer(nullptr, vp));
  CHECK(!unattachedMetal.presentFrame(99));
  CHECK(unattachedMetal.state().presentedFrames == 0);
  CHECK(unattachedMetal.state().lastPresentedTick == 0);
  CHECK(unattachedMetal.createStandaloneMetalLayer(vp));
  CHECK(unattachedMetal.presentFrame(100));
  const std::uint64_t presentedBeforeDetach = unattachedMetal.state().presentedFrames;
  CHECK(presentedBeforeDetach == 1);
  CHECK(unattachedMetal.state().lastPresentedTick == 100);
  unattachedMetal.detachMetalLayer();
  CHECK(!unattachedMetal.presentFrame(101));
  CHECK(unattachedMetal.state().presentedFrames == presentedBeforeDetach);
  CHECK(unattachedMetal.state().lastPresentedTick == 100);
}

void testBundledAssetLoaderAndSaveStorage() {
  ios_host::FilesystemAssetLoader loader(benchmarksDir());
  CHECK(loader.exists("multiplayer-playground.json"));
  const auto bytes = loader.readBytes("multiplayer-playground.json");
  CHECK(bytes.size() > 1000);
  const auto text = loader.readText("multiplayer-playground.json");
  CHECK(text.size() == bytes.size());

  // Path traversal & invalid paths must be rejected.
  CHECK(!loader.exists("../CMakeLists.txt"));
  CHECK(!loader.exists("/etc/passwd"));
  CHECK(!loader.exists("sub\\file.json"));
  bool threwTraversal = false;
  try {
    (void)loader.readBytes("../CMakeLists.txt");
  } catch (const Error &e) {
    threwTraversal = (e.code == "validation_error");
  }
  CHECK(threwTraversal);

  // Oversized asset rejection.
  ios_host::FilesystemAssetLoader tinyLoader(benchmarksDir(), /*maxAssetBytes=*/64);
  bool threwSize = false;
  try {
    (void)tinyLoader.readBytes("multiplayer-playground.json");
  } catch (const Error &e) {
    threwSize = (e.code == "resource_limit");
  }
  CHECK(threwSize);

  // Local save storage round-trip + validation + 16 KiB cap.
  const std::filesystem::path tempSaveDir =
      std::filesystem::temp_directory_path() / "nodetool-ios-adapter-test-saves";
  std::error_code ec;
  std::filesystem::remove_all(tempSaveDir, ec);

  {
    ios_host::FilesystemSaveStorage storage(tempSaveDir);
    CHECK(!storage.load("progress", "slot_1").has_value());
    storage.save("progress", "slot_1", "{\"level\":3,\"coins\":42}");
    const auto loaded = storage.load("progress", "slot_1");
    CHECK(loaded.has_value());
    CHECK(*loaded == "{\"level\":3,\"coins\":42}");

    bool threwScope = false;
    try {
      storage.save("invalid_scope", "slot_1", "{}");
    } catch (const Error &e) {
      threwScope = (e.code == "validation_error");
    }
    CHECK(threwScope);

    bool threwSlot = false;
    try {
      storage.save("settings", "../escape", "{}");
    } catch (const Error &e) {
      threwSlot = (e.code == "validation_error");
    }
    CHECK(threwSlot);

    bool threwLimit = false;
    try {
      storage.save("progress", "too_big", std::string(ios_host::kMaxSavePayloadBytes + 1, 'x'));
    } catch (const Error &e) {
      threwLimit = (e.code == "resource_limit");
    }
    CHECK(threwLimit);

    CHECK(storage.remove("progress", "slot_1"));
    CHECK(!storage.load("progress", "slot_1").has_value());
  }

  std::filesystem::remove_all(tempSaveDir, ec);
}

void testOfflineMultiplayerPlaygroundPlayback() {
  auto assets = std::make_unique<ios_host::FilesystemAssetLoader>(benchmarksDir());
  auto saves = std::make_unique<ios_host::MemorySaveStorage>();
  ios_host::IosPlatformAdapter host(std::move(assets), std::move(saves));

  ios_host::ViewportMetrics vp;
  vp.widthPoints = 844.0;
  vp.heightPoints = 390.0;
  vp.scaleFactor = 3.0;
  vp.safeArea = {.top = 0.0, .left = 47.0, .bottom = 21.0, .right = 47.0};
  vp.orientation = ios_host::InterfaceOrientation::LandscapeLeft;
  CHECK(host.metal().createStandaloneMetalLayer(vp));
  host.updateViewport(vp);

  host.loadBundledDocument("multiplayer-playground.json", 42);
  CHECK(host.session() != nullptr);
  CHECK(host.session()->luauExecutionMode() == "interp");

  CHECK(host.latestFrame().has_value());
  const auto *initial3d = std::get_if<schema::NativeFrame3D>(&*host.latestFrame());
  CHECK(initial3d != nullptr);
  const auto *p1Start = findEntity3D(*initial3d, "player_1");
  const auto *platStart = findEntity3D(*initial3d, "moving_platform");
  CHECK(p1Start != nullptr);
  CHECK(platStart != nullptr);
  const auto startPos = p1Start->transform.position;
  const auto startPlatPos = platStart->transform.position;
  const auto *startCam = std::get_if<schema::NativeGameFixedCamera>(&initial3d->camera);
  CHECK(startCam != nullptr);
  const auto startTarget = startCam->target;

  // Simultaneous touch movement stick (forward + right) + camera look drag + jump button.
  host.input().onTouchBegan(10, 150.0, 260.0);
  host.input().onTouchMoved(10, 195.0, 200.0);
  host.input().onTouchBegan(20, 500.0, 150.0);
  host.input().onTouchMoved(20, 560.0, 140.0);
  host.input().onTouchBegan(30, 700.0, 290.0);

  for (int i = 0; i < 20; ++i) {
    const auto step = host.advanceFrame(ios_host::kFixedStepSeconds);
    CHECK(step.ticksExecuted == 1);
    CHECK(step.presented);
  }

  const auto *after3d = std::get_if<schema::NativeFrame3D>(&*host.latestFrame());
  CHECK(after3d != nullptr);
  CHECK(after3d->tick == 20);
  const auto *p1After = findEntity3D(*after3d, "player_1");
  const auto *platAfter = findEntity3D(*after3d, "moving_platform");
  CHECK(p1After != nullptr);
  CHECK(platAfter != nullptr);

  // Verify player_1 moved under touch input & physics, and moving_platform moved via Luau script.
  const double playerDist =
      std::hypot(p1After->transform.position[0] - startPos[0],
                 p1After->transform.position[2] - startPos[2]);
  CHECK(playerDist > 0.05);
  const double platformDeltaX = std::abs(platAfter->transform.position[0] - startPlatPos[0]);
  CHECK(platformDeltaX > 0.05);

  // Verify camera look target changed from touch look drag.
  const auto *afterCam = std::get_if<schema::NativeGameFixedCamera>(&after3d->camera);
  CHECK(afterCam != nullptr);
  const double targetDiff =
      std::hypot(afterCam->target[0] - startTarget[0], afterCam->target[2] - startTarget[2]);
  CHECK(targetDiff > 0.01);

  // Verify Metal shader compatibility report metadata.
  const auto compat = host.metal().shaderCompatibility();
  CHECK(compat.msl20Supported);
  CHECK(compat.msl12Supported);
  CHECK(compat.qsbValidatedShaderCount == 42);
  CHECK(compat.qsbMsl20PassedCount == 42);
  CHECK(compat.qsbMsl12PassedCount == 42);
}

} // namespace

int main() {
  try {
    testSimultaneousMoveLookJumpTouches();
    testTouchesCancelledZeroStuckControls();
    testHardwareControllerUnifiedActions();
    testSafeAreaAndOrientationChanges();
    testAudioInterruptionNoDuplicateStreams();
    testSuspendResumeOfflineAndMultiplayer();
    testBundledAssetLoaderAndSaveStorage();
    testOfflineMultiplayerPlaygroundPlayback();
    std::cout << "IosAdapterTest: all 8 test suites passed.\n";
    return 0;
  } catch (const std::exception &err) {
    std::cerr << "IosAdapterTest FAILED: " << err.what() << "\n";
    return 1;
  }
}
