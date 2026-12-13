#pragma once
// Thread affinity: single simulation thread only.

#include "NativeGameTypes.h"
#include "core/RuntimeTypes.h"
#include "document/Document.h"
#include "physics/SpatialWorld.h"
#include "presentation/Particles3D.h"
#include "scene/SceneRegistry.h"
#include "scripts/ScriptHost.h"
#include <array>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::game {
// Thread affinity: single simulation thread only.
class Session {
public:
  using PlayerEvent = PlayerLifecycleEvent;

  static std::string_view buildIdentity() noexcept;
  explicit Session(Json document, std::uint32_t seed = 1);
  explicit Session(schema::NativeGameDocument document, std::uint32_t seed = 1);

  schema::NativeFrame stepTyped(const TickInput &input = {});
  schema::NativeFrame stepMultiplayerTyped(const MultiplayerTickInput &input);
  SessionInspection inspectTyped() const;
  schema::NativeFrame frameTyped() const;
  schema::NativeFrame frameForPlayerTyped(PlayerId viewer) const;
  SessionSnapshot snapshotTyped() const;
  void restoreTyped(const SessionSnapshot &saved);
  void reloadTyped(schema::NativeGameDocument document);

  PlayerId joinPlayer(std::optional<std::uint32_t> requestedSlot = std::nullopt);
  void disconnectPlayer(PlayerId id);
  void resumePlayer(PlayerId id);
  std::vector<PlayerId> expireDisconnectedPlayers();
  const std::map<PlayerId, PlayerRosterEntry> &roster() const noexcept { return roster_; }
  std::optional<PlayerId> ownerOfEntity(std::string_view entityId) const noexcept;
  std::optional<Vec3> angularVelocityTyped(std::string_view entityId) const noexcept;
  // Immutable Luau state for typed simulation consumers on this thread.
  ScriptValuePtr behaviorState(std::string_view entityId, const std::string &behaviorId) const;
  void setEntityOwner(const std::string &entityId, PlayerId owner);
  std::uint32_t matchEpoch() const noexcept { return matchEpoch_; }
  void setPlayerUiOverride(PlayerId playerId, const std::string &widgetId,
                           const UiWidgetOverride &patch);
  void addPlayerScore(PlayerId playerId, double delta);
  void setPlayerScore(PlayerId playerId, double score);

  Json step(const Json &input = Json::object());
  Json inspect() const;
  Json frame() const;
  std::uint64_t generation() const;
  void recordTimings(bool enabled) noexcept { recordTimings_ = enabled; }
  const TickTimings &timingsTyped() const noexcept { return timings_; }
  Json timings() const;
  Json snapshot() const;
  bool irrecoverable() const noexcept { return irrecoverable_; }
  std::uint64_t luauHotPathJsonParses() const noexcept { return scripts_.luauHotPathJsonParses(); }
  std::uint64_t luauHotPathJsonStringifies() const noexcept {
    return scripts_.luauHotPathJsonStringifies();
  }
  void resetLuauHotPathStats() noexcept { scripts_.resetLuauHotPathStats(); }
  std::string_view luauExecutionMode() const noexcept { return scripts_.luauExecutionMode(); }
  std::uint64_t luauCodeGenCompiledFunctions() const noexcept {
    return scripts_.luauCodeGenCompiledFunctions();
  }
  std::uint64_t luauCodeGenCodeBytes() const noexcept { return scripts_.luauCodeGenCodeBytes(); }
  std::uint64_t luauCodeGenExecutedCalls() const noexcept {
    return scripts_.luauCodeGenExecutedCalls();
  }
  void restore(const Json &saved);
  void reload(Json document);

private:
  struct ScriptSource {
    std::string source;
    std::string digest;
    ScriptLanguage language = ScriptLanguage::Js;
    ValidatedProgram program;
  };
  struct RuntimeEvent {
    schema::NativeGameEvent event;
    ScriptValuePtr value;
    ScriptValuePtr emitDataValue;
  };
  struct InternalCheckpoint {
    std::uint64_t tick = 0;
    std::uint64_t generation = 1;
    std::uint32_t rngState = 1;
    std::uint32_t seed = 1;
    std::string sceneId;
    std::optional<SceneRegistry> registry;
    std::vector<ContactEvent> contacts;
    std::vector<SpatialQueryResult> queries;
    TickInput previousInput;
    std::vector<RuntimeEntity> removed;
    double score = 0.0;
    std::set<std::string> usedIds;
    PhysicsSnapshot physics;
    std::optional<std::pair<double, double>> cameraYawPitch;
    std::map<std::string, UiWidgetOverride> uiOverrides;
    std::optional<ParticleSnapshot3D> particlePresentation;
    std::vector<RuntimeEvent> events;
    std::vector<schema::NativePresentationEvent> music;
    std::map<PlayerId, PlayerRosterEntry> roster;
    std::map<std::string, PlayerId, std::less<>> entityOwners;
    std::map<std::string, Vec3, std::less<>> angularVelocities;
    std::uint32_t nextPlayerId = 1;
    std::uint32_t matchEpoch = 1;
    std::vector<PlayerLifecycleEvent> pendingPlayerEvents;
  };
  struct ResolvedPlayerInvocation {
    PlayerId ownerPlayerId = kNoPlayerId;
    std::uint32_t ownerSpawnSlot = 0;
    std::string ownerTeam;
    bool hasMultiplayerInput = false;
    bool jumpEdge = false;
    std::map<std::string, bool> actionEdges;
    std::vector<std::string> justPressed;
    ScriptCameraAim cameraAim;
  };

  schema::NativeGameDocument typedDocument_;
  bool is2D_ = false;
  std::optional<schema::NativeGameFirstPersonCamera> firstPersonCamera_;
  std::optional<std::pair<double, double>> cameraYawPitch_;
  ScriptCameraAim scriptCamera_;

  SceneRegistry registry_;
  // Lazily synchronized flat read-only view for SpatialWorld / ScriptWorld /
  // Document spawn validation boundaries (derived strictly from registry_).
  mutable std::vector<RuntimeEntity> entityView_;
  mutable bool entityViewDirty_ = true;

  std::vector<schema::NativePresentationEvent> music_;
  std::vector<schema::NativeSaveRequest> hostRequests_;
  std::map<std::string, UiWidgetOverride> uiOverrides_;
  std::unique_ptr<ParticlePresentation3D> particlePresentation_;
  std::vector<RuntimeEvent> events_;
  std::vector<schema::NativePresentationEvent> presentation_;
  std::vector<ContactEvent> contacts_;
  std::vector<SpatialQueryResult> queries_;
  TickInput previousInput_;
  std::vector<RuntimeEntity> removed_;
  std::vector<schema::NativeFrame2DLogsItem> logs_;

  std::string sceneId_;
  std::uint64_t tick_ = 0, generation_ = 1;
  std::uint32_t rng_ = 1;
  std::uint32_t seed_ = 1;
  // Session-scoped spawned/authored ID history (never stored on SceneRegistry).
  std::set<std::string> usedIds_;
  double score_ = 0;
  bool faulted_ = false;
  bool irrecoverable_ = false;
  std::unique_ptr<SpatialWorld> physics_;
  ScriptHost scripts_;
  std::array<std::uint8_t, 32> snapshotKey_;
  mutable std::string documentDigest_, manifestDigest_;
  bool recordTimings_ = false;
  TickTimings timings_;
  std::map<std::string, ScriptSource> sources_;
  bool anyScriptHasLateUpdate_ = false;
  std::map<std::string, std::size_t> authoredOrderSeed_;
  std::string authoredOrderSceneId_;

  // Multiplayer match state (simulation thread only; deterministic PlayerId/entityId ordering).
  std::map<PlayerId, PlayerRosterEntry> roster_;
  std::map<std::string, PlayerId, std::less<>> entityOwners_;
  std::map<std::string, Vec3, std::less<>> angularVelocities_;
  std::uint32_t nextPlayerId_ = 1;
  std::uint32_t matchEpoch_ = 1;
  std::vector<PlayerLifecycleEvent> pendingPlayerEvents_;

  static RuntimeEvent makeRuntimeEvent(schema::NativeGameEvent ev,
                                       ScriptValuePtr emitDataValue = nullptr);
  static schema::NativeGameEvent materializeNativeEvent(const RuntimeEvent &re);
  static std::vector<schema::NativeGameEvent>
  materializeNativeEvents(const std::vector<RuntimeEvent> &events);
  static int compareRuntimeEvent(const RuntimeEvent &a, const RuntimeEvent &b) noexcept;

  struct ViewerCameraResolution3D {
    std::string activeCameraId;
    schema::NativeGameFixedCamera fallbackCamera;
    bool applyViewerYawPitchAfterResolve = false;
    std::optional<std::pair<double, double>> explicitFirstPersonYawPitch;
  };

  void adopt(Session &candidate) noexcept;
  void requireRecoverable() const;
  void createSpatialWorld(bool installAuthoredJoints = true);
  void openScene(const std::string &id);
  void insertEntitiesIntoRegistry(std::span<const RuntimeEntity> entities);
  RuntimeEntity3D materializeEntity3D(entt::entity entity) const;
  RuntimeEntity2D materializeEntity2D(entt::entity entity) const;
  RuntimeEntity materializeEntity(entt::entity entity) const;
  std::vector<RuntimeEntity> materializeAllEntities(bool includePendingDestroy = false) const;
  std::span<const RuntimeEntity> ensureEntityView() const;
  void cacheAuthoredOrder(const std::string &sceneId, std::span<const RuntimeEntity> entities);
  void restoreUnchecked(const Json &saved);
  void restoreTypedUnchecked(const SessionSnapshot &saved);
  void restoreInternalCheckpoint(InternalCheckpoint &checkpoint);
  InternalCheckpoint captureInternalCheckpoint() const;
  Json captureCheckpoint() const;
  schema::NativeFrame stepInternal(const TickInput *singleInput,
                                   const MultiplayerTickInput *multiInput);
  std::optional<schema::NativeGameMultiplayerConfig> multiplayerConfig() const noexcept;
  std::uint32_t maxPlayersLimit() const noexcept;
  std::uint64_t reconnectGraceTicks() const noexcept;
  std::optional<std::string> findEntityCamera3D(entt::entity root) const;
  void rebindRosterForCurrentScene();
  schema::NativeFrame baseFrameTyped(bool skipCosmetics = false,
                                     const PlayerRosterEntry *viewer = nullptr) const;
  schema::NativeGameFixedCamera resolveFixedCamera3D() const;
  schema::NativeGameFixedCamera resolveFirstPersonCameraForEntity3D(
      std::string_view targetId, const std::optional<std::pair<double, double>> &yawPitch) const;
  ViewerCameraResolution3D resolveViewerCameraInput3D(const PlayerRosterEntry *viewer) const;
  ScriptCameraAim resolveCameraAimTyped() const;
  ScriptCameraAim resolveCameraAimForPlayerTyped(const PlayerRosterEntry &entry) const;
  ScriptResult invokeTyped(entt::entity entity, const std::string &entityId,
                           const schema::NativeGameBehavior &behavior, const TickInput &input,
                           const ScriptWorld &world, const ScriptLifecycle &lifecycle,
                           const ResolvedPlayerInvocation *playerContext = nullptr);
};
} // namespace nodetool::game
