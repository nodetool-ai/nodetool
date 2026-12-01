#pragma once

// CPU glTF 2.0 pose & skin evaluator (Qt6::Core-independent, zero GPU dependencies).

#include "render3d/Model3dTypes.h"

#include <array>
#include <cstdint>
#include <string>
#include <vector>

namespace nt::render3d {

// Column-major 4x4 matrix multiplication: out = a * b.
Mat4 mulMat4(const Mat4& a, const Mat4& b) noexcept;

// Compose column-major T * R * S matrix (rotation is xyzw unit quaternion).
Mat4 composeTrsMat4(const std::array<float, 3>& translation,
                    const std::array<float, 4>& rotation,
                    const std::array<float, 3>& scale) noexcept;

// Decompose column-major affine matrix into translation, xyzw unit quaternion, and scale.
void decomposeTrsMat4(const Mat4& matrix,
                      std::array<float, 3>& translation,
                      std::array<float, 4>& rotation,
                      std::array<float, 3>& scale) noexcept;

// General 4x4 column-major matrix inversion. Returns false if singular.
bool invertMat4(const Mat4& m, Mat4& out) noexcept;

// Map a clip-local animation time onto mixer time (matches render3d-core.ts mixerTimeFor).
double mixerTimeFor(double timeSec, double durationSec, bool loop) noexcept;

// Evaluated node world matrices and skin joint matrices for one frame.
// Thread affinity: caller-owned, single-thread mutable state (reusable across frames
// with zero heap allocations once sized for a model).
//
// Skin joint matrices store (worldMatrix[joint] * inverseBindMatrix[j]) in world space.
// Per glTF 2.0 §3.7.3.1, skinned vertices are transformed directly by the weighted joint
// matrices into world space, ignoring the skinned mesh node's own transform.
struct Model3dPose {
    std::vector<Mat4> worldMatrices;
    std::vector<std::vector<Mat4>> skinJointMatrices;

    // Reusable per-node scratch buffers (avoid per-frame heap allocations).
    std::vector<std::array<float, 3>> scratchTranslation;
    std::vector<std::array<float, 4>> scratchRotation;
    std::vector<std::array<float, 3>> scratchScale;
    std::vector<std::uint8_t> scratchUseTrs;
    std::vector<Mat4> scratchLocalMatrices;
};

// Evaluate bind pose (rest pose with no animation applied) into `pose`.
void evaluateBindPose(const LoadedModel3d& model, Model3dPose& pose);

// Evaluate animated pose at `timeSec * speed` into `pose`.
// Matches render3d-core.ts:
// - When `clipName` is empty, evaluates ALL animations in `model.animations`.
// - When `clipName` is non-empty, evaluates every animation whose name matches `clipName`.
// - Wraps at max selected duration when `loop` is true, or clamps to [0, duration] when false.
// Returns true if `clipName` was empty or matched at least one animation; returns false
// (leaving `pose` in bind pose) when a non-empty `clipName` was not found.
bool evaluatePose(const LoadedModel3d& model,
                  double timeSec,
                  const std::string& clipName,
                  bool loop,
                  float speed,
                  Model3dPose& pose);

}  // namespace nt::render3d
