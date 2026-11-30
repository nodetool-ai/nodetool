#include "audio/Audio.h"
#include <cmath>
#include <iostream>
#include <stdexcept>
using namespace nodetool::game;
namespace {
void require(bool condition, const char *message) {
  if (!condition) {
    throw std::runtime_error(message);
  }
}
void rejected(const auto &call) {
  bool failed = false;
  try {
    call();
  } catch (const std::exception &) {
    failed = true;
  }
  require(failed, "invalid input accepted");
}
AudioEvent playEvent(const char *id = "tone", std::uint64_t generation = 1,
                     std::uint64_t tick = 0) {
  AudioEvent e;
  e.id = id;
  e.generation = generation;
  e.tick = tick;
  e.kind = AudioEventKind::Play;
  e.assetId = "tone";
  e.volume = 0.5f;
  return e;
}
} // namespace
int main() {
  try {
    auto clip = std::make_shared<PcmClip>();
    clip->stereo.assign(480 * 2, 0.5f);
    const auto wav = encodeWave(clip->stereo);
    auto decoded = decodeWave(wav);
    require(decoded.stereo.size() == clip->stereo.size(), "WAV frame count");
    require(std::abs(decoded.stereo[0] - 0.5f) < 0.001, "WAV roundtrip");
    rejected([&] {
      auto b = wav;
      b[4] = 0;
      decodeWave(b);
    });
    AudioMixer mixer;
    mixer.registerClip("tone", clip);
    mixer.reset(1, 0);
    require(mixer.consume(playEvent()), "play failed");
    require(!mixer.consume(playEvent()), "duplicate replayed");
    auto pcm = mixer.mix(240);
    require(std::abs(pcm[0] - 0.25f) < 0.001, "gain incorrect");
    mixer.setBus("sfx", 1, true);
    require(mixer.mix(240)[0] == 0, "mute failed");
    require(mixer.voiceCount() == 0, "finished voice retained");
    mixer.setBus("sfx", 1);
    auto spatial = playEvent("spatial", 1, 1);
    spatial.position = std::array<float, 3>{1, 0, 0};
    mixer.consume(spatial);
    pcm = mixer.mix(1);
    require(pcm[0] == 0 && pcm[1] > 0, "spatial pan incorrect");
    AudioEvent stop;
    stop.id = "stop-spatial";
    stop.generation = 1;
    stop.tick = 2;
    stop.kind = AudioEventKind::Stop;
    stop.voiceId = "spatial";
    require(mixer.consume(stop), "typed stop failed");
    require(mixer.voiceCount() == 0, "typed stop did not remove voice");
    mixer.reset(2, 10);
    require(!mixer.consume(playEvent("old", 1, 11)), "old generation replayed");
    require(!mixer.consume(playEvent("old", 2, 9)), "stale event replayed");
    require(mixer.voiceCount() == 0, "restore retained one-shot");
    auto music = playEvent("music", 2, 10);
    music.music = true;
    music.loop = true;
    mixer.consume(music);
    mixer.mix(700);
    const auto savedTyped = mixer.musicStateTyped();
    require(savedTyped.size() == 1 && savedTyped[0].id == "music" &&
                savedTyped[0].assetId == "tone" && savedTyped[0].loop &&
                savedTyped[0].music,
            "typed music state mismatch");
    AudioMixer restored;
    restored.registerClip("tone", clip);
    restored.reset(3, 10, savedTyped);
    require(mixer.mix(32) == restored.mix(32), "music continuation mismatch");
    require(restored.voiceCount() == 1, "music lost");
    rejected([&] {
      auto invalid = playEvent("bad", 3, 10);
      invalid.volume = -1.0f;
      restored.consume(invalid);
    });
    require(restored.voiceCount() == 1, "invalid command changed state");
    rejected([&] { restored.mix(192001); });
    // Verify legacy JSON forwarding wrappers remain compatible.
    AudioMixer legacy;
    legacy.registerClip("tone", clip);
    legacy.reset(4, 0, nlohmann::json::array());
    require(legacy.consume(nlohmann::json{{"id", "legacy-music"},
                                          {"generation", 4},
                                          {"tick", 0},
                                          {"kind", "play"},
                                          {"assetId", "tone"},
                                          {"volume", 0.5},
                                          {"loop", true},
                                          {"music", true}}),
            "legacy JSON consume failed");
    legacy.mix(128);
    const auto savedJson = legacy.musicState();
    AudioMixer legacyRestored;
    legacyRestored.registerClip("tone", clip);
    legacyRestored.reset(5, 0, savedJson);
    require(legacy.mix(32) == legacyRestored.mix(32),
            "legacy JSON music continuation mismatch");
    mixer.reset(8, 0);
    mixer.setListener({-3e38f, 0, 0});
    auto largePosition = playEvent("large", 8, 0);
    largePosition.position = std::array<float, 3>{3e38f, 0, 0};
    mixer.consume(largePosition);
    require(std::isfinite(mixer.mix(1)[0]), "large position produced NaN");
    AudioDevice device;
    const auto nullDiag = device.diagnosticTyped();
    require(nullDiag.available && nullDiag.backend == "null" &&
                nullDiag.sampleRate == 48000 && nullDiag.error.empty(),
            "null device typed diagnostic mismatch");
    require(device.diagnostic().at("available") == true,
            "null device legacy diagnostic missing");
    require(device.submit(pcm) == pcm.size() / 2, "null submit");
    AudioDevice invalid(AudioDevice::Backend::System, 1);
    const auto invalidDiag = invalid.diagnosticTyped();
    require(!invalidDiag.available && invalidDiag.backend == "system" &&
                !invalidDiag.error.empty(),
            "invalid device typed diagnostic accepted");
    require(invalid.diagnostic().at("available") == false,
            "invalid device legacy diagnostic accepted");
    for (int i = 0; i < 100; ++i) {
      AudioMixer repeated;
      repeated.registerClip("tone", clip);
      repeated.reset(1, 0);
      repeated.consume(playEvent());
      repeated.mix(16);
      repeated.unregisterClip("tone");
      require(repeated.voiceCount() == 0, "unload leaked voice");
    }
    std::cout << "audio tests passed\n";
    return 0;
  } catch (const std::exception &e) {
    std::cerr << e.what() << '\n';
    return 1;
  }
}
