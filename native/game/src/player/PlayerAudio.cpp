#include "PlayerAudio.h"
#include <stdexcept>
namespace nodetool::game {
namespace {
std::optional<std::array<float, 3>> normalizePosition(
    const std::optional<schema::NativePresentationEventOption1Position> &pos,
    bool is2D) {
  if (!pos.has_value()) {
    return std::nullopt;
  }
  if (const auto *v3 = std::get_if<std::array<double, 3>>(&*pos)) {
    return std::array<float, 3>{static_cast<float>((*v3)[0]),
                                static_cast<float>((*v3)[1]),
                                static_cast<float>((*v3)[2])};
  }
  if (const auto *v2 = std::get_if<schema::NativeGame2dVector>(&*pos)) {
    if (is2D) {
      return std::array<float, 3>{static_cast<float>(v2->x),
                                  static_cast<float>(v2->y), 0.F};
    }
    throw std::runtime_error("Invalid 3D audio position");
  }
  throw std::runtime_error("Invalid audio position");
}

std::uint64_t nonNegativeTick(std::int64_t value) {
  return value < 0 ? 0ULL : static_cast<std::uint64_t>(value);
}
} // namespace

PlayerAudio::PlayerAudio(PreparedAssets &assets,
                         const schema::NativeGameDocument &document,
                         bool nullDevice)
    : device_(nullDevice ? AudioDevice::Backend::Null
                         : AudioDevice::Backend::System),
      is2D_(std::holds_alternative<schema::NativeGame2dDocument>(document)) {
  if (const auto *doc2d =
          std::get_if<schema::NativeGame2dDocument>(&document)) {
    for (const auto &asset : doc2d->assets) {
      if (asset.kind == schema::NativeGameAssetKind::Audio) {
        loadAudioAsset(assets, asset.id);
      }
    }
  } else if (const auto *doc3d =
                 std::get_if<schema::NativeGame3dDocument>(&document)) {
    for (const auto &asset : doc3d->assets) {
      if (asset.kind == schema::NativeGameAssetKind::Audio) {
        loadAudioAsset(assets, asset.id);
      }
    }
  }
  device_.start();
  const auto dev = device_.diagnosticTyped();
  if (!dev.available) {
    diagnostic(dev.error.empty() ? std::string("Audio output unavailable")
                                 : dev.error);
  }
}

void PlayerAudio::loadAudioAsset(PreparedAssets &assets,
                                 const std::string &id) {
  try {
    const auto bytes = assets.bytes(id);
    auto clip = std::make_shared<const PcmClip>(decodeWave(*bytes));
    sampleRates_[id] = clip->sampleRate;
    mixer_.registerClip(id, std::move(clip));
  } catch (const std::exception &error) {
    diagnostic(error.what());
  }
}

void PlayerAudio::diagnostic(const std::string &message) {
  if (diagnostics_.size() < 64) {
    diagnostics_.push_back(
        PlayerAudioDiagnostic{"audio", message.substr(0, 2048)});
  }
}

void PlayerAudio::consumeFrameTyped(const schema::NativeFrame &frame) {
  std::uint64_t generation = 0;
  std::uint64_t tick = 0;
  const std::vector<schema::NativePresentationEvent> *musicEvents = nullptr;
  const std::vector<schema::NativePresentationEvent> *presentationEvents =
      nullptr;
  std::optional<std::array<float, 3>> listener;

  if (const auto *f2d = std::get_if<schema::NativeFrame2D>(&frame)) {
    generation = nonNegativeTick(f2d->generation);
    tick = nonNegativeTick(f2d->tick);
    musicEvents = &f2d->music;
    presentationEvents = &f2d->presentationEvents;
    if (!f2d->omittedFields_.test(16)) {
      listener = std::array<float, 3>{static_cast<float>(f2d->camera.x),
                                      static_cast<float>(f2d->camera.y), 0.F};
    }
  } else if (const auto *f3d = std::get_if<schema::NativeFrame3D>(&frame)) {
    generation = nonNegativeTick(f3d->generation);
    tick = nonNegativeTick(f3d->tick);
    musicEvents = &f3d->music;
    presentationEvents = &f3d->presentationEvents;
    if (!f3d->omittedFields_.test(17)) {
      if (const auto *fixed =
              std::get_if<schema::NativeGameFixedCamera>(&f3d->camera)) {
        if (!fixed->omittedFields_.test(0)) {
          listener = std::array<float, 3>{
              static_cast<float>(fixed->position[0]),
              static_cast<float>(fixed->position[1]),
              static_cast<float>(fixed->position[2])};
        }
      }
    }
  } else {
    return;
  }

  if (initialized_ && generation == generation_ && tick == tick_) {
    return;
  }
  if (!initialized_ || generation != generation_ || tick < tick_) {
    if (initialized_) {
      device_.clear();
    }
    try {
      std::vector<MusicVoiceState> restored;
      restored.reserve(musicEvents->size());
      for (const auto &entry : *musicEvents) {
        const auto *play =
            std::get_if<schema::NativePresentationEventOption1>(&entry);
        if (!play) {
          throw std::runtime_error("Invalid music restore");
        }
        MusicVoiceState voice;
        voice.id = play->id;
        voice.assetId = play->assetId;
        voice.bus = (play->omittedFields_.test(8) || play->bus.empty())
                        ? std::string("sfx")
                        : play->bus;
        voice.volume = play->omittedFields_.test(6)
                           ? 1.0f
                           : static_cast<float>(play->volume);
        voice.loop = play->loop;
        voice.music = true;
        const auto start = play->startTick.has_value()
                               ? nonNegativeTick(*play->startTick)
                               : tick;
        voice.startTick = start;
        const auto rateIt = sampleRates_.find(voice.assetId);
        const std::uint32_t clipRate =
            rateIt != sampleRates_.end() ? rateIt->second : 48000U;
        voice.frame = static_cast<double>(tick >= start ? tick - start : 0) *
                      static_cast<double>(clipRate) / 60.0;
        voice.position = normalizePosition(play->position, is2D_);
        restored.push_back(std::move(voice));
      }
      mixer_.reset(generation, tick, restored);
    } catch (const std::exception &error) {
      diagnostic(error.what());
      mixer_.reset(generation, tick);
    }
  }
  generation_ = generation;
  tick_ = tick;
  initialized_ = true;
  pending_ = true;
  for (const auto &event : *presentationEvents) {
    if (const auto *play =
            std::get_if<schema::NativePresentationEventOption1>(&event)) {
      if (play->presentationType != "audio") {
        continue;
      }
      try {
        if (play->kind != "play" && play->kind != "stop") {
          throw std::runtime_error("Invalid audio event kind");
        }
        AudioEvent audioEvent;
        audioEvent.generation = nonNegativeTick(play->generation);
        audioEvent.tick = nonNegativeTick(play->tick);
        audioEvent.id = play->id;
        audioEvent.kind = play->kind == "stop" ? AudioEventKind::Stop
                                               : AudioEventKind::Play;
        audioEvent.assetId = play->assetId;
        audioEvent.bus = (play->omittedFields_.test(8) || play->bus.empty())
                             ? std::string("sfx")
                             : play->bus;
        audioEvent.volume = play->omittedFields_.test(6)
                                ? 1.0f
                                : static_cast<float>(play->volume);
        audioEvent.loop = play->loop;
        audioEvent.music = play->music;
        audioEvent.position = normalizePosition(play->position, is2D_);
        if (play->startTick.has_value()) {
          audioEvent.startTick = nonNegativeTick(*play->startTick);
        }
        mixer_.consume(audioEvent);
      } catch (const std::exception &error) {
        diagnostic(error.what());
      }
    } else if (const auto *stop =
                   std::get_if<schema::NativePresentationEventOption2>(
                       &event)) {
      if (stop->presentationType != "audio") {
        continue;
      }
      try {
        AudioEvent audioEvent;
        audioEvent.generation = nonNegativeTick(stop->generation);
        audioEvent.tick = nonNegativeTick(stop->tick);
        audioEvent.id = stop->id;
        audioEvent.kind = AudioEventKind::Stop;
        audioEvent.voiceId = stop->voiceId.empty() ? stop->id : stop->voiceId;
        mixer_.consume(audioEvent);
      } catch (const std::exception &error) {
        diagnostic(error.what());
      }
    }
  }
  if (listener.has_value()) {
    mixer_.setListener(*listener);
  }
}

std::vector<float> PlayerAudio::mixTick(Clock clock) {
  if (!initialized_ || (clock == Clock::Simulation && !pending_)) {
    return {};
  }
  pending_ = false;
  constexpr std::size_t framesPerTick = 48000 / 60;
  const auto frames = clock == Clock::Client ? device_.framesToRefill(framesPerTick)
                                              : framesPerTick;
  if (frames == 0) {
    return {};
  }
  auto pcm = mixer_.mix(frames);
  device_.submit(pcm);
  return pcm;
}

PlayerAudioReport PlayerAudio::reportTyped() const {
  PlayerAudioReport out;
  out.generation = generation_;
  out.tick = tick_;
  out.activeVoices = mixer_.voiceCount();
  out.device = device_.diagnosticTyped();
  out.music = mixer_.musicStateTyped();
  out.diagnostics = diagnostics_;
  return out;
}
} // namespace nodetool::game
