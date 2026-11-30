#pragma once
#include "NativeGameTypes.h"
#include "core/RuntimeTypes.h"
#include "document/Document.h"
#include "physics/SpatialWorld.h"
#include "presentation/Particles3D.h"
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
class Session {
public:
  static std::string_view buildIdentity() noexcept;
  explicit Session(Json document, std::uint32_t seed = 1);
  explicit Session(schema::NativeGameDocument document, std::uint32_t seed = 1);

  schema::NativeFrame stepTyped(const TickInput &input = {});
  schema::NativeFrame frameTyped() const;
  SessionSnapshot snapshotTyped() const;
  void restoreTyped(const SessionSnapshot &saved);
  void reloadTyped(schema::NativeGameDocument document);

  Json step(const Json &input = Json::object());
  Json inspect() const;
  Json frame() const;
  std::uint64_t generation() const;
  void recordTimings(bool enabled) noexcept { recordTimings_ = enabled; }
  const Json &timings() const noexcept { return timings_; }
  Json snapshot() const;
  bool irrecoverable() const noexcept { return irrecoverable_; }
  void restore(const Json &saved);
  void reload(Json document);

private:
  struct ScriptSource {
    std::string source;
    std::string digest;
  };
  struct InternalCheckpoint {
    SessionSnapshot snapshot;
    std::vector<schema::NativeGameEvent> events;
    std::vector<schema::NativePresentationEvent> music;
  };

  Json document_;
  schema::NativeGameDocument typedDocument_;
  bool is2D_ = false;
  std::optional<schema::NativeGameFirstPersonCamera> firstPersonCamera_;
  std::optional<std::pair<double, double>> cameraYawPitch_;
  ScriptCameraAim scriptCamera_;

  std::vector<RuntimeEntity> entities_;
  std::map<std::string, schema::OpaqueJson> states_;
  std::map<std::string, std::vector<TimerEntry>> timers_;
  std::map<std::string, bool> started_;
  std::vector<schema::NativePresentationEvent> music_;
  std::vector<schema::NativeSaveRequest> hostRequests_;
  std::map<std::string, std::map<std::string, schema::OpaqueJson>> uiOverrides_;
  std::unique_ptr<ParticlePresentation3D> particlePresentation_;
  std::vector<schema::NativeGameEvent> events_;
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
  std::set<std::string> usedIds_;
  double score_ = 0;
  bool faulted_ = false;
  bool irrecoverable_ = false;
  std::unique_ptr<SpatialWorld> physics_;
  ScriptHost scripts_;
  std::array<std::uint8_t, 32> snapshotKey_;
  std::string documentDigest_, manifestDigest_;
  bool recordTimings_ = false;
  Json timings_ = Json::object();
  std::map<std::string, ScriptSource> sources_;
  std::map<std::string, std::size_t> authoredOrderSeed_;
  std::string authoredOrderSceneId_;

  void adopt(Session &candidate) noexcept;
  void requireRecoverable() const;
  void createSpatialWorld();
  void openScene(const std::string &id);
  void cacheAuthoredOrder(const std::string &sceneId,
                          std::span<const RuntimeEntity> entities);
  void restoreUnchecked(const Json &saved);
  void restoreTypedUnchecked(const SessionSnapshot &saved);
  void restoreInternalCheckpoint(const InternalCheckpoint &checkpoint);
  InternalCheckpoint captureInternalCheckpoint() const;
  Json captureCheckpoint() const;
  schema::NativeFrame baseFrameTyped() const;
  schema::NativeGameFixedCamera resolveFixedCamera3D() const;
  ScriptCameraAim resolveCameraAimTyped() const;
  ScriptResult invokeTyped(const std::string &entityId,
                           const schema::NativeGameBehavior &behavior,
                           const TickInput &input,
                           const ScriptWorld &world,
                           const ScriptLifecycle &lifecycle);
};
} // namespace nodetool::game
