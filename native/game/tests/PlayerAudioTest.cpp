#include "player/PlayerAudio.h"
#include <chrono>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <stdexcept>
using namespace nodetool::game;
namespace {
schema::NativeGameDocument makeDoc3D(const std::string &assetId) {
  schema::NativeGame3dDocument doc;
  doc.dimension = "3d";
  schema::NativeGameAsset asset;
  asset.id = assetId;
  asset.kind = schema::NativeGameAssetKind::Audio;
  doc.assets.push_back(std::move(asset));
  return doc;
}

schema::NativeGameDocument makeDoc2D(const std::string &assetId) {
  schema::NativeGame2dDocument doc;
  doc.dimension = "2d";
  schema::NativeGame2dAsset asset;
  asset.id = assetId;
  asset.kind = schema::NativeGameAssetKind::Audio;
  doc.assets.push_back(std::move(asset));
  return doc;
}

schema::NativePresentationEventOption1 makePlayEvent(std::int64_t generation,
                                                     std::int64_t tick) {
  schema::NativePresentationEventOption1 ev;
  ev.generation = generation;
  ev.tick = tick;
  ev.id = "play";
  ev.presentationType = "audio";
  ev.kind = "play";
  ev.assetId = "tone";
  ev.volume = 1.0;
  ev.bus = "sfx";
  return ev;
}
} // namespace

int main() {
  const auto root =
      std::filesystem::temp_directory_path() /
      ("native-player-audio-" +
       std::to_string(
           std::chrono::steady_clock::now().time_since_epoch().count()));
  try {
    std::filesystem::create_directories(root);
    const auto wav = encodeWave(std::vector<float>(1600, 0.5f), 32000);
    {
      std::ofstream f(root / "tone.wav", std::ios::binary);
      f.write(reinterpret_cast<const char *>(wav.data()), wav.size());
    }
    const std::vector<AssetManifestEntry> manifest = {
        AssetManifestEntry{.id = "tone",
                           .kind = "audio",
                           .path = "tone.wav",
                           .digest = assetDigest(wav),
                           .size = wav.size()}};
    PreparedAssets assets(root, manifest);
    const auto doc3d = makeDoc3D("tone");
    const auto doc2d = makeDoc2D("tone");

    // A 60 Hz multiplayer client presents each 20 Hz snapshot three times.
    // The looping voice must keep advancing even when no events arrive.
    PlayerAudio network(assets, doc3d, true);
    auto loop = makePlayEvent(1, 3);
    loop.loop = true;
    loop.music = true;
    schema::NativeFrame3D snapshot;
    snapshot.generation = 1;
    std::size_t produced = 0;
    for (int step = 0; step < 60; ++step) {
      snapshot.tick = 3 + (step / 3) * 3;
      if (step < 3) {
        snapshot.presentationEvents = {loop};
      } else {
        snapshot.presentationEvents.clear();
      }
      network.consumeFrameTyped(snapshot);
      const auto samples = network.mixTick(PlayerAudio::Clock::Client);
      produced += samples.size() / 2;
      if (!samples.empty() && std::abs(samples.front() - 0.5f) > 0.001f) {
        throw std::runtime_error("Network playback inserted silence");
      }
    }
    if (produced != 48000 || network.reportTyped().activeVoices != 1) {
      throw std::runtime_error("One second of network playback produced " +
                               std::to_string(produced) + " frames, expected 48000");
    }

    PlayerAudio audio(assets, doc3d, true);
    auto event = makePlayEvent(1, 1);
    schema::NativeFrame3D frame1;
    frame1.generation = 1;
    frame1.tick = 1;
    frame1.camera = schema::NativeFrame3DCameraOption1{};
    frame1.presentationEvents.push_back(event);
    audio.consumeFrameTyped(frame1);
    auto pcm = audio.mixTick();
    if (pcm.size() != 1600 || std::abs(pcm[0] - 0.5f) > 0.001f) {
      throw std::runtime_error("Player did not consume verified audio asset");
    }
    audio.consumeFrameTyped(frame1);
    if (!audio.mixTick().empty()) {
      throw std::runtime_error("Repeated frame remixed");
    }
    schema::NativeFrame3D frame2;
    frame2.generation = 2;
    frame2.tick = 0;
    frame2.camera = schema::NativeFrame3DCameraOption1{};
    audio.consumeFrameTyped(frame2);
    pcm = audio.mixTick();
    if (pcm[0] != 0) {
      throw std::runtime_error("Restore duplicated one-shot");
    }
    event.generation = 2;
    event.tick = 1;
    event.loop = true;
    event.music = true;
    schema::NativeFrame3D frame3;
    frame3.generation = 2;
    frame3.tick = 1;
    frame3.camera = schema::NativeFrame3DCameraOption1{};
    frame3.presentationEvents.push_back(event);
    audio.consumeFrameTyped(frame3);
    audio.mixTick();
    event.startTick = 1;
    schema::NativeFrame3D frame4;
    frame4.generation = 3;
    frame4.tick = 2;
    frame4.camera = schema::NativeFrame3DCameraOption1{};
    frame4.music.push_back(event);
    audio.consumeFrameTyped(frame4);
    pcm = audio.mixTick();
    const auto typedReport = audio.reportTyped();
    if (std::abs(pcm[0] - 0.5f) > 0.001f || typedReport.activeVoices != 1 ||
        typedReport.generation != 3 || typedReport.tick != 2 ||
        typedReport.music.size() != 1) {
      throw std::runtime_error("Music restore failed");
    }
    if (std::abs(typedReport.music[0].frame - (800.0 / 3.0)) > 0.01) {
      throw std::runtime_error(
          "Music restore used output rate instead of clip rate");
    }

    PlayerAudio spatial2d(assets, doc2d, true);
    PlayerAudio spatial3d(assets, doc3d, true);
    auto positioned2d = event;
    positioned2d.generation = 8;
    positioned2d.tick = 1;
    positioned2d.startTick = std::nullopt;
    positioned2d.position = schema::NativeGame2dVector{1.0, 1.0};
    auto positioned3d = positioned2d;
    positioned3d.position = std::array<double, 3>{1.0, 1.0, 0.0};
    for (std::int64_t tick = 1; tick <= 4; ++tick) {
      const double x = tick == 1 ? 0.0 : tick == 2 ? 2.0 : 1.0;
      const double y = tick == 3 ? 3.0 : 1.0;
      schema::NativeFrame2D f2d;
      f2d.generation = 8;
      f2d.tick = tick;
      f2d.camera.x = x;
      f2d.camera.y = y;
      if (tick == 1) {
        f2d.presentationEvents.push_back(positioned2d);
      }
      schema::NativeFrame3D f3d;
      f3d.generation = 8;
      f3d.tick = tick;
      schema::NativeGameFixedCamera cam3d;
      cam3d.position = {x, y, 0.0};
      f3d.camera = cam3d;
      if (tick == 1) {
        f3d.presentationEvents.push_back(positioned3d);
      }
      spatial2d.consumeFrameTyped(f2d);
      spatial3d.consumeFrameTyped(f3d);
      const auto report2d = spatial2d.reportTyped();
      if (!report2d.diagnostics.empty() || report2d.activeVoices != 1) {
        const std::string detail = report2d.diagnostics.empty()
                                       ? std::string{}
                                       : report2d.diagnostics.front().message;
        throw std::runtime_error("2D positioned WAV did not create a voice: " +
                                 detail);
      }
      const auto pcm2d = spatial2d.mixTick(), pcm3d = spatial3d.mixTick();
      if (pcm2d != pcm3d) {
        throw std::runtime_error(
            "2D spatial audio differs from equivalent 3D emitter/listener");
      }
      const float left = tick == 1   ? 0
                         : tick == 2 ? .5f
                         : tick == 3 ? .5f / (2 * std::sqrt(2.F))
                                     : .5f / std::sqrt(2.F);
      const float right = tick == 1 ? .5f : tick == 2 ? 0 : left;
      if (std::abs(pcm2d[0] - left) > .001F ||
          std::abs(pcm2d[1] - right) > .001F) {
        throw std::runtime_error(
            "2D camera pan or distance attenuation incorrect");
      }
    }
    positioned2d.startTick = 1;
    schema::NativeFrame2D restore2d;
    restore2d.generation = 9;
    restore2d.tick = 2;
    restore2d.camera.x = 0.0;
    restore2d.camera.y = 1.0;
    restore2d.music.push_back(positioned2d);
    spatial2d.consumeFrameTyped(restore2d);
    pcm = spatial2d.mixTick();
    const auto restoreReport = spatial2d.reportTyped();
    if (pcm[0] != 0 || std::abs(pcm[1] - .5F) > .001F ||
        restoreReport.activeVoices != 1 ||
        !restoreReport.diagnostics.empty()) {
      const std::string detail = restoreReport.diagnostics.empty()
                                     ? std::string{}
                                     : restoreReport.diagnostics.front().message;
      throw std::runtime_error("Positioned 2D music restore failed: " + detail);
    }
    const auto &restoredEvent =
        std::get<schema::NativePresentationEventOption1>(restore2d.music[0]);
    const auto *restoredPos =
        restoredEvent.position.has_value()
            ? std::get_if<schema::NativeGame2dVector>(&*restoredEvent.position)
            : nullptr;
    if (!restoredPos || restoredPos->x != 1.0 || restoredPos->y != 1.0) {
      throw std::runtime_error(
          "Native audio adapter mutated shared 2D event coordinates");
    }

    PlayerAudio global2d(assets, doc2d, true);
    auto globalEvent = event;
    globalEvent.entityId = "speaker";
    schema::NativeFrame2D globalFrame;
    globalFrame.generation = 2;
    globalFrame.tick = 1;
    globalFrame.camera.x = 100.0;
    globalFrame.camera.y = 100.0;
    globalFrame.presentationEvents.push_back(globalEvent);
    global2d.consumeFrameTyped(globalFrame);
    pcm = global2d.mixTick();
    if (std::abs(pcm[0] - .5F) > .001F || std::abs(pcm[1] - .5F) > .001F) {
      throw std::runtime_error(
          "Unpositioned 2D audio became spatial from its target ID");
    }

    auto wrong = manifest;
    wrong[0].digest = std::string(64, '0');
    PreparedAssets corrupt(root, wrong);
    PlayerAudio broken(corrupt, doc3d, true);
    if (broken.reportTyped().diagnostics.empty()) {
      throw std::runtime_error("Asset corruption not diagnosed");
    }
    std::filesystem::remove_all(root);
    std::cout << "player audio tests passed\n";
    return 0;
  } catch (const std::exception &error) {
    std::filesystem::remove_all(root);
    std::cerr << error.what() << '\n';
    return 1;
  }
}
