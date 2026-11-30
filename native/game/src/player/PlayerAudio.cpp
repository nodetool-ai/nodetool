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

schema::NativeGameDocument
documentFromLegacyJson(const nlohmann::json &document) {
  const bool is2D = document.value("dimension", std::string("3d")) == "2d";
  if (is2D) {
    schema::NativeGame2dDocument doc;
    doc.dimension = "2d";
    if (document.contains("assets") && document.at("assets").is_array()) {
      for (const auto &asset : document.at("assets")) {
        if (!asset.is_object() ||
            asset.value("kind", std::string{}) != "audio") {
          continue;
        }
        schema::NativeGame2dAsset entry;
        entry.id = asset.value("id", std::string{});
        entry.kind = schema::NativeGameAssetKind::Audio;
        doc.assets.push_back(std::move(entry));
      }
    }
    return doc;
  }
  schema::NativeGame3dDocument doc;
  doc.dimension = "3d";
  if (document.contains("assets") && document.at("assets").is_array()) {
    for (const auto &asset : document.at("assets")) {
      if (!asset.is_object() ||
          asset.value("kind", std::string{}) != "audio") {
        continue;
      }
      schema::NativeGameAsset entry;
      entry.id = asset.value("id", std::string{});
      entry.kind = schema::NativeGameAssetKind::Audio;
      doc.assets.push_back(std::move(entry));
    }
  }
  return doc;
}

schema::NativePresentationEventOption1Position
positionFromLegacyJson(const nlohmann::json &pos) {
  if (pos.is_array() && pos.size() == 3 && pos[0].is_number() &&
      pos[1].is_number() && pos[2].is_number()) {
    return std::array<double, 3>{pos[0].get<double>(), pos[1].get<double>(),
                                 pos[2].get<double>()};
  }
  if (pos.is_object() && pos.contains("x") && pos.contains("y") &&
      pos.at("x").is_number() && pos.at("y").is_number()) {
    schema::NativeGame2dVector v;
    v.x = pos.at("x").get<double>();
    v.y = pos.at("y").get<double>();
    return v;
  }
  return schema::OpaqueJson{"invalid"};
}

schema::NativePresentationEvent
audioEventFromLegacyJson(const nlohmann::json &event, bool forMusic) {
  if (!event.is_object()) {
    return schema::OpaqueJson{"invalid"};
  }
  const auto kind = event.value("kind", std::string(forMusic ? "play" : ""));
  if (!forMusic && kind == "stop") {
    schema::NativePresentationEventOption2 stop;
    stop.generation = event.value("generation", std::int64_t{0});
    stop.tick = event.value("tick", std::int64_t{0});
    stop.id = event.value("id", std::string{});
    stop.presentationType = event.value("presentationType", std::string("audio"));
    stop.kind = "stop";
    stop.voiceId = event.value("voiceId", stop.id);
    return stop;
  }
  schema::NativePresentationEventOption1 play;
  play.omittedFields_.set();
  if (event.contains("generation") && event.at("generation").is_number()) {
    play.generation = event.at("generation").get<std::int64_t>();
    play.omittedFields_.reset(0);
  }
  if (event.contains("tick") && event.at("tick").is_number()) {
    play.tick = event.at("tick").get<std::int64_t>();
    play.omittedFields_.reset(1);
  }
  if (event.contains("id") && event.at("id").is_string()) {
    play.id = event.at("id").get<std::string>();
    play.omittedFields_.reset(2);
  }
  play.presentationType =
      event.value("presentationType", std::string(forMusic ? "audio" : ""));
  play.omittedFields_.reset(3);
  play.kind = kind;
  play.omittedFields_.reset(4);
  if (event.contains("assetId") && event.at("assetId").is_string()) {
    play.assetId = event.at("assetId").get<std::string>();
    play.omittedFields_.reset(5);
  }
  if (event.contains("volume") && event.at("volume").is_number()) {
    play.volume = event.at("volume").get<double>();
    play.omittedFields_.reset(6);
  }
  if (event.contains("loop") && event.at("loop").is_boolean()) {
    play.loop = event.at("loop").get<bool>();
    play.omittedFields_.reset(7);
  }
  if (event.contains("bus") && event.at("bus").is_string()) {
    play.bus = event.at("bus").get<std::string>();
    play.omittedFields_.reset(8);
  }
  if (event.contains("music") && event.at("music").is_boolean()) {
    play.music = event.at("music").get<bool>();
    play.omittedFields_.reset(9);
  } else if (forMusic) {
    play.music = true;
    play.omittedFields_.reset(9);
  }
  if (event.contains("position") && !event.at("position").is_null()) {
    play.position = positionFromLegacyJson(event.at("position"));
  }
  if (event.contains("startTick") && event.at("startTick").is_number()) {
    play.startTick = event.at("startTick").get<std::int64_t>();
  }
  return play;
}

schema::NativeFrame frameFromLegacyJson(const nlohmann::json &frame,
                                        bool is2D) {
  const auto generation = frame.value("generation", std::int64_t{0});
  const auto tick = frame.value("tick", std::int64_t{0});
  std::vector<schema::NativePresentationEvent> music;
  if (frame.contains("music")) {
    if (frame.at("music").is_array()) {
      music.reserve(frame.at("music").size());
      for (const auto &entry : frame.at("music")) {
        music.push_back(audioEventFromLegacyJson(entry, true));
      }
    } else {
      music.push_back(schema::OpaqueJson{"invalid"});
    }
  }
  std::vector<schema::NativePresentationEvent> events;
  if (frame.contains("presentationEvents") &&
      frame.at("presentationEvents").is_array()) {
    for (const auto &event : frame.at("presentationEvents")) {
      if (!event.is_object() ||
          event.value("presentationType", std::string{}) != "audio") {
        continue;
      }
      events.push_back(audioEventFromLegacyJson(event, false));
    }
  }
  if (is2D) {
    schema::NativeFrame2D out;
    out.omittedFields_.set();
    out.generation = generation;
    out.omittedFields_.reset(1);
    out.tick = tick;
    out.omittedFields_.reset(0);
    out.music = std::move(music);
    out.omittedFields_.reset(7);
    out.presentationEvents = std::move(events);
    out.omittedFields_.reset(4);
    if (frame.contains("camera") && frame.at("camera").is_object()) {
      const auto &camera = frame.at("camera");
      out.camera.x = camera.value("x", 0.0);
      out.camera.y = camera.value("y", 0.0);
      out.omittedFields_.reset(16);
    }
    return out;
  }
  schema::NativeFrame3D out;
  out.omittedFields_.set();
  out.generation = generation;
  out.omittedFields_.reset(1);
  out.tick = tick;
  out.omittedFields_.reset(0);
  out.music = std::move(music);
  out.omittedFields_.reset(7);
  out.presentationEvents = std::move(events);
  out.omittedFields_.reset(4);
  if (frame.contains("camera") && frame.at("camera").is_object()) {
    const auto &camera = frame.at("camera");
    if (camera.contains("position") && camera.at("position").is_array() &&
        camera.at("position").size() == 3) {
      schema::NativeGameFixedCamera fixed;
      fixed.position = {camera.at("position")[0].get<double>(),
                        camera.at("position")[1].get<double>(),
                        camera.at("position")[2].get<double>()};
      out.camera = fixed;
      out.omittedFields_.reset(17);
    } else {
      out.camera = schema::NativeFrame3DCameraOption1{};
      out.omittedFields_.reset(17);
    }
  }
  return out;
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
  const auto dev = device_.diagnosticTyped();
  if (!dev.available) {
    diagnostic(dev.error.empty() ? std::string("Audio output unavailable")
                                 : dev.error);
  }
}

PlayerAudio::PlayerAudio(PreparedAssets &assets, const nlohmann::json &document,
                         bool nullDevice)
    : PlayerAudio(assets, documentFromLegacyJson(document), nullDevice) {}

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
    device_.clear();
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

void PlayerAudio::consumeFrame(const nlohmann::json &frame) {
  consumeFrameTyped(frameFromLegacyJson(frame, is2D_));
}

std::vector<float> PlayerAudio::mixTick() {
  if (!pending_) {
    return {};
  }
  pending_ = false;
  auto pcm = mixer_.mix(800);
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

nlohmann::json PlayerAudio::report() const {
  const auto r = reportTyped();
  nlohmann::json diagnostics = nlohmann::json::array();
  for (const auto &entry : r.diagnostics) {
    diagnostics.push_back({{"code", entry.code}, {"message", entry.message}});
  }
  return {{"device", device_.diagnostic()},
          {"diagnostics", std::move(diagnostics)},
          {"voices", r.activeVoices},
          {"music", mixer_.musicState()}};
}
} // namespace nodetool::game
