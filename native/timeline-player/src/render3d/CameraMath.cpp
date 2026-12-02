#include "render3d/CameraMath.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <numbers>

namespace nt::render3d {

namespace {

constexpr double kDegToRad = std::numbers::pi / 180.0;
constexpr double kRadToDeg = 180.0 / std::numbers::pi;

std::array<double, 3> sub3(const std::array<double, 3>& a, const std::array<double, 3>& b) noexcept {
    return {a[0] - b[0], a[1] - b[1], a[2] - b[2]};
}

std::array<double, 3> cross3(const std::array<double, 3>& a, const std::array<double, 3>& b) noexcept {
    return {
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    };
}

double dot3(const std::array<double, 3>& a, const std::array<double, 3>& b) noexcept {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

double length3(const std::array<double, 3>& v) noexcept {
    return std::hypot(v[0], v[1], v[2]);
}

Mat4 viewMatrixFromBasis(const std::array<double, 3>& eye, const CameraBasis3d& basis) noexcept {
    // Camera looks along -Z, +X is right, +Y is up.
    // Row 0 = right, Row 1 = up, Row 2 = -forward.
    const double tx = -dot3(basis.right, eye);
    const double ty = -dot3(basis.up, eye);
    const double tz = dot3(basis.forward, eye);

    Mat4 v{};
    v[0] = static_cast<float>(basis.right[0]);
    v[1] = static_cast<float>(basis.up[0]);
    v[2] = static_cast<float>(-basis.forward[0]);
    v[3] = 0.0f;

    v[4] = static_cast<float>(basis.right[1]);
    v[5] = static_cast<float>(basis.up[1]);
    v[6] = static_cast<float>(-basis.forward[1]);
    v[7] = 0.0f;

    v[8] = static_cast<float>(basis.right[2]);
    v[9] = static_cast<float>(basis.up[2]);
    v[10] = static_cast<float>(-basis.forward[2]);
    v[11] = 0.0f;

    v[12] = static_cast<float>(tx);
    v[13] = static_cast<float>(ty);
    v[14] = static_cast<float>(tz);
    v[15] = 1.0f;
    return v;
}

Mat4 perspectiveMatrix(double yfovRad, double aspect, double nearPlane, double farPlane) noexcept {
    const double safeAspect = std::max(aspect, 1e-6);
    const double safeNear = std::max(nearPlane, 1e-6);
    const double safeFar = std::max(farPlane, safeNear + 1e-4);
    const double f = 1.0 / std::tan(yfovRad * 0.5);
    const double invRange = 1.0 / (safeFar - safeNear);

    Mat4 p{};
    p[0] = static_cast<float>(f / safeAspect);
    p[5] = static_cast<float>(f);
    p[10] = static_cast<float>(-(safeFar + safeNear) * invRange);
    p[11] = -1.0f;
    p[14] = static_cast<float>(-2.0 * safeFar * safeNear * invRange);
    return p;
}

Mat4 orthoMatrix(double xmag, double ymag, double nearPlane, double farPlane) noexcept {
    const double safeX = std::max(std::abs(xmag), 1e-6);
    const double safeY = std::max(std::abs(ymag), 1e-6);
    const double safeFar = (farPlane > nearPlane + 1e-6) ? farPlane : (nearPlane + 1.0);
    const double invRange = 1.0 / (safeFar - nearPlane);

    Mat4 p{};
    p[0] = static_cast<float>(1.0 / safeX);
    p[5] = static_cast<float>(1.0 / safeY);
    p[10] = static_cast<float>(-2.0 * invRange);
    p[14] = static_cast<float>(-(safeFar + nearPlane) * invRange);
    p[15] = 1.0f;
    return p;
}

// Matches THREE.PropertyBinding.sanitizeNodeName: whitespace -> '_', drop [ ] . : /
std::string sanitizeCameraName(const std::string& name) {
    std::string out;
    out.reserve(name.size());
    bool inSpace = false;
    for (char ch : name) {
        if (ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r') {
            if (!inSpace) {
                out.push_back('_');
                inSpace = true;
            }
            continue;
        }
        inSpace = false;
        if (ch == '[' || ch == ']' || ch == '.' || ch == ':' || ch == '/') {
            continue;
        }
        out.push_back(ch);
    }
    return out;
}

void collectCameraNodes(const LoadedModel3d& model,
                        int nodeIdx,
                        int depth,
                        std::vector<int>& outNodes) {
    if (depth > 512 || nodeIdx < 0 || static_cast<std::size_t>(nodeIdx) >= model.nodes.size()) {
        return;
    }
    const Model3dNode& node = model.nodes[static_cast<std::size_t>(nodeIdx)];
    if (node.camera >= 0 && static_cast<std::size_t>(node.camera) < model.cameras.size()) {
        outNodes.push_back(nodeIdx);
    }
    for (int child : node.children) {
        collectCameraNodes(model, child, depth + 1, outNodes);
    }
}

}  // namespace

ResolvedCamera3d resolveModel3dCamera(const schema::ClipModel3DCamera& authored,
                                      const scene::AnimationSample& sample) {
    ResolvedCamera3d out{};
    out.mode = authored.mode;
    out.azimuthDeg = authored.azimuthDeg + sample.cameraAzimuth;
    out.elevationDeg = authored.elevationDeg + sample.cameraElevation;
    out.fovDeg = authored.fovDeg + sample.cameraFov;
    out.zoom = authored.zoom * sample.cameraZoom;

    if (authored.targetOffset.has_value()) {
        out.targetOffset = *authored.targetOffset;
    }
    if (authored.sceneCameraName.has_value()) {
        out.sceneCameraName = authored.sceneCameraName->toStdString();
    }

    const std::array<double, 3> basePos = authored.position.value_or(
        std::array<double, 3>{kDefaultFreeCameraPosition[0],
                              kDefaultFreeCameraPosition[1],
                              kDefaultFreeCameraPosition[2]});
    const std::array<double, 3> baseTarget = authored.target.value_or(
        std::array<double, 3>{kDefaultFreeCameraTarget[0],
                              kDefaultFreeCameraTarget[1],
                              kDefaultFreeCameraTarget[2]});
    const double baseRoll = authored.rollDeg.value_or(0.0);

    if (authored.mode == schema::ClipModel3DCameraMode::Free) {
        out.position = {
            basePos[0] + sample.cameraPosX,
            basePos[1] + sample.cameraPosY,
            basePos[2] + sample.cameraPosZ,
        };
        out.target = {
            baseTarget[0] + sample.cameraTargetX,
            baseTarget[1] + sample.cameraTargetY,
            baseTarget[2] + sample.cameraTargetZ,
        };
        out.rollDeg = baseRoll + sample.cameraRoll;
    } else {
        out.position = basePos;
        out.target = baseTarget;
        out.rollDeg = baseRoll;
    }

    return out;
}

OrbitFraming3d computeOrbitFraming(double radius, double fovDeg, double aspect, double zoom) noexcept {
    const double safeRadius = std::max(radius, 1e-6);
    const double vFov = std::max(fovDeg, 1.0) * kDegToRad;
    const double hFov = 2.0 * std::atan(std::tan(vFov * 0.5) * std::max(aspect, 1e-6));
    const double fitV = safeRadius / std::sin(vFov * 0.5);
    const double fitH = safeRadius / std::sin(hFov * 0.5);
    const double distance = std::max(fitV, fitH) / std::max(zoom, 1e-3);
    return {
        distance,
        std::max({distance - safeRadius * 4.0, distance / 100.0, 1e-4}),
        distance + safeRadius * 10.0,
    };
}

std::array<double, 3> orbitOffset(double azimuthDeg, double elevationDeg, double distance) noexcept {
    const double az = azimuthDeg * kDegToRad;
    const double el = std::clamp(elevationDeg, -89.9, 89.9) * kDegToRad;
    const double cosEl = std::cos(el);
    return {
        distance * cosEl * std::sin(az),
        distance * std::sin(el),
        distance * cosEl * std::cos(az),
    };
}

ResolvedCamera3d orbitCameraToFree(const ResolvedCamera3d& cam,
                                   const Model3dBounds& bounds,
                                   double aspect) noexcept {
    if (cam.mode != schema::ClipModel3DCameraMode::Orbit) {
        return cam;
    }
    const std::array<double, 3> target = {
        static_cast<double>(bounds.center[0]) + cam.targetOffset[0],
        static_cast<double>(bounds.center[1]) + cam.targetOffset[1],
        static_cast<double>(bounds.center[2]) + cam.targetOffset[2],
    };
    const OrbitFraming3d framing = computeOrbitFraming(
        static_cast<double>(bounds.radius),
        cam.fovDeg,
        aspect,
        cam.zoom);
    const std::array<double, 3> off = orbitOffset(cam.azimuthDeg, cam.elevationDeg, framing.distance);

    ResolvedCamera3d result = cam;
    result.mode = schema::ClipModel3DCameraMode::Free;
    result.position = {target[0] + off[0], target[1] + off[1], target[2] + off[2]};
    result.target = target;
    result.rollDeg = 0.0;
    return result;
}

CameraBasis3d freeCameraBasis(const std::array<double, 3>& position,
                              const std::array<double, 3>& target,
                              double rollDeg) noexcept {
    const std::array<double, 3> toTarget = sub3(target, position);
    const double dist = length3(toTarget);
    const std::array<double, 3> forward =
        (dist > 1e-9)
            ? std::array<double, 3>{toTarget[0] / dist, toTarget[1] / dist, toTarget[2] / dist}
            : std::array<double, 3>{0.0, 0.0, -1.0};

    const std::array<double, 3> flat = cross3(forward, {0.0, 1.0, 0.0});
    const double flatLen = length3(flat);
    const std::array<double, 3> right0 =
        (flatLen > 1e-6)
            ? std::array<double, 3>{flat[0] / flatLen, flat[1] / flatLen, flat[2] / flatLen}
            : std::array<double, 3>{1.0, 0.0, 0.0};
    const std::array<double, 3> up0 = cross3(right0, forward);

    const double cosR = std::cos(rollDeg * kDegToRad);
    const double sinR = std::sin(rollDeg * kDegToRad);

    return {
        forward,
        {
            cosR * right0[0] + sinR * up0[0],
            cosR * right0[1] + sinR * up0[1],
            cosR * right0[2] + sinR * up0[2],
        },
        {
            cosR * up0[0] - sinR * right0[0],
            cosR * up0[1] - sinR * right0[1],
            cosR * up0[2] - sinR * right0[2],
        },
    };
}

ClipPlanes3d computeFreeClipPlanes(double distanceToCenter, double radius) noexcept {
    const double safeRadius = std::max(radius, 1e-6);
    const double distance = std::max(distanceToCenter, 0.0);
    const double farPlane = distance + safeRadius * 4.0;
    return {
        std::max({distance - safeRadius * 4.0, farPlane / 1000.0, 1e-4}),
        farPlane,
    };
}

ClipPlanes3d computeFreeClipPlanes(const std::array<double, 3>& position,
                                   const Model3dBounds& bounds) noexcept {
    const std::array<double, 3> center = {
        static_cast<double>(bounds.center[0]),
        static_cast<double>(bounds.center[1]),
        static_cast<double>(bounds.center[2]),
    };
    const double distance = length3(sub3(position, center));
    return computeFreeClipPlanes(distance, static_cast<double>(bounds.radius));
}

CameraMatrices3d computeOrbitCameraMatrices(const ResolvedCamera3d& cam,
                                            const Model3dBounds& bounds,
                                            double aspect) noexcept {
    const std::array<double, 3> target = {
        static_cast<double>(bounds.center[0]) + cam.targetOffset[0],
        static_cast<double>(bounds.center[1]) + cam.targetOffset[1],
        static_cast<double>(bounds.center[2]) + cam.targetOffset[2],
    };
    const OrbitFraming3d framing = computeOrbitFraming(
        static_cast<double>(bounds.radius),
        cam.fovDeg,
        aspect,
        cam.zoom);
    const std::array<double, 3> off = orbitOffset(cam.azimuthDeg, cam.elevationDeg, framing.distance);
    const std::array<double, 3> eye = {
        target[0] + off[0],
        target[1] + off[1],
        target[2] + off[2],
    };

    const CameraBasis3d basis = freeCameraBasis(eye, target, 0.0);
    const double fovRad = std::clamp(cam.fovDeg, 1.0, 179.0) * kDegToRad;

    CameraMatrices3d out{};
    out.view = viewMatrixFromBasis(eye, basis);
    out.projection = perspectiveMatrix(fovRad, aspect, framing.nearPlane, framing.farPlane);
    out.eye = {static_cast<float>(eye[0]), static_cast<float>(eye[1]), static_cast<float>(eye[2])};
    out.target = {static_cast<float>(target[0]), static_cast<float>(target[1]), static_cast<float>(target[2])};
    out.nearPlane = static_cast<float>(framing.nearPlane);
    out.farPlane = static_cast<float>(framing.farPlane);
    out.perspective = true;
    out.valid = true;
    return out;
}

CameraMatrices3d computeFreeCameraMatrices(const ResolvedCamera3d& cam,
                                           const Model3dBounds& bounds,
                                           double aspect) noexcept {
    const ClipPlanes3d planes = computeFreeClipPlanes(cam.position, bounds);
    const CameraBasis3d basis = freeCameraBasis(cam.position, cam.target, cam.rollDeg);
    const double fovRad = std::clamp(cam.fovDeg, 1.0, 179.0) * kDegToRad;

    CameraMatrices3d out{};
    out.view = viewMatrixFromBasis(cam.position, basis);
    out.projection = perspectiveMatrix(fovRad, aspect, planes.nearPlane, planes.farPlane);
    out.eye = {
        static_cast<float>(cam.position[0]),
        static_cast<float>(cam.position[1]),
        static_cast<float>(cam.position[2]),
    };
    out.target = {
        static_cast<float>(cam.target[0]),
        static_cast<float>(cam.target[1]),
        static_cast<float>(cam.target[2]),
    };
    out.nearPlane = static_cast<float>(planes.nearPlane);
    out.farPlane = static_cast<float>(planes.farPlane);
    out.perspective = true;
    out.valid = true;
    return out;
}

CameraMatrices3d computeSceneCameraMatrices(const LoadedModel3d& model,
                                            const Model3dPose& pose,
                                            const std::string& camName,
                                            const Model3dBounds& bounds,
                                            double aspect) noexcept {
    CameraMatrices3d out{};
    out.valid = false;

    std::vector<int> camNodes;
    for (int rootIdx : model.roots) {
        collectCameraNodes(model, rootIdx, 0, camNodes);
    }
    if (camNodes.empty()) {
        // Fallback: scan all nodes in index order if no root reached a camera.
        for (std::size_t i = 0; i < model.nodes.size(); ++i) {
            const int c = model.nodes[i].camera;
            if (c >= 0 && static_cast<std::size_t>(c) < model.cameras.size()) {
                camNodes.push_back(static_cast<int>(i));
            }
        }
    }
    if (camNodes.empty()) {
        return out;
    }

    int chosenNode = -1;
    if (camName.empty()) {
        chosenNode = camNodes.front();
    } else {
        // Match exact node name first, then exact camera name, then Three.js-sanitized names.
        for (int nIdx : camNodes) {
            if (model.nodes[static_cast<std::size_t>(nIdx)].name == camName) {
                chosenNode = nIdx;
                break;
            }
        }
        if (chosenNode < 0) {
            for (int nIdx : camNodes) {
                const int cIdx = model.nodes[static_cast<std::size_t>(nIdx)].camera;
                if (model.cameras[static_cast<std::size_t>(cIdx)].name == camName) {
                    chosenNode = nIdx;
                    break;
                }
            }
        }
        if (chosenNode < 0) {
            const std::string sanitizedQuery = sanitizeCameraName(camName);
            for (int nIdx : camNodes) {
                const Model3dNode& n = model.nodes[static_cast<std::size_t>(nIdx)];
                const Model3dCamera& c = model.cameras[static_cast<std::size_t>(n.camera)];
                if (sanitizeCameraName(n.name) == sanitizedQuery ||
                    sanitizeCameraName(c.name) == sanitizedQuery) {
                    chosenNode = nIdx;
                    break;
                }
            }
        }
    }

    if (chosenNode < 0) {
        return out;
    }

    const Model3dNode& node = model.nodes[static_cast<std::size_t>(chosenNode)];
    const Model3dCamera& cam = model.cameras[static_cast<std::size_t>(node.camera)];

    const Mat4 world = (static_cast<std::size_t>(chosenNode) < pose.worldMatrices.size())
                           ? pose.worldMatrices[static_cast<std::size_t>(chosenNode)]
                           : identityMat4();

    Mat4 view = identityMat4();
    if (!invertMat4(world, view)) {
        return out;
    }

    const std::array<double, 3> eye = {
        static_cast<double>(world[12]),
        static_cast<double>(world[13]),
        static_cast<double>(world[14]),
    };
    const std::array<double, 3> negZ = {
        -static_cast<double>(world[8]),
        -static_cast<double>(world[9]),
        -static_cast<double>(world[10]),
    };
    const double negZLen = length3(negZ);
    const std::array<double, 3> forward =
        (negZLen > 1e-9)
            ? std::array<double, 3>{negZ[0] / negZLen, negZ[1] / negZLen, negZ[2] / negZLen}
            : std::array<double, 3>{0.0, 0.0, -1.0};

    out.view = view;
    out.eye = {static_cast<float>(eye[0]), static_cast<float>(eye[1]), static_cast<float>(eye[2])};
    out.target = {
        static_cast<float>(eye[0] + forward[0]),
        static_cast<float>(eye[1] + forward[1]),
        static_cast<float>(eye[2] + forward[2]),
    };
    out.perspective = cam.perspective;

    if (cam.perspective) {
        const double useAspect = (aspect > 1e-6)
                                     ? aspect
                                     : (cam.aspectRatio > 0.0f ? static_cast<double>(cam.aspectRatio) : 1.0);
        const double nearPlane = std::max(static_cast<double>(cam.znear), 1e-4);
        double farPlane = static_cast<double>(cam.zfar);
        if (!(farPlane > nearPlane)) {
            // Three.js GLTFLoader defaults omitted perspective zfar to 2e6.
            farPlane = std::max(2e6, computeFreeClipPlanes(eye, bounds).farPlane);
        }
        const double yfovRad = std::clamp(static_cast<double>(cam.yfovRad), 1.0 * kDegToRad, 179.0 * kDegToRad);
        out.projection = perspectiveMatrix(yfovRad, useAspect, nearPlane, farPlane);
        out.nearPlane = static_cast<float>(nearPlane);
        out.farPlane = static_cast<float>(farPlane);
    } else {
        const double nearPlane = static_cast<double>(cam.znear);
        const double farPlane = (cam.zfar > cam.znear) ? static_cast<double>(cam.zfar) : (nearPlane + 1000.0);
        out.projection = orthoMatrix(static_cast<double>(cam.xmag), static_cast<double>(cam.ymag), nearPlane, farPlane);
        out.nearPlane = static_cast<float>(nearPlane);
        out.farPlane = static_cast<float>(farPlane);
    }

    out.valid = true;
    return out;
}

DepthRange3d computeDepthRange(const Mat4& viewMatrix, const Model3dBounds& bounds) noexcept {
    if (!bounds.valid) {
        return {};
    }
    double minD = std::numeric_limits<double>::infinity();
    double maxD = -std::numeric_limits<double>::infinity();

    for (int i = 0; i < 8; ++i) {
        const double x = static_cast<double>((i & 1) != 0 ? bounds.max[0] : bounds.min[0]);
        const double y = static_cast<double>((i & 2) != 0 ? bounds.max[1] : bounds.min[1]);
        const double z = static_cast<double>((i & 4) != 0 ? bounds.max[2] : bounds.min[2]);
        const double viewZ =
            static_cast<double>(viewMatrix[2]) * x +
            static_cast<double>(viewMatrix[6]) * y +
            static_cast<double>(viewMatrix[10]) * z +
            static_cast<double>(viewMatrix[14]);
        const double dist = -viewZ;
        minD = std::min(minD, dist);
        maxD = std::max(maxD, dist);
    }

    if (!(maxD > 0.0)) {
        return {};
    }
    const double span = std::max(maxD - minD, 1e-3);
    const double nearD = std::max(minD - span * 0.02, 1e-3);
    const double farD = maxD + span * 0.02;
    return {static_cast<float>(nearD), static_cast<float>(farD), true};
}

double focalLengthMmToFovDeg(double focalLengthMm) noexcept {
    constexpr double kHalf = kSensorHeightMm * 0.5;
    return (2.0 * std::atan(kHalf / std::max(focalLengthMm, 1e-6))) * kRadToDeg;
}

double fovDegToFocalLengthMm(double fovDeg) noexcept {
    constexpr double kHalf = kSensorHeightMm * 0.5;
    const double clamped = std::clamp(fovDeg, 1e-6, 179.999);
    return kHalf / std::tan((clamped * kDegToRad) * 0.5);
}

}  // namespace nt::render3d
