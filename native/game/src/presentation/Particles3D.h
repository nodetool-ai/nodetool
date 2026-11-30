#pragma once
#include "core/RuntimeTypes.h"
#include "document/Schema.h"
#include <cstdint>
#include <memory>
#include <span>
#include <vector>

namespace nodetool::game {
// Simulation thread only.
class ParticlePresentation3D {
public:
  explicit ParticlePresentation3D(std::uint32_t seed = 1);
  ~ParticlePresentation3D();
  void stepTyped(const schema::NativeFrame3D &frame,
                 std::span<const schema::NativePresentationEvent> emissions);
  std::vector<schema::NativeGameParticleSample> frameTyped() const;
  ParticleSnapshot3D snapshotTyped() const;
  void restoreTyped(const ParticleSnapshot3D &saved);

  void step(const Json &frame, const Json &emissions);
  Json frame() const;
  Json snapshot() const;
  void restore(const Json &saved);

private:
  struct State;
  std::unique_ptr<State> state_;
};
} // namespace nodetool::game
