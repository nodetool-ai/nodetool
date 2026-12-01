#pragma once

// Pure C++20 port of packages/timeline/src/model3dCameraMoves.ts and the
// orbit/free camera conversion math from packages/timeline/src/model3d.ts.
// Self-contained (no dependency on render3d headers) so timeline_core and
// tests can use it anywhere.
//
// Thread affinity: immutable data and pure functions. Any thread.

#include <QString>
#include <QStringList>

#include <array>
#include <optional>
#include <vector>

namespace nt::keyframes {

using Model3dVec3 = std::array<double, 3>;

inline constexpr Model3dVec3 kDefaultFreeCameraPosition{0.0, 1.6, 5.0};
inline constexpr Model3dVec3 kDefaultFreeCameraTarget{0.0, 1.0, 0.0};
inline constexpr double kModel3dSensorHeightMm = 24.0;
inline constexpr int kModel3dCameraMoveSamples = 24;
inline constexpr double kModel3dMaxDollyFraction = 0.95;

struct Model3dFreeCameraPose {
    Model3dVec3 position = kDefaultFreeCameraPosition;
    Model3dVec3 target = kDefaultFreeCameraTarget;
    double rollDeg = 0.0;
    double fovDeg = 35.0;
};

struct Model3dCameraBasis {
    Model3dVec3 forward{0.0, 0.0, -1.0};
    Model3dVec3 right{1.0, 0.0, 0.0};
    Model3dVec3 up{0.0, 1.0, 0.0};
};

struct Model3dOrbitCamera {
    double azimuthDeg = 45.0;
    double elevationDeg = 25.0;
    double fovDeg = 35.0;
    double zoom = 1.0;
    Model3dVec3 targetOffset{0.0, 0.0, 0.0};
};

struct Model3dOrbitFit {
    Model3dVec3 center{0.0, 0.0, 0.0};
    double radius = 1.0;
    double aspect = 16.0 / 9.0;
};

struct Model3dOrbitFraming {
    double distance = 1.0;
    double nearPlane = 0.01;
    double farPlane = 100.0;
};

enum class Model3dCameraMoveId {
    Pan,
    Tilt,
    Orbit,
    PushIn,
    Truck,
    Crane,
    Pedestal,
    Zoom,
    DollyZoom,
    Dutch,
};

enum class Model3dCameraMoveUnit {
    Degrees,
    Distance,
    Factor,
};

struct Model3dCameraMoveSpec {
    Model3dCameraMoveId id;
    QString idString;
    QString label;
    Model3dCameraMoveUnit unit;
    double defaultAmount = 0.0;
    QString describe;
    QStringList properties;
    bool sampled = false;
};

struct Model3dCameraMoveKeyframe {
    // Normalized time 0..1 within the move span.
    double t = 0.0;
    // Clip-relative time in milliseconds: startMs + t * (endMs - startMs).
    double atMs = 0.0;
    // Additive offset from the move's start pose.
    double value = 0.0;
    // Easing name for the arriving segment; empty for linear.
    QString easing;
};

struct Model3dCameraMoveCurve {
    QString property;
    std::vector<Model3dCameraMoveKeyframe> keyframes;
};

// Pure camera math matching packages/timeline/src/model3d.ts.
Model3dCameraBasis model3dFreeCameraBasis(const Model3dVec3& position, const Model3dVec3& target, double rollDeg = 0.0);
double focalLengthMmToFovDeg(double focalLengthMm);
double fovDegToFocalLengthMm(double fovDeg);
Model3dOrbitFraming computeModel3dOrbitFraming(double radius, double fovDeg, double aspect, double zoom);
Model3dVec3 model3dOrbitOffset(double azimuthDeg, double elevationDeg, double distance);
Model3dFreeCameraPose orbitCameraToFree(const Model3dOrbitCamera& orbit, const Model3dOrbitFit& fit);

// All 10 camera move presets matching MODEL3D_CAMERA_MOVES in model3dCameraMoves.ts.
const std::vector<Model3dCameraMoveSpec>& model3dCameraMoveSpecs();
std::optional<Model3dCameraMoveId> model3dCameraMoveIdFromString(const QString& moveId);
const Model3dCameraMoveSpec* model3dCameraMoveSpec(Model3dCameraMoveId id);
const Model3dCameraMoveSpec* model3dCameraMoveSpec(const QString& moveId);

// Pose at progress in [0, 1] along a camera move.
Model3dFreeCameraPose model3dCameraMovePoseAt(Model3dCameraMoveId move, const Model3dFreeCameraPose& start,
                                              double progress, std::optional<double> amount = std::nullopt);

// Keyframe curves for one camera move spanning [startMs, endMs].
// Values are additive offsets from startPose (0 at startMs).
// Returns an empty vector if moveId is unknown or endMs <= startMs.
std::vector<Model3dCameraMoveCurve> model3dCameraMoveCurves(
    Model3dCameraMoveId move, const Model3dFreeCameraPose& startPose, double startMs, double endMs,
    std::optional<double> amount = std::nullopt, const QString& easing = QStringLiteral("linear"),
    int samples = kModel3dCameraMoveSamples);

std::vector<Model3dCameraMoveCurve> model3dCameraMoveCurves(
    const QString& moveId, const Model3dFreeCameraPose& startPose, double startMs, double endMs,
    std::optional<double> amount = std::nullopt, const QString& easing = QStringLiteral("linear"),
    int samples = kModel3dCameraMoveSamples);

}  // namespace nt::keyframes
