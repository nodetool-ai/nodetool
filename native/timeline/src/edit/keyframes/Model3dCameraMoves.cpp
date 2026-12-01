#include "Model3dCameraMoves.h"

#include "scene/Animation.h"

#include <algorithm>
#include <cmath>
#include <numbers>

namespace nt::keyframes {
namespace {

constexpr double kDegToRad = std::numbers::pi / 180.0;
constexpr double kMaxTiltElevationDeg = 89.0;
constexpr double kMinFovDeg = 1.0;
constexpr double kMaxFovDeg = 170.0;

Model3dVec3 add(const Model3dVec3& a, const Model3dVec3& b) {
    return {a[0] + b[0], a[1] + b[1], a[2] + b[2]};
}

Model3dVec3 sub(const Model3dVec3& a, const Model3dVec3& b) {
    return {a[0] - b[0], a[1] - b[1], a[2] - b[2]};
}

Model3dVec3 scaled(const Model3dVec3& v, double s) {
    return {v[0] * s, v[1] * s, v[2] * s};
}

Model3dVec3 cross(const Model3dVec3& a, const Model3dVec3& b) {
    return {
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    };
}

double length(const Model3dVec3& v) {
    return std::hypot(v[0], v[1], v[2]);
}

// Rotate v around world +Y by deg, counter-clockwise seen from above.
Model3dVec3 rotateY(const Model3dVec3& v, double deg) {
    const double rad = deg * kDegToRad;
    const double c = std::cos(rad);
    const double s = std::sin(rad);
    return {v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c};
}

double clampFov(double fovDeg) {
    return std::clamp(fovDeg, kMinFovDeg, kMaxFovDeg);
}

double channelDelta(const QString& property, const Model3dFreeCameraPose& pose, const Model3dFreeCameraPose& start) {
    if (property == u"cameraPosX") return pose.position[0] - start.position[0];
    if (property == u"cameraPosY") return pose.position[1] - start.position[1];
    if (property == u"cameraPosZ") return pose.position[2] - start.position[2];
    if (property == u"cameraTargetX") return pose.target[0] - start.target[0];
    if (property == u"cameraTargetY") return pose.target[1] - start.target[1];
    if (property == u"cameraTargetZ") return pose.target[2] - start.target[2];
    if (property == u"cameraRoll") return pose.rollDeg - start.rollDeg;
    if (property == u"cameraFov") return pose.fovDeg - start.fovDeg;
    return 0.0;
}

}  // namespace

Model3dCameraBasis model3dFreeCameraBasis(const Model3dVec3& position, const Model3dVec3& target, double rollDeg) {
    const Model3dVec3 toTarget = sub(target, position);
    const double distance = length(toTarget);
    const Model3dVec3 forward = distance > 1e-9 ? scaled(toTarget, 1.0 / distance) : Model3dVec3{0.0, 0.0, -1.0};
    const Model3dVec3 flat = cross(forward, {0.0, 1.0, 0.0});
    const double flatLength = length(flat);
    const Model3dVec3 right0 = flatLength > 1e-6 ? scaled(flat, 1.0 / flatLength) : Model3dVec3{1.0, 0.0, 0.0};
    const Model3dVec3 up0 = cross(right0, forward);
    const double rad = rollDeg * kDegToRad;
    const double c = std::cos(rad);
    const double s = std::sin(rad);
    return {
        forward,
        {
            c * right0[0] + s * up0[0],
            c * right0[1] + s * up0[1],
            c * right0[2] + s * up0[2],
        },
        {
            c * up0[0] - s * right0[0],
            c * up0[1] - s * right0[1],
            c * up0[2] - s * right0[2],
        },
    };
}

double focalLengthMmToFovDeg(double focalLengthMm) {
    const double half = kModel3dSensorHeightMm / 2.0;
    return (2.0 * std::atan(half / std::max(focalLengthMm, 1e-6))) / kDegToRad;
}

double fovDegToFocalLengthMm(double fovDeg) {
    const double half = kModel3dSensorHeightMm / 2.0;
    const double clamped = std::clamp(fovDeg, 1e-6, 179.999);
    return half / std::tan((clamped * kDegToRad) / 2.0);
}

Model3dOrbitFraming computeModel3dOrbitFraming(double radius, double fovDeg, double aspect, double zoom) {
    const double safeRadius = std::max(radius, 1e-6);
    const double vFov = std::max(fovDeg, 1.0) * kDegToRad;
    const double hFov = 2.0 * std::atan(std::tan(vFov / 2.0) * std::max(aspect, 1e-6));
    const double fitV = safeRadius / std::sin(vFov / 2.0);
    const double fitH = safeRadius / std::sin(hFov / 2.0);
    const double distance = std::max(fitV, fitH) / std::max(zoom, 1e-3);
    return {
        distance,
        std::max({distance - safeRadius * 4.0, distance / 100.0, 1e-4}),
        distance + safeRadius * 10.0,
    };
}

Model3dVec3 model3dOrbitOffset(double azimuthDeg, double elevationDeg, double distance) {
    const double az = azimuthDeg * kDegToRad;
    const double el = std::clamp(elevationDeg, -89.9, 89.9) * kDegToRad;
    return {
        distance * std::cos(el) * std::sin(az),
        distance * std::sin(el),
        distance * std::cos(el) * std::cos(az),
    };
}

Model3dFreeCameraPose orbitCameraToFree(const Model3dOrbitCamera& orbit, const Model3dOrbitFit& fit) {
    const Model3dVec3 target = add(fit.center, orbit.targetOffset);
    const Model3dOrbitFraming framing = computeModel3dOrbitFraming(fit.radius, orbit.fovDeg, fit.aspect, orbit.zoom);
    const Model3dVec3 offset = model3dOrbitOffset(orbit.azimuthDeg, orbit.elevationDeg, framing.distance);
    return {
        add(target, offset),
        target,
        0.0,
        orbit.fovDeg,
    };
}

const std::vector<Model3dCameraMoveSpec>& model3dCameraMoveSpecs() {
    static const std::vector<Model3dCameraMoveSpec> specs = {
        {
            Model3dCameraMoveId::Pan,
            QStringLiteral("pan"),
            QStringLiteral("Pan"),
            Model3dCameraMoveUnit::Degrees,
            30.0,
            QStringLiteral("Turns the camera to its right around the vertical axis. The eye stays put."),
            {QStringLiteral("cameraTargetX"), QStringLiteral("cameraTargetZ")},
            true,
        },
        {
            Model3dCameraMoveId::Tilt,
            QStringLiteral("tilt"),
            QStringLiteral("Tilt"),
            Model3dCameraMoveUnit::Degrees,
            15.0,
            QStringLiteral("Turns the camera upward. The eye stays put."),
            {QStringLiteral("cameraTargetX"), QStringLiteral("cameraTargetY"), QStringLiteral("cameraTargetZ")},
            true,
        },
        {
            Model3dCameraMoveId::Orbit,
            QStringLiteral("orbit"),
            QStringLiteral("Orbit"),
            Model3dCameraMoveUnit::Degrees,
            45.0,
            QStringLiteral("Moves the eye to the camera's right on a circle around the target."),
            {QStringLiteral("cameraPosX"), QStringLiteral("cameraPosZ")},
            true,
        },
        {
            Model3dCameraMoveId::PushIn,
            QStringLiteral("pushIn"),
            QStringLiteral("Push in"),
            Model3dCameraMoveUnit::Distance,
            0.3,
            QStringLiteral("Moves the eye toward the target. A negative amount pulls out."),
            {QStringLiteral("cameraPosX"), QStringLiteral("cameraPosY"), QStringLiteral("cameraPosZ")},
            false,
        },
        {
            Model3dCameraMoveId::Truck,
            QStringLiteral("truck"),
            QStringLiteral("Truck"),
            Model3dCameraMoveUnit::Distance,
            0.25,
            QStringLiteral("Slides the eye and the target to the camera's right."),
            {QStringLiteral("cameraPosX"), QStringLiteral("cameraPosZ"), QStringLiteral("cameraTargetX"),
             QStringLiteral("cameraTargetZ")},
            false,
        },
        {
            Model3dCameraMoveId::Crane,
            QStringLiteral("crane"),
            QStringLiteral("Crane"),
            Model3dCameraMoveUnit::Distance,
            0.25,
            QStringLiteral("Raises the eye while it keeps looking at the target."),
            {QStringLiteral("cameraPosY")},
            false,
        },
        {
            Model3dCameraMoveId::Pedestal,
            QStringLiteral("pedestal"),
            QStringLiteral("Pedestal"),
            Model3dCameraMoveUnit::Distance,
            0.25,
            QStringLiteral("Raises the eye and the target together."),
            {QStringLiteral("cameraPosY"), QStringLiteral("cameraTargetY")},
            false,
        },
        {
            Model3dCameraMoveId::Zoom,
            QStringLiteral("zoom"),
            QStringLiteral("Zoom"),
            Model3dCameraMoveUnit::Factor,
            1.5,
            QStringLiteral("Multiplies the focal length. Above 1 zooms in, below 1 zooms out."),
            {QStringLiteral("cameraFov")},
            true,
        },
        {
            Model3dCameraMoveId::DollyZoom,
            QStringLiteral("dollyZoom"),
            QStringLiteral("Dolly zoom"),
            Model3dCameraMoveUnit::Distance,
            0.4,
            QStringLiteral(
                "Moves the eye toward the target and widens the lens so the subject at the target keeps its size."),
            {QStringLiteral("cameraPosX"), QStringLiteral("cameraPosY"), QStringLiteral("cameraPosZ"),
             QStringLiteral("cameraFov")},
            true,
        },
        {
            Model3dCameraMoveId::Dutch,
            QStringLiteral("dutch"),
            QStringLiteral("Dutch"),
            Model3dCameraMoveUnit::Degrees,
            15.0,
            QStringLiteral("Rolls the camera so the horizon turns clockwise in the picture."),
            {QStringLiteral("cameraRoll")},
            false,
        },
    };
    return specs;
}

std::optional<Model3dCameraMoveId> model3dCameraMoveIdFromString(const QString& moveId) {
    for (const auto& spec : model3dCameraMoveSpecs()) {
        if (spec.idString == moveId) {
            return spec.id;
        }
    }
    return std::nullopt;
}

const Model3dCameraMoveSpec* model3dCameraMoveSpec(Model3dCameraMoveId id) {
    for (const auto& spec : model3dCameraMoveSpecs()) {
        if (spec.id == id) {
            return &spec;
        }
    }
    return nullptr;
}

const Model3dCameraMoveSpec* model3dCameraMoveSpec(const QString& moveId) {
    for (const auto& spec : model3dCameraMoveSpecs()) {
        if (spec.idString == moveId) {
            return &spec;
        }
    }
    return nullptr;
}

Model3dFreeCameraPose model3dCameraMovePoseAt(Model3dCameraMoveId move, const Model3dFreeCameraPose& start,
                                              double progress, std::optional<double> amount) {
    const auto* spec = model3dCameraMoveSpec(move);
    if (!spec) {
        return start;
    }
    const double total = amount.value_or(spec->defaultAmount);
    Model3dFreeCameraPose pose = start;
    const Model3dVec3 toTarget = sub(start.target, start.position);
    const double distance = length(toTarget);
    const Model3dCameraBasis basis = model3dFreeCameraBasis(start.position, start.target, 0.0);

    switch (move) {
        case Model3dCameraMoveId::Pan:
            pose.target = add(start.position, rotateY(toTarget, -total * progress));
            break;
        case Model3dCameraMoveId::Tilt: {
            const double elevation = std::asin(std::clamp(basis.forward[1], -1.0, 1.0)) / kDegToRad;
            const double end = std::clamp(elevation + total, -kMaxTiltElevationDeg, kMaxTiltElevationDeg);
            const double angle = (end - elevation) * progress * kDegToRad;
            const Model3dVec3 forward = add(scaled(basis.forward, std::cos(angle)), scaled(basis.up, std::sin(angle)));
            pose.target = add(start.position, scaled(forward, distance));
            break;
        }
        case Model3dCameraMoveId::Orbit:
            pose.position = add(start.target, rotateY(scaled(toTarget, -1.0), total * progress));
            break;
        case Model3dCameraMoveId::PushIn: {
            const double fraction = std::min(total, kModel3dMaxDollyFraction) * progress;
            pose.position = add(start.position, scaled(toTarget, fraction));
            break;
        }
        case Model3dCameraMoveId::Truck: {
            const Model3dVec3 slide = scaled(basis.right, total * distance * progress);
            pose.position = add(start.position, slide);
            pose.target = add(start.target, slide);
            break;
        }
        case Model3dCameraMoveId::Crane:
            pose.position[1] += total * distance * progress;
            break;
        case Model3dCameraMoveId::Pedestal:
            pose.position[1] += total * distance * progress;
            pose.target[1] += total * distance * progress;
            break;
        case Model3dCameraMoveId::Zoom: {
            const double factor = std::pow(std::max(total, 1e-3), progress);
            pose.fovDeg = clampFov((2.0 * std::atan(std::tan((start.fovDeg * kDegToRad) / 2.0) / factor)) / kDegToRad);
            break;
        }
        case Model3dCameraMoveId::DollyZoom: {
            const double fraction = std::min(total, kModel3dMaxDollyFraction) * progress;
            pose.position = add(start.position, scaled(toTarget, fraction));
            // distance * tan(fov / 2) is the half height of the frame at the target.
            pose.fovDeg =
                clampFov((2.0 * std::atan(std::tan((start.fovDeg * kDegToRad) / 2.0) / (1.0 - fraction))) / kDegToRad);
            break;
        }
        case Model3dCameraMoveId::Dutch:
            pose.rollDeg = start.rollDeg + total * progress;
            break;
    }
    return pose;
}

std::vector<Model3dCameraMoveCurve> model3dCameraMoveCurves(Model3dCameraMoveId move,
                                                            const Model3dFreeCameraPose& startPose, double startMs,
                                                            double endMs, std::optional<double> amount,
                                                            const QString& easing, int samples) {
    const auto* spec = model3dCameraMoveSpec(move);
    if (!spec || !(endMs > startMs)) {
        return {};
    }
    const QString effectiveEasing = easing.trimmed().isEmpty() ? QStringLiteral("linear") : easing.trimmed();
    const double spanMs = endMs - startMs;

    std::vector<Model3dCameraMoveCurve> curves;
    curves.reserve(static_cast<std::size_t>(spec->properties.size()));

    if (!spec->sampled) {
        const Model3dFreeCameraPose endPose = model3dCameraMovePoseAt(move, startPose, 1.0, amount);
        const QString endEasing = effectiveEasing == u"linear" ? QString{} : effectiveEasing;
        for (const QString& property : spec->properties) {
            Model3dCameraMoveCurve curve;
            curve.property = property;
            curve.keyframes = {
                {0.0, startMs, 0.0, {}},
                {1.0, endMs, channelDelta(property, endPose, startPose), endEasing},
            };
            curves.push_back(std::move(curve));
        }
        return curves;
    }

    const int segments = std::max(1, samples);
    const std::string easingStd = effectiveEasing.toStdString();
    std::vector<Model3dFreeCameraPose> poses;
    poses.reserve(static_cast<std::size_t>(segments) + 1);
    for (int i = 0; i <= segments; ++i) {
        const double u = static_cast<double>(i) / static_cast<double>(segments);
        const double eased = nt::scene::ease(easingStd, u);
        poses.push_back(model3dCameraMovePoseAt(move, startPose, eased, amount));
    }

    for (const QString& property : spec->properties) {
        Model3dCameraMoveCurve curve;
        curve.property = property;
        curve.keyframes.reserve(poses.size());
        for (int i = 0; i <= segments; ++i) {
            const double u = static_cast<double>(i) / static_cast<double>(segments);
            curve.keyframes.push_back({
                u,
                startMs + u * spanMs,
                channelDelta(property, poses[static_cast<std::size_t>(i)], startPose),
                {},
            });
        }
        curves.push_back(std::move(curve));
    }
    return curves;
}

std::vector<Model3dCameraMoveCurve> model3dCameraMoveCurves(const QString& moveId,
                                                            const Model3dFreeCameraPose& startPose, double startMs,
                                                            double endMs, std::optional<double> amount,
                                                            const QString& easing, int samples) {
    const auto parsed = model3dCameraMoveIdFromString(moveId);
    if (!parsed) {
        return {};
    }
    return model3dCameraMoveCurves(*parsed, startPose, startMs, endMs, amount, easing, samples);
}

}  // namespace nt::keyframes
