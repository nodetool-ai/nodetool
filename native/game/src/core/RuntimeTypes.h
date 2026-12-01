#pragma once
#include "NativeGameTypes.h"
#include <array>
#include <cstdint>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <variant>
#include <vector>

namespace nodetool::game {

using Vec2 = std::array<double, 2>;
using Vec3 = std::array<double, 3>;
using Quat = std::array<double, 4>;

// --- Input & Save Payloads ---

struct LoadedSaveEntry {
  std::string scope;
  std::string slot;
  schema::OpaqueJson data{"null"};
  bool operator==(const LoadedSaveEntry &) const = default;
};

struct TickInput {
  std::optional<std::variant<Vec3, schema::NativeGame2dVector>> move;
  bool jump = false;
  std::optional<schema::NativeGame2dVector> look;
  std::map<std::string, bool> actions;
  std::vector<LoadedSaveEntry> loaded;
  // Preserves any custom input keys (such as test-injected script input fields).
  std::map<std::string, schema::OpaqueJson> extras;
  bool operator==(const TickInput &) const = default;
};

struct MovementIntent {
  std::variant<Vec3, schema::NativeGame2dVector> move = Vec3{0.0, 0.0, 0.0};
  bool jump = false;
  std::map<std::string, bool> actions;
  bool operator==(const MovementIntent &) const = default;
};

// --- Runtime Entity Wrappers ---

struct RuntimeEntity3D {
  schema::NativeGameEntity authored;
  std::uint64_t spawnTick = 0;
  std::uint64_t runtimeAge = 0;
  std::optional<Vec3> velocity;
  std::optional<bool> grounded;
  std::optional<schema::NativeGame3dVisualOverride> visualOverride;
  bool operator==(const RuntimeEntity3D &) const = default;
};

struct RuntimeEntity2D {
  schema::NativeGame2dEntity authored;
  std::uint64_t spawnTick = 0;
  std::uint64_t runtimeAge = 0;
  std::optional<schema::NativeGame2dVector> velocity;
  std::optional<schema::NativeFrameEntity2DTouching> touching;
  std::optional<schema::NativeGame2dVisualOverride> visualOverride;
  std::optional<std::string> animation;
  std::optional<std::uint64_t> animationTick;
  bool operator==(const RuntimeEntity2D &) const = default;
};

using RuntimeEntity = std::variant<RuntimeEntity3D, RuntimeEntity2D>;

// --- Spatial / Physics Types ---

struct SpatialEntityState {
  std::string id;
  std::variant<schema::NativeGameTransform, schema::NativeGame2dTransform> transform;
  std::optional<std::variant<Vec3, schema::NativeGame2dVector>> velocity;
  std::optional<schema::NativeFrameEntity2DTouching> touching;
  std::optional<bool> grounded;
  bool operator==(const SpatialEntityState &) const = default;
};

struct ContactEvent {
  std::string kind = "contact";
  std::string a;
  std::string b;
  bool sensor = false;
  std::string phase;
  std::optional<double> normalX;
  std::optional<double> normalY;
  std::optional<Vec3> normal;
  bool operator==(const ContactEvent &) const = default;
};

struct SpatialQuery {
  std::string queryId;
  std::string ownerId;
  std::string kind = "raycast";
  std::variant<Vec3, schema::NativeGame2dVector> origin = Vec3{0.0, 0.0, 0.0};
  std::variant<Vec3, schema::NativeGame2dVector> direction = Vec3{0.0, 0.0, -1.0};
  double maxDistance = 100.0;
  bool operator==(const SpatialQuery &) const = default;
};

struct SpatialQueryResult {
  std::string queryId;
  std::string ownerId;
  bool hit = false;
  std::optional<std::string> entityId;
  std::optional<double> fraction;
  std::optional<double> distance;
  std::optional<std::variant<Vec3, schema::NativeGame2dVector>> position;
  std::optional<std::variant<Vec3, schema::NativeGame2dVector>> normal;
  bool operator==(const SpatialQueryResult &) const = default;
};

using PhysicsCommand = std::variant<
    schema::NativeGameScriptCommandSetPosition,
    schema::NativeGameScriptCommandSetVelocity,
    schema::NativeGameScriptCommandApplyImpulse,
    schema::NativeGame2dScriptCommandSetPosition,
    schema::NativeGame2dScriptCommandSetVelocity>;

struct PhysicsContactPair3D {
  std::uint32_t bodyA = 0;
  std::uint32_t bodyB = 0;
  bool sensor = false;
  bool operator==(const PhysicsContactPair3D &) const = default;
};

struct PhysicsSnapshot3D {
  std::map<std::string, std::uint32_t> bodyIds;
  std::uint32_t nextCharacterId = 1;
  std::vector<std::uint8_t> joltStateBytes;
  std::map<std::string, std::vector<std::uint8_t>> characterStateBytes;
  std::vector<PhysicsContactPair3D> activeContacts;
  bool operator==(const PhysicsSnapshot3D &) const = default;
};

struct PhysicsSnapshot2D {
  std::vector<RuntimeEntity2D> entities;
  std::vector<ContactEvent> contacts;
  schema::NativeGame2dVector gravity;
  double tickRate = 60.0;
  bool operator==(const PhysicsSnapshot2D &) const = default;
};

struct PhysicsSnapshot {
  std::variant<std::monostate, PhysicsSnapshot3D, PhysicsSnapshot2D> data;
  bool operator==(const PhysicsSnapshot &) const = default;
};

// --- Script Runtime Types ---

struct TimerEntry {
  std::string name;
  std::uint64_t at = 0;
  std::optional<std::uint64_t> every;
  bool operator==(const TimerEntry &) const = default;
};

struct ScriptLifecycle {
  bool start = false;
  bool started = false;
  bool sceneEnter = false;
  bool lateUpdate = false;
  bool destroy = false;
  std::vector<ContactEvent> contacts;
  bool operator==(const ScriptLifecycle &) const = default;
};

struct ScriptLimits {
  int maxCommands = 128;
  int maxTickMs = 20;
  int maxStateBytes = 65536;
  int maxTimers = 32;
  bool operator==(const ScriptLimits &) const = default;
};

struct ScriptCameraAim {
  bool valid = false;
  Vec3 position{0.0, 0.0, 0.0};
  Vec3 target{0.0, 0.0, -1.0};
  Vec3 up{0.0, 1.0, 0.0};
  Vec3 forward{0.0, 0.0, -1.0};
  double fov = 60.0;
  double near = 0.05;
  double far = 10000.0;
  double yaw = 0.0;
  double pitch = 0.0;
  bool operator==(const ScriptCameraAim &) const = default;
};

struct ScriptCall {
  std::string dimension = "3d";
  ScriptCameraAim camera;
  std::string entityId;
  std::string behaviorId;
  std::string scriptId;
  std::string source;
  std::string sourceDigest;
  std::uint64_t tick = 0;
  schema::OpaqueJson state{"{}"};
  std::map<std::string, schema::OpaqueJson> props;
  std::vector<schema::OpaqueJson> events;
  std::vector<SpatialQueryResult> queryResults;
  ScriptLifecycle lifecycle;
  std::uint32_t rngState = 1;
  std::vector<TimerEntry> timers;
  TickInput input;
  ScriptLimits limits;
};

using ScriptCommandVariant =
    std::variant<schema::NativeGameScriptCommand, schema::NativeGame2dScriptCommand>;

struct ScriptResult {
  schema::OpaqueJson state{"{}"};
  std::vector<ScriptCommandVariant> commands;
  std::uint32_t rngState = 1;
  std::vector<TimerEntry> timers;
  std::vector<std::string> logs;
  std::vector<std::string> hooks;
};

// --- Audio & Presentation Types ---

enum class AudioEventKind { Play, Stop };

struct AudioEvent {
  std::uint64_t generation = 0;
  std::uint64_t tick = 0;
  std::string id;
  AudioEventKind kind = AudioEventKind::Play;
  std::string assetId;
  std::string voiceId;
  std::string bus = "sfx";
  float volume = 1.0f;
  bool loop = false;
  bool music = false;
  std::optional<std::array<float, 3>> position;
  std::optional<std::uint64_t> startTick;
  bool operator==(const AudioEvent &) const = default;
};

struct MusicVoiceState {
  std::string id;
  std::string assetId;
  std::string bus = "sfx";
  float volume = 1.0f;
  bool loop = false;
  bool music = true;
  std::uint64_t startTick = 0;
  double frame = 0.0;
  std::optional<std::array<float, 3>> position;
  bool operator==(const MusicVoiceState &) const = default;
};

struct AudioDeviceDiagnostic {
  bool available = false;
  std::string backend = "null";
  std::uint32_t sampleRate = 48000;
  std::string error;
  std::size_t bufferedFrames = 0;
  std::uint64_t droppedFrames = 0;
  std::uint64_t underruns = 0;
  bool operator==(const AudioDeviceDiagnostic &) const = default;
};

struct PlayerAudioDiagnostic {
  std::string code = "audio";
  std::string message;
  bool operator==(const PlayerAudioDiagnostic &) const = default;
};

struct PlayerAudioReport {
  std::uint64_t generation = 0;
  std::uint64_t tick = 0;
  std::size_t activeVoices = 0;
  AudioDeviceDiagnostic device;
  std::vector<MusicVoiceState> music;
  std::vector<PlayerAudioDiagnostic> diagnostics;
  bool operator==(const PlayerAudioReport &) const = default;
};

using ParticleData3D = std::array<double, 14>;

struct ParticleEmitterSnapshot3D {
  std::string entityId;
  std::string emitterId;
  schema::NativeGameParticleEmitter definition;
  std::uint32_t random = 0;
  double time = 0.0;
  double accumulator = 0.0;
  std::uint32_t pending = 0;
  bool attached = false;
  bool playing = true;
  Vec3 position{0.0, 0.0, 0.0};
  Quat rotation{0.0, 0.0, 0.0, 1.0};
  Vec3 scale{1.0, 1.0, 1.0};
  std::vector<ParticleData3D> particles;
  bool operator==(const ParticleEmitterSnapshot3D &) const = default;
};

struct ParticleSnapshot3D {
  std::string scene;
  std::optional<std::uint64_t> tick;
  std::vector<ParticleEmitterSnapshot3D> emitters;
  bool operator==(const ParticleSnapshot3D &) const = default;
};

// --- Render & HUD Diagnostic Reports ---

struct SkyReport3D {
  std::string mode = "none";
  bool iblReady = false;
  float intensity = 1.0f;
  std::string error;
  bool operator==(const SkyReport3D &) const = default;
};

struct PostFXReport3D {
  std::string toneMapping = "none";
  std::string antialias = "none";
  bool bloom = false;
  bool vignette = false;
  bool active = false;
  bool operator==(const PostFXReport3D &) const = default;
};

struct HudLayoutBox3D {
  std::string id;
  std::string kind;
  double x = 0.0;
  double y = 0.0;
  double width = 0.0;
  double height = 0.0;
  bool visible = true;
  std::string text;
  double value = 0.0;
  double max = 100.0;
  bool operator==(const HudLayoutBox3D &) const = default;
};

struct HudLayout3D {
  double width = 1280.0;
  double height = 720.0;
  std::vector<HudLayoutBox3D> nodes;
  bool operator==(const HudLayout3D &) const = default;
};

struct RenderReport {
  std::string backend;
  std::string dimension;
  std::uint64_t tick = 0;
  std::size_t drawCalls = 0;
  std::size_t entitiesRendered = 0;
  std::size_t decalsRendered = 0;
  std::size_t particleBatches = 0;
  std::optional<SkyReport3D> sky;
  std::optional<PostFXReport3D> postfx;
  std::string error;
  std::map<std::string, schema::OpaqueJson> extras;
  bool operator==(const RenderReport &) const = default;
};

// --- Session Snapshot ---

struct SessionSnapshot {
  std::uint64_t tick = 0;
  std::uint64_t generation = 1;
  std::uint32_t rngState = 1;
  std::uint32_t seed = 1;
  std::string sceneId;
  std::vector<RuntimeEntity> entities;
  std::map<std::string, schema::OpaqueJson> states;
  std::map<std::string, std::vector<TimerEntry>> timers;
  std::map<std::string, bool> started;
  std::vector<schema::OpaqueJson> events;
  std::vector<ContactEvent> contacts;
  std::vector<SpatialQueryResult> queries;
  TickInput previousInput;
  std::vector<RuntimeEntity> removed;
  std::vector<MusicVoiceState> music;
  double score = 0.0;
  std::set<std::string> usedIds;
  PhysicsSnapshot physics;
  std::optional<std::pair<double, double>> cameraYawPitch;
  std::map<std::string, std::map<std::string, schema::OpaqueJson>> uiOverrides;
  std::optional<ParticleSnapshot3D> particlePresentation;
  bool operator==(const SessionSnapshot &) const = default;
};

} // namespace nodetool::game
