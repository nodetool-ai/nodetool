#include "render3d/PoseEvaluator.h"

#include <algorithm>
#include <cmath>
#include <cstddef>

namespace nt::render3d {

namespace {

constexpr int kMaxTraversalDepth = 512;

std::array<float, 4> normalizeQuat(const std::array<float, 4>& q) noexcept {
    const float lenSq = q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3];
    if (!(lenSq > 1e-12f)) {
        return {0.0f, 0.0f, 0.0f, 1.0f};
    }
    const float invLen = 1.0f / std::sqrt(lenSq);
    return {q[0] * invLen, q[1] * invLen, q[2] * invLen, q[3] * invLen};
}

std::array<float, 4> slerpQuat(const std::array<float, 4>& aIn,
                               const std::array<float, 4>& bIn,
                               float t) noexcept {
    const std::array<float, 4> a = normalizeQuat(aIn);
    std::array<float, 4> b = normalizeQuat(bIn);
    float dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    if (dot < 0.0f) {
        dot = -dot;
        b = {-b[0], -b[1], -b[2], -b[3]};
    }
    if (dot > 0.9995f) {
        return normalizeQuat({
            a[0] + t * (b[0] - a[0]),
            a[1] + t * (b[1] - a[1]),
            a[2] + t * (b[2] - a[2]),
            a[3] + t * (b[3] - a[3]),
        });
    }
    const float theta = std::acos(std::clamp(dot, -1.0f, 1.0f));
    const float sinTheta = std::sin(theta);
    if (!(sinTheta > 1e-6f)) {
        return a;
    }
    const float w0 = std::sin((1.0f - t) * theta) / sinTheta;
    const float w1 = std::sin(t * theta) / sinTheta;
    return normalizeQuat({
        w0 * a[0] + w1 * b[0],
        w0 * a[1] + w1 * b[1],
        w0 * a[2] + w1 * b[2],
        w0 * a[3] + w1 * b[3],
    });
}

void ensurePoseStorage(const LoadedModel3d& model, Model3dPose& pose) {
    const std::size_t nodeCount = model.nodes.size();
    if (pose.worldMatrices.size() != nodeCount) {
        pose.worldMatrices.resize(nodeCount, identityMat4());
    }
    if (pose.scratchTranslation.size() != nodeCount) {
        pose.scratchTranslation.resize(nodeCount);
    }
    if (pose.scratchRotation.size() != nodeCount) {
        pose.scratchRotation.resize(nodeCount);
    }
    if (pose.scratchScale.size() != nodeCount) {
        pose.scratchScale.resize(nodeCount);
    }
    if (pose.scratchUseTrs.size() != nodeCount) {
        pose.scratchUseTrs.resize(nodeCount);
    }
    if (pose.scratchLocalMatrices.size() != nodeCount) {
        pose.scratchLocalMatrices.resize(nodeCount, identityMat4());
    }
    const std::size_t skinCount = model.skins.size();
    if (pose.skinJointMatrices.size() != skinCount) {
        pose.skinJointMatrices.resize(skinCount);
    }
    for (std::size_t s = 0; s < skinCount; ++s) {
        const std::size_t jointCount = model.skins[s].joints.size();
        if (pose.skinJointMatrices[s].size() != jointCount) {
            pose.skinJointMatrices[s].resize(jointCount, identityMat4());
        }
    }
}

void resetToBindScratch(const LoadedModel3d& model, Model3dPose& pose) noexcept {
    const std::size_t nodeCount = model.nodes.size();
    for (std::size_t i = 0; i < nodeCount; ++i) {
        const Model3dNode& node = model.nodes[i];
        pose.scratchTranslation[i] = node.translation;
        pose.scratchRotation[i] = node.rotation;
        pose.scratchScale[i] = node.scale;
        pose.scratchUseTrs[i] = node.hasMatrix ? std::uint8_t{0} : std::uint8_t{1};
    }
}

void sampleChannel(const Model3dAnimChannel& channel, float t, Model3dPose& pose) noexcept {
    if (channel.node < 0 || static_cast<std::size_t>(channel.node) >= pose.scratchUseTrs.size()) {
        return;
    }
    const std::size_t keyCount = channel.times.size();
    if (keyCount == 0) {
        return;
    }
    const std::size_t compCount = (channel.path == Model3dAnimPath::Rotation) ? 4u : 3u;
    const std::size_t tupleFactor = (channel.interpolation == Model3dAnimInterp::CubicSpline) ? 3u : 1u;
    const std::size_t requiredValues = keyCount * compCount * tupleFactor;
    if (channel.values.size() < requiredValues) {
        return;
    }

    auto readTuple = [&](std::size_t keyIdx, std::size_t subIdx, float out[4]) noexcept {
        const std::size_t base = (keyIdx * tupleFactor + subIdx) * compCount;
        for (std::size_t c = 0; c < compCount; ++c) {
            out[c] = channel.values[base + c];
        }
    };

    float result[4] = {0.0f, 0.0f, 0.0f, 1.0f};
    const std::size_t valueSlot = (channel.interpolation == Model3dAnimInterp::CubicSpline) ? 1u : 0u;

    if (keyCount == 1u || t <= channel.times.front()) {
        readTuple(0u, valueSlot, result);
    } else if (t >= channel.times.back()) {
        readTuple(keyCount - 1u, valueSlot, result);
    } else {
        const auto it = std::upper_bound(channel.times.begin(), channel.times.end(), t);
        std::size_t i1 = static_cast<std::size_t>(it - channel.times.begin());
        if (i1 == 0u) {
            i1 = 1u;
        } else if (i1 >= keyCount) {
            i1 = keyCount - 1u;
        }
        const std::size_t i0 = i1 - 1u;
        const float t0 = channel.times[i0];
        const float t1 = channel.times[i1];
        const float dt = t1 - t0;
        const float s = (dt > 0.0f) ? std::clamp((t - t0) / dt, 0.0f, 1.0f) : 0.0f;

        if (channel.interpolation == Model3dAnimInterp::Step) {
            readTuple(i0, 0u, result);
        } else if (channel.interpolation == Model3dAnimInterp::Linear) {
            float v0[4]{};
            float v1[4]{};
            readTuple(i0, 0u, v0);
            readTuple(i1, 0u, v1);
            if (channel.path == Model3dAnimPath::Rotation) {
                const auto q = slerpQuat({v0[0], v0[1], v0[2], v0[3]},
                                         {v1[0], v1[1], v1[2], v1[3]},
                                         s);
                result[0] = q[0];
                result[1] = q[1];
                result[2] = q[2];
                result[3] = q[3];
            } else {
                for (std::size_t c = 0; c < compCount; ++c) {
                    result[c] = v0[c] + s * (v1[c] - v0[c]);
                }
            }
        } else {
            // CubicSpline (glTF 2.0 Appendix C): [inTangent, value, outTangent]
            float vk[4]{};
            float bk[4]{};
            float vk1[4]{};
            float ak1[4]{};
            readTuple(i0, 1u, vk);
            readTuple(i0, 2u, bk);
            readTuple(i1, 1u, vk1);
            readTuple(i1, 0u, ak1);

            const float s2 = s * s;
            const float s3 = s2 * s;
            const float h00 = 2.0f * s3 - 3.0f * s2 + 1.0f;
            const float h10 = s3 - 2.0f * s2 + s;
            const float h01 = -2.0f * s3 + 3.0f * s2;
            const float h11 = s3 - s2;

            for (std::size_t c = 0; c < compCount; ++c) {
                result[c] = h00 * vk[c] + h10 * dt * bk[c] + h01 * vk1[c] + h11 * dt * ak1[c];
            }
        }
    }

    const auto nodeIdx = static_cast<std::size_t>(channel.node);
    pose.scratchUseTrs[nodeIdx] = 1u;
    if (channel.path == Model3dAnimPath::Translation) {
        pose.scratchTranslation[nodeIdx] = {result[0], result[1], result[2]};
    } else if (channel.path == Model3dAnimPath::Scale) {
        pose.scratchScale[nodeIdx] = {result[0], result[1], result[2]};
    } else {
        pose.scratchRotation[nodeIdx] = normalizeQuat({result[0], result[1], result[2], result[3]});
    }
}

void computeWorldRecursive(const LoadedModel3d& model,
                           Model3dPose& pose,
                           int nodeIdx,
                           const Mat4& parentWorld,
                           int depth) noexcept {
    if (depth > kMaxTraversalDepth || nodeIdx < 0 ||
        static_cast<std::size_t>(nodeIdx) >= model.nodes.size()) {
        return;
    }
    const auto idx = static_cast<std::size_t>(nodeIdx);
    const Mat4 world = mulMat4(parentWorld, pose.scratchLocalMatrices[idx]);
    pose.worldMatrices[idx] = world;
    for (int childIdx : model.nodes[idx].children) {
        computeWorldRecursive(model, pose, childIdx, world, depth + 1);
    }
}

void finalizeWorldAndSkins(const LoadedModel3d& model, Model3dPose& pose) noexcept {
    const std::size_t nodeCount = model.nodes.size();
    for (std::size_t i = 0; i < nodeCount; ++i) {
        if (pose.scratchUseTrs[i] != 0u) {
            pose.scratchLocalMatrices[i] = composeTrsMat4(
                pose.scratchTranslation[i],
                pose.scratchRotation[i],
                pose.scratchScale[i]);
        } else {
            pose.scratchLocalMatrices[i] = model.nodes[i].matrix;
        }
        pose.worldMatrices[i] = pose.scratchLocalMatrices[i];
    }

    const Mat4 identity = identityMat4();
    for (int rootIdx : model.roots) {
        computeWorldRecursive(model, pose, rootIdx, identity, 0);
    }

    const std::size_t skinCount = model.skins.size();
    for (std::size_t s = 0; s < skinCount; ++s) {
        const Model3dSkin& skin = model.skins[s];
        const std::size_t jointCount = skin.joints.size();
        for (std::size_t j = 0; j < jointCount; ++j) {
            const int jointNode = skin.joints[j];
            const Mat4& jointWorld =
                (jointNode >= 0 && static_cast<std::size_t>(jointNode) < nodeCount)
                    ? pose.worldMatrices[static_cast<std::size_t>(jointNode)]
                    : identity;
            const Mat4& invBind = (j < skin.inverseBindMatrices.size())
                                      ? skin.inverseBindMatrices[j]
                                      : identity;
            pose.skinJointMatrices[s][j] = mulMat4(jointWorld, invBind);
        }
    }
}

}  // namespace

Mat4 mulMat4(const Mat4& a, const Mat4& b) noexcept {
    Mat4 out{};
    for (int col = 0; col < 4; ++col) {
        const float b0 = b[col * 4 + 0];
        const float b1 = b[col * 4 + 1];
        const float b2 = b[col * 4 + 2];
        const float b3 = b[col * 4 + 3];
        for (int row = 0; row < 4; ++row) {
            out[col * 4 + row] =
                a[0 * 4 + row] * b0 +
                a[1 * 4 + row] * b1 +
                a[2 * 4 + row] * b2 +
                a[3 * 4 + row] * b3;
        }
    }
    return out;
}

Mat4 composeTrsMat4(const std::array<float, 3>& translation,
                    const std::array<float, 4>& rotation,
                    const std::array<float, 3>& scale) noexcept {
    const std::array<float, 4> q = normalizeQuat(rotation);
    const float qx = q[0];
    const float qy = q[1];
    const float qz = q[2];
    const float qw = q[3];

    const float x2 = qx + qx;
    const float y2 = qy + qy;
    const float z2 = qz + qz;
    const float xx = qx * x2;
    const float xy = qx * y2;
    const float xz = qx * z2;
    const float yy = qy * y2;
    const float yz = qy * z2;
    const float zz = qz * z2;
    const float wx = qw * x2;
    const float wy = qw * y2;
    const float wz = qw * z2;

    const float sx = scale[0];
    const float sy = scale[1];
    const float sz = scale[2];

    Mat4 m{};
    m[0] = (1.0f - (yy + zz)) * sx;
    m[1] = (xy + wz) * sx;
    m[2] = (xz - wy) * sx;
    m[3] = 0.0f;

    m[4] = (xy - wz) * sy;
    m[5] = (1.0f - (xx + zz)) * sy;
    m[6] = (yz + wx) * sy;
    m[7] = 0.0f;

    m[8] = (xz + wy) * sz;
    m[9] = (yz - wx) * sz;
    m[10] = (1.0f - (xx + yy)) * sz;
    m[11] = 0.0f;

    m[12] = translation[0];
    m[13] = translation[1];
    m[14] = translation[2];
    m[15] = 1.0f;
    return m;
}

void decomposeTrsMat4(const Mat4& m,
                      std::array<float, 3>& translation,
                      std::array<float, 4>& rotation,
                      std::array<float, 3>& scale) noexcept {
    translation = {m[12], m[13], m[14]};

    float sx = std::sqrt(m[0] * m[0] + m[1] * m[1] + m[2] * m[2]);
    float sy = std::sqrt(m[4] * m[4] + m[5] * m[5] + m[6] * m[6]);
    float sz = std::sqrt(m[8] * m[8] + m[9] * m[9] + m[10] * m[10]);

    const float det =
        m[0] * (m[5] * m[10] - m[6] * m[9]) -
        m[4] * (m[1] * m[10] - m[2] * m[9]) +
        m[8] * (m[1] * m[6] - m[2] * m[5]);
    if (det < 0.0f) {
        sx = -sx;
    }
    scale = {sx, sy, sz};

    const float invSx = (std::abs(sx) > 1e-8f) ? (1.0f / sx) : 0.0f;
    const float invSy = (std::abs(sy) > 1e-8f) ? (1.0f / sy) : 0.0f;
    const float invSz = (std::abs(sz) > 1e-8f) ? (1.0f / sz) : 0.0f;

    // Rotation matrix elements r[row][col]
    const float r00 = m[0] * invSx;
    const float r10 = m[1] * invSx;
    const float r20 = m[2] * invSx;
    const float r01 = m[4] * invSy;
    const float r11 = m[5] * invSy;
    const float r21 = m[6] * invSy;
    const float r02 = m[8] * invSz;
    const float r12 = m[9] * invSz;
    const float r22 = m[10] * invSz;

    const float trace = r00 + r11 + r22;
    std::array<float, 4> q{0.0f, 0.0f, 0.0f, 1.0f};
    if (trace > 0.0f) {
        const float s = 0.5f / std::sqrt(trace + 1.0f);
        q[3] = 0.25f / s;
        q[0] = (r21 - r12) * s;
        q[1] = (r02 - r20) * s;
        q[2] = (r10 - r01) * s;
    } else if (r00 > r11 && r00 > r22) {
        const float s = 2.0f * std::sqrt(std::max(0.0f, 1.0f + r00 - r11 - r22));
        if (s > 1e-8f) {
            q[3] = (r21 - r12) / s;
            q[0] = 0.25f * s;
            q[1] = (r01 + r10) / s;
            q[2] = (r02 + r20) / s;
        }
    } else if (r11 > r22) {
        const float s = 2.0f * std::sqrt(std::max(0.0f, 1.0f + r11 - r00 - r22));
        if (s > 1e-8f) {
            q[3] = (r02 - r20) / s;
            q[0] = (r01 + r10) / s;
            q[1] = 0.25f * s;
            q[2] = (r12 + r21) / s;
        }
    } else {
        const float s = 2.0f * std::sqrt(std::max(0.0f, 1.0f + r22 - r00 - r11));
        if (s > 1e-8f) {
            q[3] = (r10 - r01) / s;
            q[0] = (r02 + r20) / s;
            q[1] = (r12 + r21) / s;
            q[2] = 0.25f * s;
        }
    }
    rotation = normalizeQuat(q);
}

bool invertMat4(const Mat4& m, Mat4& out) noexcept {
    // Cofactor expansion in double precision for numerical stability.
    double inv[16]{};
    auto d = [&m](int i) noexcept -> double { return static_cast<double>(m[static_cast<std::size_t>(i)]); };

    inv[0] = d(5) * d(10) * d(15) - d(5) * d(11) * d(14) - d(9) * d(6) * d(15) +
             d(9) * d(7) * d(14) + d(13) * d(6) * d(11) - d(13) * d(7) * d(10);
    inv[4] = -d(4) * d(10) * d(15) + d(4) * d(11) * d(14) + d(8) * d(6) * d(15) -
             d(8) * d(7) * d(14) - d(12) * d(6) * d(11) + d(12) * d(7) * d(10);
    inv[8] = d(4) * d(9) * d(15) - d(4) * d(11) * d(13) - d(8) * d(5) * d(15) +
             d(8) * d(7) * d(13) + d(12) * d(5) * d(11) - d(12) * d(7) * d(9);
    inv[12] = -d(4) * d(9) * d(14) + d(4) * d(10) * d(13) + d(8) * d(5) * d(14) -
              d(8) * d(6) * d(13) - d(12) * d(5) * d(10) + d(12) * d(6) * d(9);

    inv[1] = -d(1) * d(10) * d(15) + d(1) * d(11) * d(14) + d(9) * d(2) * d(15) -
             d(9) * d(3) * d(14) - d(13) * d(2) * d(11) + d(13) * d(3) * d(10);
    inv[5] = d(0) * d(10) * d(15) - d(0) * d(11) * d(14) - d(8) * d(2) * d(15) +
             d(8) * d(3) * d(14) + d(12) * d(2) * d(11) - d(12) * d(3) * d(10);
    inv[9] = -d(0) * d(9) * d(15) + d(0) * d(11) * d(13) + d(8) * d(1) * d(15) -
             d(8) * d(3) * d(13) - d(12) * d(1) * d(11) + d(12) * d(3) * d(9);
    inv[13] = d(0) * d(9) * d(14) - d(0) * d(10) * d(13) - d(8) * d(1) * d(14) +
              d(8) * d(2) * d(13) + d(12) * d(1) * d(10) - d(12) * d(2) * d(9);

    inv[2] = d(1) * d(6) * d(15) - d(1) * d(7) * d(14) - d(5) * d(2) * d(15) +
             d(5) * d(3) * d(14) + d(13) * d(2) * d(7) - d(13) * d(3) * d(6);
    inv[6] = -d(0) * d(6) * d(15) + d(0) * d(7) * d(14) + d(4) * d(2) * d(15) -
             d(4) * d(3) * d(14) - d(12) * d(2) * d(7) + d(12) * d(3) * d(6);
    inv[10] = d(0) * d(5) * d(15) - d(0) * d(7) * d(13) - d(4) * d(1) * d(15) +
              d(4) * d(3) * d(13) + d(12) * d(1) * d(7) - d(12) * d(3) * d(5);
    inv[14] = -d(0) * d(5) * d(14) + d(0) * d(6) * d(13) + d(4) * d(1) * d(14) -
              d(4) * d(2) * d(13) - d(12) * d(1) * d(6) + d(12) * d(2) * d(5);

    inv[3] = -d(1) * d(6) * d(11) + d(1) * d(7) * d(10) + d(5) * d(2) * d(11) -
             d(5) * d(3) * d(10) - d(9) * d(2) * d(7) + d(9) * d(3) * d(6);
    inv[7] = d(0) * d(6) * d(11) - d(0) * d(7) * d(10) - d(4) * d(2) * d(11) +
             d(4) * d(3) * d(10) + d(8) * d(2) * d(7) - d(8) * d(3) * d(6);
    inv[11] = -d(0) * d(5) * d(11) + d(0) * d(7) * d(9) + d(4) * d(1) * d(11) -
              d(4) * d(3) * d(9) - d(8) * d(1) * d(7) + d(8) * d(3) * d(5);
    inv[15] = d(0) * d(5) * d(10) - d(0) * d(6) * d(9) - d(4) * d(1) * d(10) +
              d(4) * d(2) * d(9) + d(8) * d(1) * d(6) - d(8) * d(2) * d(5);

    const double det = d(0) * inv[0] + d(1) * inv[4] + d(2) * inv[8] + d(3) * inv[12];
    if (!(std::abs(det) > 1e-18)) {
        return false;
    }
    const double invDet = 1.0 / det;
    for (std::size_t i = 0; i < 16u; ++i) {
        out[i] = static_cast<float>(inv[i] * invDet);
    }
    return true;
}

double mixerTimeFor(double timeSec, double durationSec, bool loop) noexcept {
    if (!std::isfinite(timeSec)) {
        return 0.0;
    }
    if (!std::isfinite(durationSec) || durationSec <= 0.0) {
        return 0.0;
    }
    if (!loop) {
        return std::clamp(timeSec, 0.0, durationSec);
    }
    const double r = std::fmod(timeSec, durationSec);
    return std::fmod(r + durationSec, durationSec);
}

void evaluateBindPose(const LoadedModel3d& model, Model3dPose& pose) {
    ensurePoseStorage(model, pose);
    resetToBindScratch(model, pose);
    finalizeWorldAndSkins(model, pose);
}

bool evaluatePose(const LoadedModel3d& model,
                  double timeSec,
                  const std::string& clipName,
                  bool loop,
                  float speed,
                  Model3dPose& pose) {
    ensurePoseStorage(model, pose);
    resetToBindScratch(model, pose);

    const bool evaluateAll = clipName.empty();
    double maxDuration = 0.0;
    std::size_t matchCount = 0;

    for (const Model3dAnimation& anim : model.animations) {
        if (evaluateAll || anim.name == clipName) {
            ++matchCount;
            if (static_cast<double>(anim.duration) > maxDuration) {
                maxDuration = static_cast<double>(anim.duration);
            }
        }
    }

    if (!evaluateAll && matchCount == 0u) {
        finalizeWorldAndSkins(model, pose);
        return false;
    }

    if (matchCount > 0u) {
        const double scaledTime = timeSec * static_cast<double>(speed);
        const double mixerTime = mixerTimeFor(scaledTime, maxDuration, loop);

        for (const Model3dAnimation& anim : model.animations) {
            if (!evaluateAll && anim.name != clipName) {
                continue;
            }
            const float animTime = static_cast<float>(
                mixerTimeFor(mixerTime, static_cast<double>(anim.duration), loop));
            for (const Model3dAnimChannel& channel : anim.channels) {
                sampleChannel(channel, animTime, pose);
            }
        }
    }

    finalizeWorldAndSkins(model, pose);
    return true;
}

}  // namespace nt::render3d
