#pragma once

// Pure 3D camera math matching packages/timeline/src/model3d.ts and
// packages/video-nodes/src/nodes/model3d/render3d-core.ts.
// Right-handed Y-up coordinate system, column-major 4x4 matrices,
// OpenGL / Three.js [-1, 1] clip-space Z (Phase 2 QRhi applies clipSpaceCorrMatrix).
// All functions are pure and stateless (thread-safe).

#include "model/generated/TimelineSchema.h"
#include "render3d/Model3dTypes.h"
#include "render3d/PoseEvaluator.h"
#include "scene/Animation.h"

#include <array>
#include <string>

namespace nt::render3d {

inline constexpr double kDefaultFreeCameraPosition[3] = {0.0, 1.6, 5.0};
inline constexpr double kDefaultFreeCameraTarget[3] = {0.0, 1.0, 0.0};
inline constexpr double kSensorHeightMm = 24.0;

// Folded camera parameters for one rendered frame.
// Value type (immutable once passed to renderer; thread-safe for concurrent reads).
struct ResolvedCamera3d {
    schema::ClipModel3DCameraMode mode = schema::ClipModel3DCameraMode::Orbit;
    double azimuthDeg = 0.0;
    double elevationDeg = 0.0;
    double fovDeg = 45.0;
    double zoom = 1.0;
    std::array<double, 3> targetOffset{0.0, 0.0, 0.0};
    std::string sceneCameraName;
    std::array<double, 3> position{0.0, 1.6, 5.0};
    std::array<double, 3> target{0.0, 1.0, 0.0};
    double rollDeg = 0.0;
};

// Unit-length camera basis axes in right-handed Y-up world space.
// Value type (thread-safe).
struct CameraBasis3d {
    std::array<double, 3> forward{0.0, 0.0, -1.0};
    std::array<double, 3> right{1.0, 0.0, 0.0};
    std::array<double, 3> up{0.0, 1.0, 0.0};
};

// Orbit framing distance and clip planes.
// Value type (thread-safe).
struct OrbitFraming3d {
    double distance = 1.0;
    double nearPlane = 1e-4;
    double farPlane = 100.0;
};

// Free camera clip planes.
// Value type (thread-safe).
struct ClipPlanes3d {
    double nearPlane = 1e-4;
    double farPlane = 100.0;
};

// Camera matrices and metadata for one rendered frame.
// Value type (thread-safe).
struct CameraMatrices3d {
    Mat4 view = identityMat4();
    Mat4 projection = identityMat4();
    std::array<float, 3> eye{0.0f, 0.0f, 0.0f};
    std::array<float, 3> target{0.0f, 0.0f, 0.0f};
    float nearPlane = 0.01f;
    float farPlane = 100.0f;
    bool perspective = true;
    bool valid = true;
};

// View-axis linear depth range of the model's bounding box (for depth pass).
// Value type (thread-safe).
struct DepthRange3d {
    float nearDepth = 1e-3f;
    float farDepth = 1.0f;
    bool valid = false;
};

// Fold the 11 animated camera channels from `sample` onto the authored `ClipModel3DCamera`.
ResolvedCamera3d resolveModel3dCamera(const schema::ClipModel3DCamera& authored,
                                      const scene::AnimationSample& sample);

// Distance and clip planes fitting a bounding sphere of `radius` with `fovDeg`, `aspect`, `zoom`.
OrbitFraming3d computeOrbitFraming(double radius, double fovDeg, double aspect, double zoom) noexcept;

// Spherical-to-cartesian orbit offset from look-at target (azimuth 0 sits on +Z looking down -Z).
std::array<double, 3> orbitOffset(double azimuthDeg, double elevationDeg, double distance) noexcept;

// Convert an orbit camera to a visually identical free camera, preserving orbit fields.
// Cameras not in orbit mode are returned unchanged.
ResolvedCamera3d orbitCameraToFree(const ResolvedCamera3d& cam,
                                   const Model3dBounds& bounds,
                                   double aspect) noexcept;

// Orthonormal world-space basis for a free camera at `position` looking at `target`, rolled by `rollDeg`.
CameraBasis3d freeCameraBasis(const std::array<double, 3>& position,
                              const std::array<double, 3>& target,
                              double rollDeg = 0.0) noexcept;

// Clip planes for a free camera from eye distance to bounding-sphere center and radius.
ClipPlanes3d computeFreeClipPlanes(double distanceToCenter, double radius) noexcept;
ClipPlanes3d computeFreeClipPlanes(const std::array<double, 3>& position,
                                   const Model3dBounds& bounds) noexcept;

// Compute view/projection matrices for orbit, free, and glTF scene cameras.
CameraMatrices3d computeOrbitCameraMatrices(const ResolvedCamera3d& cam,
                                            const Model3dBounds& bounds,
                                            double aspect) noexcept;

CameraMatrices3d computeFreeCameraMatrices(const ResolvedCamera3d& cam,
                                           const Model3dBounds& bounds,
                                           double aspect) noexcept;

CameraMatrices3d computeSceneCameraMatrices(const LoadedModel3d& model,
                                            const Model3dPose& pose,
                                            const std::string& camName,
                                            const Model3dBounds& bounds,
                                            double aspect) noexcept;

// Compute padded linear camera-space depth range of `bounds` under `viewMatrix`
// (matches render3d-core.ts boxViewZ + depthRangeFromViewZ).
DepthRange3d computeDepthRange(const Mat4& viewMatrix, const Model3dBounds& bounds) noexcept;

// 24 mm vertical sensor lens conversions (matches packages/timeline/src/model3d.ts).
double focalLengthMmToFovDeg(double focalLengthMm) noexcept;
double fovDegToFocalLengthMm(double fovDeg) noexcept;

}  // namespace nt::render3d
