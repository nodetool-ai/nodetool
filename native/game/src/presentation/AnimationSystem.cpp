#include "presentation/AnimationSystem.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <stdexcept>

namespace nodetool::game {
namespace {

constexpr float kEpsilon = 1e-12f;
constexpr float kQuatNormSqMin = 1e-20f;

std::array<float, 4> normalizeQuat(float x, float y, float z,
                                   float w) noexcept {
  const float normSq = x * x + y * y + z * z + w * w;
  if (std::isfinite(normSq) && normSq > kQuatNormSqMin) {
    const float invNorm = 1.0f / std::sqrt(normSq);
    return {x * invNorm, y * invNorm, z * invNorm, w * invNorm};
  }
  return {0.0f, 0.0f, 0.0f, 1.0f};
}

std::array<float, 4> nlerpQuat(const std::array<float, 4> &a,
                               const std::array<float, 4> &b,
                               float alpha) noexcept {
  float bx = b[0];
  float by = b[1];
  float bz = b[2];
  float bw = b[3];
  const float dot = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (dot < 0.0f) {
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  const float inv = 1.0f - alpha;
  return normalizeQuat(inv * a[0] + alpha * bx, inv * a[1] + alpha * by,
                       inv * a[2] + alpha * bz, inv * a[3] + alpha * bw);
}

std::array<float, 3> lerpVec3(const std::array<float, 3> &a,
                              const std::array<float, 3> &b,
                              float alpha) noexcept {
  return {a[0] + alpha * (b[0] - a[0]), a[1] + alpha * (b[1] - a[1]),
          a[2] + alpha * (b[2] - a[2])};
}

std::array<float, 3> cross3(const std::array<float, 3> &a,
                            const std::array<float, 3> &b) noexcept {
  return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2],
          a[0] * b[1] - a[1] * b[0]};
}

float dot3(const std::array<float, 3> &a,
           const std::array<float, 3> &b) noexcept {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

std::array<float, 4> rotationMatrixToQuat(float r00, float r01, float r02,
                                          float r10, float r11, float r12,
                                          float r20, float r21,
                                          float r22) noexcept {
  const float trace = r00 + r11 + r22;
  if (trace > 0.0f) {
    const float s = 2.0f * std::sqrt(trace + 1.0f);
    const float invS = 1.0f / s;
    return normalizeQuat((r21 - r12) * invS, (r02 - r20) * invS,
                         (r10 - r01) * invS, 0.25f * s);
  }
  if (r00 > r11 && r00 > r22) {
    const float s = 2.0f * std::sqrt(std::max(0.0f, 1.0f + r00 - r11 - r22));
    if (s <= kEpsilon) {
      return {0.0f, 0.0f, 0.0f, 1.0f};
    }
    const float invS = 1.0f / s;
    return normalizeQuat(0.25f * s, (r01 + r10) * invS, (r02 + r20) * invS,
                         (r21 - r12) * invS);
  }
  if (r11 > r22) {
    const float s = 2.0f * std::sqrt(std::max(0.0f, 1.0f + r11 - r00 - r22));
    if (s <= kEpsilon) {
      return {0.0f, 0.0f, 0.0f, 1.0f};
    }
    const float invS = 1.0f / s;
    return normalizeQuat((r01 + r10) * invS, 0.25f * s, (r12 + r21) * invS,
                         (r02 - r20) * invS);
  }
  const float s = 2.0f * std::sqrt(std::max(0.0f, 1.0f + r22 - r00 - r11));
  if (s <= kEpsilon) {
    return {0.0f, 0.0f, 0.0f, 1.0f};
  }
  const float invS = 1.0f / s;
  return normalizeQuat((r02 + r20) * invS, (r12 + r21) * invS, 0.25f * s,
                       (r10 - r01) * invS);
}

AnimationNodeTrs decomposeLocalMatrix(const Matrix4 &colMajor) noexcept {
  AnimationNodeTrs trs{};
  trs.translation = {colMajor[12], colMajor[13], colMajor[14]};

  std::array<float, 3> c0{colMajor[0], colMajor[1], colMajor[2]};
  std::array<float, 3> c1{colMajor[4], colMajor[5], colMajor[6]};
  std::array<float, 3> c2{colMajor[8], colMajor[9], colMajor[10]};

  float sx = std::sqrt(dot3(c0, c0));
  float sy = std::sqrt(dot3(c1, c1));
  float sz = std::sqrt(dot3(c2, c2));

  const float det = dot3(c0, cross3(c1, c2));
  if (det < 0.0f) {
    sx = -sx;
  }
  trs.scale = {sx, sy, sz};

  const bool hasX = std::abs(sx) > kEpsilon;
  const bool hasY = std::abs(sy) > kEpsilon;
  const bool hasZ = std::abs(sz) > kEpsilon;

  if (hasX && hasY && hasZ) {
    const float invSx = 1.0f / sx;
    const float invSy = 1.0f / sy;
    const float invSz = 1.0f / sz;
    trs.rotation = rotationMatrixToQuat(
        c0[0] * invSx, c1[0] * invSy, c2[0] * invSz, c0[1] * invSx,
        c1[1] * invSy, c2[1] * invSz, c0[2] * invSx, c1[2] * invSy,
        c2[2] * invSz);
    return trs;
  }

  // Handle single zero-scale axis cleanly by completing a right-handed basis.
  auto normalizeVec = [](const std::array<float, 3> &v) {
    const float len = std::sqrt(dot3(v, v));
    if (len > kEpsilon) {
      const float inv = 1.0f / len;
      return std::array<float, 3>{v[0] * inv, v[1] * inv, v[2] * inv};
    }
    return std::array<float, 3>{0.0f, 0.0f, 0.0f};
  };

  if (hasX && hasY && !hasZ) {
    const auto r0 = normalizeVec(c0);
    const auto r1 = normalizeVec(c1);
    const auto r2 = normalizeVec(cross3(r0, r1));
    if (dot3(r2, r2) > 0.5f) {
      trs.rotation = rotationMatrixToQuat(r0[0], r1[0], r2[0], r0[1], r1[1],
                                          r2[1], r0[2], r1[2], r2[2]);
    }
  } else if (hasX && !hasY && hasZ) {
    const auto r0 = normalizeVec(c0);
    const auto r2 = normalizeVec(c2);
    const auto r1 = normalizeVec(cross3(r2, r0));
    if (dot3(r1, r1) > 0.5f) {
      trs.rotation = rotationMatrixToQuat(r0[0], r1[0], r2[0], r0[1], r1[1],
                                          r2[1], r0[2], r1[2], r2[2]);
    }
  } else if (!hasX && hasY && hasZ) {
    const auto r1 = normalizeVec(c1);
    const auto r2 = normalizeVec(c2);
    const auto r0 = normalizeVec(cross3(r1, r2));
    if (dot3(r0, r0) > 0.5f) {
      trs.rotation = rotationMatrixToQuat(r0[0], r1[0], r2[0], r0[1], r1[1],
                                          r2[1], r0[2], r1[2], r2[2]);
    }
  }
  return trs;
}

Affine3x4 affineFromTrs(const AnimationNodeTrs &trs) noexcept {
  const auto [x, y, z, w] = trs.rotation;
  const auto [sx, sy, sz] = trs.scale;
  const auto [tx, ty, tz] = trs.translation;

  const float xx = x * x;
  const float yy = y * y;
  const float zz = z * z;
  const float xy = x * y;
  const float xz = x * z;
  const float yz = y * z;
  const float wx = w * x;
  const float wy = w * y;
  const float wz = w * z;

  return Affine3x4{{
      (1.0f - 2.0f * (yy + zz)) * sx,
      (2.0f * (xy - wz)) * sy,
      (2.0f * (xz + wy)) * sz,
      tx,

      (2.0f * (xy + wz)) * sx,
      (1.0f - 2.0f * (xx + zz)) * sy,
      (2.0f * (yz - wx)) * sz,
      ty,

      (2.0f * (xz - wy)) * sx,
      (2.0f * (yz + wx)) * sy,
      (1.0f - 2.0f * (xx + yy)) * sz,
      tz,
  }};
}

std::uint8_t classifyPath(std::string_view path) noexcept {
  if (path == "translation") {
    return AnimationWorkspace::kPathTranslation;
  }
  if (path == "rotation") {
    return AnimationWorkspace::kPathRotation;
  }
  if (path == "scale") {
    return AnimationWorkspace::kPathScale;
  }
  return AnimationWorkspace::kPathInvalid;
}

std::uint8_t classifyInterp(std::string_view interpolation) noexcept {
  if (interpolation.empty() || interpolation == "LINEAR") {
    return AnimationWorkspace::kInterpLinear;
  }
  if (interpolation == "STEP") {
    return AnimationWorkspace::kInterpStep;
  }
  if (interpolation == "CUBICSPLINE") {
    return AnimationWorkspace::kInterpCubicSpline;
  }
  return AnimationWorkspace::kInterpInvalid;
}

float resolveSampleTime(double seconds, float duration, bool loop) noexcept {
  if (!std::isfinite(seconds)) {
    return 0.0f;
  }
  if (loop && duration > 0.0f) {
    const double d = static_cast<double>(duration);
    double wrapped = std::fmod(seconds, d);
    if (wrapped < 0.0) {
      wrapped += d;
    }
    if (wrapped == 0.0) {
      wrapped = 0.0; // Avoid negative zero.
    }
    return static_cast<float>(wrapped);
  }
  return static_cast<float>(std::max(0.0, seconds));
}

struct KeyframeSpan {
  std::size_t left = 0;
  std::size_t right = 0;
};

KeyframeSpan findKeyframeUncached(const std::vector<float> &times,
                                  float time) noexcept {
  const std::size_t n = times.size();
  if (n <= 1 || time < times[0]) {
    return {0, 0};
  }
  if (time >= times[n - 1]) {
    return {n - 1, n - 1};
  }
  const auto upper = std::upper_bound(times.begin(), times.end(), time);
  const std::size_t left =
      upper == times.begin()
          ? 0
          : static_cast<std::size_t>(upper - times.begin() - 1);
  const std::size_t right = std::min(left + 1, n - 1);
  return {left, right};
}

KeyframeSpan findKeyframeCached(const std::vector<float> &times, float time,
                                std::uint32_t &cursor) noexcept {
  const std::size_t n = times.size();
  if (n <= 1 || time < times[0]) {
    cursor = 0;
    return {0, 0};
  }
  if (time >= times[n - 1]) {
    cursor = static_cast<std::uint32_t>(n - 1);
    return {n - 1, n - 1};
  }

  const std::size_t maxLeft = n - 2;
  std::size_t k = std::min<std::size_t>(cursor, maxLeft);

  // O(1) steady-state hit: same interval as previous frame.
  if (times[k] <= time && time < times[k + 1]) {
    cursor = static_cast<std::uint32_t>(k);
    return {k, k + 1};
  }

  // O(1) steady forward playback: crossed into immediately next interval.
  if (k < maxLeft && times[k + 1] <= time && time < times[k + 2]) {
    ++k;
    cursor = static_cast<std::uint32_t>(k);
    return {k, k + 1};
  }

  // O(1) loop wrap back to start of clip.
  if (time < times[1]) {
    cursor = 0;
    return {0, 1};
  }

  // Narrowed binary search fallback for backward seeks or large jumps.
  const bool searchRight = time >= times[k + 1];
  const auto searchBegin =
      searchRight ? (times.begin() + static_cast<std::ptrdiff_t>(k + 1))
                  : times.begin();
  const auto searchEnd =
      searchRight ? times.end()
                  : (times.begin() + static_cast<std::ptrdiff_t>(k + 1));
  const auto upper = std::upper_bound(searchBegin, searchEnd, time);
  const std::size_t left =
      upper == times.begin()
          ? 0
          : static_cast<std::size_t>(upper - times.begin() - 1);
  const std::size_t right = std::min(left + 1, n - 1);
  cursor = static_cast<std::uint32_t>(left);
  return {left, right};
}

void sampleChannelIntoTrs(const AnimationChannel &channel,
                          std::uint8_t pathKind, std::uint8_t interpKind,
                          float time, std::uint32_t *cursorPtr,
                          AnimationNodeTrs &dst) noexcept {
  const std::size_t keyCount = channel.times.size();
  if (keyCount == 0 || pathKind == AnimationWorkspace::kPathInvalid ||
      interpKind == AnimationWorkspace::kInterpInvalid) {
    return;
  }

  if (interpKind == AnimationWorkspace::kInterpCubicSpline) {
    if (channel.values.size() < keyCount * 3) {
      return;
    }
    const KeyframeSpan span =
        cursorPtr != nullptr
            ? findKeyframeCached(channel.times, time, *cursorPtr)
            : findKeyframeUncached(channel.times, time);
    const std::size_t left = span.left;
    const std::size_t right = span.right;

    if (left == right) {
      const auto &v = channel.values[left * 3 + 1];
      if (pathKind == AnimationWorkspace::kPathRotation) {
        dst.rotation = normalizeQuat(v[0], v[1], v[2], v[3]);
      } else if (pathKind == AnimationWorkspace::kPathTranslation) {
        dst.translation = {v[0], v[1], v[2]};
      } else {
        dst.scale = {v[0], v[1], v[2]};
      }
      return;
    }

    const float dt = channel.times[right] - channel.times[left];
    const float s =
        dt > 0.0f ? std::clamp((time - channel.times[left]) / dt, 0.0f, 1.0f)
                  : 0.0f;
    const float s2 = s * s;
    const float s3 = s2 * s;
    const float h00 = 2.0f * s3 - 3.0f * s2 + 1.0f;
    const float h10 = (s3 - 2.0f * s2 + s) * dt;
    const float h01 = -2.0f * s3 + 3.0f * s2;
    const float h11 = (s3 - s2) * dt;

    const auto &v0 = channel.values[left * 3 + 1];
    const auto &b0 = channel.values[left * 3 + 2];
    const auto &a1 = channel.values[right * 3 + 0];
    const auto &v1 = channel.values[right * 3 + 1];

    if (pathKind == AnimationWorkspace::kPathRotation) {
      const float x = h00 * v0[0] + h10 * b0[0] + h01 * v1[0] + h11 * a1[0];
      const float y = h00 * v0[1] + h10 * b0[1] + h01 * v1[1] + h11 * a1[1];
      const float z = h00 * v0[2] + h10 * b0[2] + h01 * v1[2] + h11 * a1[2];
      const float w = h00 * v0[3] + h10 * b0[3] + h01 * v1[3] + h11 * a1[3];
      dst.rotation = normalizeQuat(x, y, z, w);
    } else {
      const std::array<float, 3> out{
          h00 * v0[0] + h10 * b0[0] + h01 * v1[0] + h11 * a1[0],
          h00 * v0[1] + h10 * b0[1] + h01 * v1[1] + h11 * a1[1],
          h00 * v0[2] + h10 * b0[2] + h01 * v1[2] + h11 * a1[2],
      };
      if (pathKind == AnimationWorkspace::kPathTranslation) {
        dst.translation = out;
      } else {
        dst.scale = out;
      }
    }
    return;
  }

  if (channel.values.size() < keyCount) {
    return;
  }
  const KeyframeSpan span =
      cursorPtr != nullptr
          ? findKeyframeCached(channel.times, time, *cursorPtr)
          : findKeyframeUncached(channel.times, time);
  const std::size_t left = span.left;
  const std::size_t right = span.right;

  if (interpKind == AnimationWorkspace::kInterpStep || left == right) {
    const auto &a = channel.values[left];
    if (pathKind == AnimationWorkspace::kPathRotation) {
      dst.rotation = normalizeQuat(a[0], a[1], a[2], a[3]);
    } else if (pathKind == AnimationWorkspace::kPathTranslation) {
      dst.translation = {a[0], a[1], a[2]};
    } else {
      dst.scale = {a[0], a[1], a[2]};
    }
    return;
  }

  const float dt = channel.times[right] - channel.times[left];
  const float alpha =
      dt > 0.0f ? std::clamp((time - channel.times[left]) / dt, 0.0f, 1.0f)
                : 0.0f;
  const auto &a = channel.values[left];
  const auto &b = channel.values[right];

  if (pathKind == AnimationWorkspace::kPathRotation) {
    dst.rotation = nlerpQuat(a, b, alpha);
  } else {
    const std::array<float, 3> out{
        a[0] + alpha * (b[0] - a[0]),
        a[1] + alpha * (b[1] - a[1]),
        a[2] + alpha * (b[2] - a[2]),
    };
    if (pathKind == AnimationWorkspace::kPathTranslation) {
      dst.translation = out;
    } else {
      dst.scale = out;
    }
  }
}

void prepareCursorForClip(AnimationCursorState *cursor, std::size_t clipIndex,
                          std::size_t channelCount) {
  if (cursor == nullptr) {
    return;
  }
  const auto clipIdx32 = static_cast<std::uint32_t>(clipIndex);
  if (cursor->clipIndex != clipIdx32 ||
      cursor->channelCursors.size() < channelCount) {
    cursor->clipIndex = clipIdx32;
    cursor->channelCursors.assign(channelCount, 0u);
  }
}

void buildParentTable(const PreparedModel &model,
                      std::vector<int> &parents) {
  const std::size_t nodeCount = model.nodes.size();
  parents.assign(nodeCount, -1);
  for (std::size_t i = 0; i < nodeCount; ++i) {
    for (const int child : model.nodes[i].children) {
      if (child >= 0 && static_cast<std::size_t>(child) < nodeCount &&
          parents[static_cast<std::size_t>(child)] < 0) {
        parents[static_cast<std::size_t>(child)] = static_cast<int>(i);
      }
    }
  }
}

void prepareWorkspaceModel(const PreparedModel &model,
                           AnimationWorkspace &ws) {
  const std::size_t nodeCount = model.nodes.size();
  buildParentTable(model, ws.parents);

  ws.topoOrder.clear();
  if (ws.topoOrder.capacity() < nodeCount) {
    ws.topoOrder.reserve(nodeCount);
  }
  for (std::size_t i = 0; i < nodeCount; ++i) {
    if (ws.parents[i] < 0) {
      ws.topoOrder.push_back(static_cast<int>(i));
    }
  }
  for (std::size_t q = 0; q < ws.topoOrder.size(); ++q) {
    const int idx = ws.topoOrder[q];
    for (const int child : model.nodes[static_cast<std::size_t>(idx)].children) {
      if (child >= 0 && static_cast<std::size_t>(child) < nodeCount &&
          ws.parents[static_cast<std::size_t>(child)] == idx) {
        ws.topoOrder.push_back(child);
      }
    }
  }

  ws.restLocal.resize(nodeCount);
  ws.restTrs.resize(nodeCount);
  for (std::size_t i = 0; i < nodeCount; ++i) {
    const Matrix4 &local = model.nodes[i].local;
    ws.restLocal[i] = affineFromMatrix4(local);
    ws.restTrs[i] = decomposeLocalMatrix(local);
  }

  const std::size_t skinCount = model.skins.size();
  ws.skinOffsets.resize(skinCount);
  std::size_t totalJoints = 0;
  for (const auto &skin : model.skins) {
    totalJoints += skin.joints.size();
  }
  ws.skinInverseBind.clear();
  if (ws.skinInverseBind.capacity() < totalJoints) {
    ws.skinInverseBind.reserve(totalJoints);
  }
  for (std::size_t s = 0; s < skinCount; ++s) {
    ws.skinOffsets[s] = ws.skinInverseBind.size();
    const auto &skin = model.skins[s];
    for (std::size_t j = 0; j < skin.joints.size(); ++j) {
      if (j < skin.inverseBind.size()) {
        ws.skinInverseBind.push_back(affineFromMatrix4(skin.inverseBind[j]));
      } else {
        ws.skinInverseBind.push_back(affineIdentity());
      }
    }
  }

  const std::size_t clipCount = model.animations.size();
  ws.clipChannelOffsets.resize(clipCount);
  std::size_t totalChannels = 0;
  for (const auto &anim : model.animations) {
    totalChannels += anim.channels.size();
  }
  ws.compiledChannels.clear();
  if (ws.compiledChannels.capacity() < totalChannels) {
    ws.compiledChannels.reserve(totalChannels);
  }
  for (std::size_t c = 0; c < clipCount; ++c) {
    ws.clipChannelOffsets[c] = ws.compiledChannels.size();
    for (const auto &ch : model.animations[c].channels) {
      const bool validNode =
          ch.node >= 0 && static_cast<std::size_t>(ch.node) < nodeCount;
      ws.compiledChannels.push_back(AnimationWorkspace::CompiledChannel{
          .node = validNode ? ch.node : -1,
          .path = validNode ? classifyPath(ch.path)
                            : AnimationWorkspace::kPathInvalid,
          .interp = validNode ? classifyInterp(ch.interpolation)
                              : AnimationWorkspace::kInterpInvalid,
      });
    }
  }

  ws.trsPrimary.resize(nodeCount);
  ws.trsSecondary.resize(nodeCount);
  ws.dirtyMask.resize(nodeCount);
  ws.worldMatrices.resize(nodeCount);
  ws.batchModel = &model;
}

void sampleCompiledClip(const PreparedModel &model, std::size_t clipIndex,
                        double seconds, bool loop, AnimationCursorState *cursor,
                        const AnimationWorkspace &ws,
                        std::vector<AnimationNodeTrs> &trsOut,
                        std::vector<std::uint8_t> &dirtyMask,
                        std::uint8_t dirtyBit) {
  const auto &clip = model.animations[clipIndex];
  const std::size_t channelCount = clip.channels.size();
  prepareCursorForClip(cursor, clipIndex, channelCount);

  const float sampleTime = resolveSampleTime(seconds, clip.duration, loop);
  const std::size_t metaBase = ws.clipChannelOffsets[clipIndex];
  std::uint32_t *cursorData =
      cursor != nullptr ? cursor->channelCursors.data() : nullptr;

  for (std::size_t chIdx = 0; chIdx < channelCount; ++chIdx) {
    const auto &meta = ws.compiledChannels[metaBase + chIdx];
    if (meta.node < 0) {
      continue;
    }
    const auto nodeIdx = static_cast<std::size_t>(meta.node);
    sampleChannelIntoTrs(clip.channels[chIdx], meta.path, meta.interp,
                         sampleTime,
                         cursorData != nullptr ? (cursorData + chIdx) : nullptr,
                         trsOut[nodeIdx]);
    dirtyMask[nodeIdx] |= dirtyBit;
  }
}

void evaluatePreparedWorld(const PreparedModel &model,
                           const AnimationEvalRequest &req,
                           AnimationWorkspace &ws) {
  const std::size_t nodeCount = model.nodes.size();
  if (nodeCount == 0) {
    return;
  }

  const std::size_t primaryClip =
      AnimationSystem::resolveClipIndex(model, req.clipIndex, req.clipName);
  const std::size_t crossFadeClip = AnimationSystem::resolveClipIndex(
      model, req.crossFadeClipIndex, req.crossFadeClipName);

  const float weight =
      std::isfinite(req.crossFadeWeight)
          ? std::clamp(req.crossFadeWeight, 0.0f, 1.0f)
          : 0.0f;

  const bool hasCrossFadeClip = crossFadeClip < model.animations.size();
  const bool useOnlyCrossFade = hasCrossFadeClip && weight >= 1.0f;
  const bool blendCrossFade =
      hasCrossFadeClip && weight > 0.0f && weight < 1.0f;

  std::memset(ws.dirtyMask.data(), 0, nodeCount);

  if (useOnlyCrossFade) {
    std::memcpy(ws.trsPrimary.data(), ws.restTrs.data(),
                nodeCount * sizeof(AnimationNodeTrs));
    sampleCompiledClip(model, crossFadeClip, req.crossFadeTime,
                       req.crossFadeLoop, req.crossFadeCursor, ws,
                       ws.trsPrimary, ws.dirtyMask, 1u);
  } else if (blendCrossFade) {
    std::memcpy(ws.trsPrimary.data(), ws.restTrs.data(),
                nodeCount * sizeof(AnimationNodeTrs));
    std::memcpy(ws.trsSecondary.data(), ws.restTrs.data(),
                nodeCount * sizeof(AnimationNodeTrs));
    if (primaryClip < model.animations.size()) {
      sampleCompiledClip(model, primaryClip, req.time, req.loop, req.cursor, ws,
                         ws.trsPrimary, ws.dirtyMask, 1u);
    }
    sampleCompiledClip(model, crossFadeClip, req.crossFadeTime,
                       req.crossFadeLoop, req.crossFadeCursor, ws,
                       ws.trsSecondary, ws.dirtyMask, 2u);
    for (std::size_t i = 0; i < nodeCount; ++i) {
      if (ws.dirtyMask[i] != 0) {
        auto &a = ws.trsPrimary[i];
        const auto &b = ws.trsSecondary[i];
        a.translation = lerpVec3(a.translation, b.translation, weight);
        a.rotation = nlerpQuat(a.rotation, b.rotation, weight);
        a.scale = lerpVec3(a.scale, b.scale, weight);
      }
    }
  } else if (primaryClip < model.animations.size()) {
    std::memcpy(ws.trsPrimary.data(), ws.restTrs.data(),
                nodeCount * sizeof(AnimationNodeTrs));
    sampleCompiledClip(model, primaryClip, req.time, req.loop, req.cursor, ws,
                       ws.trsPrimary, ws.dirtyMask, 1u);
  }

  for (const int idx : ws.topoOrder) {
    const auto i = static_cast<std::size_t>(idx);
    const Affine3x4 local = ws.dirtyMask[i] != 0
                                ? affineFromTrs(ws.trsPrimary[i])
                                : ws.restLocal[i];
    const int parent = ws.parents[i];
    ws.worldMatrices[i] =
        parent < 0 ? local
                   : multiplyAffine(
                         ws.worldMatrices[static_cast<std::size_t>(parent)],
                         local);
  }
}

void evaluatePreparedSkin(const PreparedModel &model,
                          const AnimationEvalRequest &req,
                          std::span<Affine3x4> skinOut,
                          AnimationWorkspace &ws) {
  evaluatePreparedWorld(model, req, ws);

  const auto &skin = model.skins[req.skinIndex];
  const std::size_t count = std::min(skinOut.size(), skin.joints.size());
  const std::size_t invBase = ws.skinOffsets[req.skinIndex];
  const std::size_t nodeCount = model.nodes.size();

  for (std::size_t j = 0; j < count; ++j) {
    const int jointNode = skin.joints[j];
    if (jointNode >= 0 && static_cast<std::size_t>(jointNode) < nodeCount) {
      skinOut[j] = multiplyAffine(
          ws.worldMatrices[static_cast<std::size_t>(jointNode)],
          ws.skinInverseBind[invBase + j]);
    } else {
      skinOut[j] = affineIdentity();
    }
  }
}

class BatchCacheResetGuard {
public:
  BatchCacheResetGuard(std::vector<AnimationWorkspace> &workspaces,
                       std::size_t count) noexcept
      : workspaces_(workspaces), count_(count) {}
  ~BatchCacheResetGuard() {
    const std::size_t limit = std::min(count_, workspaces_.size());
    for (std::size_t i = 0; i < limit; ++i) {
      workspaces_[i].clearBatchCache();
    }
  }

  BatchCacheResetGuard(const BatchCacheResetGuard &) = delete;
  BatchCacheResetGuard &operator=(const BatchCacheResetGuard &) = delete;

private:
  std::vector<AnimationWorkspace> &workspaces_;
  std::size_t count_;
};

class SingleCacheResetGuard {
public:
  explicit SingleCacheResetGuard(AnimationWorkspace &workspace) noexcept
      : workspace_(workspace) {}
  ~SingleCacheResetGuard() { workspace_.clearBatchCache(); }

  SingleCacheResetGuard(const SingleCacheResetGuard &) = delete;
  SingleCacheResetGuard &operator=(const SingleCacheResetGuard &) = delete;

private:
  AnimationWorkspace &workspace_;
};

void sampleClipSubset(const PreparedModel &model, std::size_t clipIndex,
                      double seconds, bool loop, AnimationCursorState *cursor,
                      const std::vector<std::uint8_t> &ancestorMask,
                      std::vector<AnimationNodeTrs> &trsOut,
                      std::vector<std::uint8_t> &dirtyMask,
                      std::uint8_t dirtyBit) {
  const auto &clip = model.animations[clipIndex];
  const std::size_t channelCount = clip.channels.size();
  prepareCursorForClip(cursor, clipIndex, channelCount);

  const float sampleTime = resolveSampleTime(seconds, clip.duration, loop);
  std::uint32_t *cursorData =
      cursor != nullptr ? cursor->channelCursors.data() : nullptr;

  for (std::size_t chIdx = 0; chIdx < channelCount; ++chIdx) {
    const auto &ch = clip.channels[chIdx];
    if (ch.node < 0 || static_cast<std::size_t>(ch.node) >= ancestorMask.size()) {
      continue;
    }
    const auto nodeIdx = static_cast<std::size_t>(ch.node);
    if (ancestorMask[nodeIdx] == 0) {
      continue;
    }
    sampleChannelIntoTrs(ch, classifyPath(ch.path),
                         classifyInterp(ch.interpolation), sampleTime,
                         cursorData != nullptr ? (cursorData + chIdx) : nullptr,
                         trsOut[nodeIdx]);
    dirtyMask[nodeIdx] |= dirtyBit;
  }
}

} // namespace

Affine3x4 affineIdentity() noexcept { return Affine3x4{}; }

Affine3x4 affineFromMatrix4(const Matrix4 &colMajor) noexcept {
  return Affine3x4{{
      colMajor[0], colMajor[4], colMajor[8], colMajor[12],
      colMajor[1], colMajor[5], colMajor[9], colMajor[13],
      colMajor[2], colMajor[6], colMajor[10], colMajor[14],
  }};
}

Matrix4 matrix4FromAffine(const Affine3x4 &affine) noexcept {
  const auto &m = affine.m;
  return Matrix4{
      m[0], m[4], m[8],  0.0f,
      m[1], m[5], m[9],  0.0f,
      m[2], m[6], m[10], 0.0f,
      m[3], m[7], m[11], 1.0f,
  };
}

Affine3x4 multiplyAffine(const Affine3x4 &a, const Affine3x4 &b) noexcept {
  const auto &am = a.m;
  const auto &bm = b.m;
  return Affine3x4{{
      am[0] * bm[0] + am[1] * bm[4] + am[2] * bm[8],
      am[0] * bm[1] + am[1] * bm[5] + am[2] * bm[9],
      am[0] * bm[2] + am[1] * bm[6] + am[2] * bm[10],
      am[0] * bm[3] + am[1] * bm[7] + am[2] * bm[11] + am[3],

      am[4] * bm[0] + am[5] * bm[4] + am[6] * bm[8],
      am[4] * bm[1] + am[5] * bm[5] + am[6] * bm[9],
      am[4] * bm[2] + am[5] * bm[6] + am[6] * bm[10],
      am[4] * bm[3] + am[5] * bm[7] + am[6] * bm[11] + am[7],

      am[8] * bm[0] + am[9] * bm[4] + am[10] * bm[8],
      am[8] * bm[1] + am[9] * bm[5] + am[10] * bm[9],
      am[8] * bm[2] + am[9] * bm[6] + am[10] * bm[10],
      am[8] * bm[3] + am[9] * bm[7] + am[10] * bm[11] + am[11],
  }};
}

std::size_t AnimationSystem::resolveClipIndex(
    const PreparedModel &model, std::size_t clipIndex,
    std::string_view clipName) noexcept {
  if (clipIndex != AnimationEvalRequest::kInvalidClip) {
    return clipIndex < model.animations.size()
               ? clipIndex
               : AnimationEvalRequest::kInvalidClip;
  }
  if (!clipName.empty()) {
    for (std::size_t i = 0; i < model.animations.size(); ++i) {
      if (model.animations[i].name == clipName) {
        return i;
      }
    }
  }
  return AnimationEvalRequest::kInvalidClip;
}

AnimationBatchResult AnimationSystem::evaluateBatch(
    std::span<const AnimationEvalRequest> requests,
    std::span<Affine3x4> paletteOut,
    std::vector<AnimationWorkspace> &workspaces, WorkerPool *pool) {
  if (requests.empty()) {
    return {};
  }

  const std::size_t neededWorkspaces =
      pool != nullptr ? pool->workerCount() : 1;
  if (workspaces.size() < neededWorkspaces) {
    workspaces.resize(neededWorkspaces);
  }
  std::size_t maxNodes = 0;
  std::size_t maxSkins = 0;
  std::size_t maxSkinJoints = 0;
  std::size_t maxClips = 0;
  std::size_t maxChannels = 0;
  const PreparedModel *prevModel = nullptr;
  for (const auto &req : requests) {
    if ((!req.visible && !req.updateWhenOffscreen) || req.model == nullptr ||
        req.model == prevModel) {
      continue;
    }
    prevModel = req.model;
    maxNodes = std::max(maxNodes, req.model->nodes.size());
    maxSkins = std::max(maxSkins, req.model->skins.size());
    std::size_t joints = 0;
    for (const auto &skin : req.model->skins) {
      joints += skin.joints.size();
    }
    maxSkinJoints = std::max(maxSkinJoints, joints);
    maxClips = std::max(maxClips, req.model->animations.size());
    std::size_t channels = 0;
    for (const auto &anim : req.model->animations) {
      channels += anim.channels.size();
    }
    maxChannels = std::max(maxChannels, channels);
  }
  for (std::size_t i = 0; i < neededWorkspaces; ++i) {
    auto &ws = workspaces[i];
    ws.clearBatchCache();
    ws.lastEvaluated = 0;
    ws.lastCulled = 0;
    if (ws.parents.capacity() < maxNodes) {
      ws.parents.reserve(maxNodes);
    }
    if (ws.topoOrder.capacity() < maxNodes) {
      ws.topoOrder.reserve(maxNodes);
    }
    if (ws.restLocal.capacity() < maxNodes) {
      ws.restLocal.reserve(maxNodes);
    }
    if (ws.restTrs.capacity() < maxNodes) {
      ws.restTrs.reserve(maxNodes);
    }
    if (ws.trsPrimary.capacity() < maxNodes) {
      ws.trsPrimary.reserve(maxNodes);
    }
    if (ws.trsSecondary.capacity() < maxNodes) {
      ws.trsSecondary.reserve(maxNodes);
    }
    if (ws.dirtyMask.capacity() < maxNodes) {
      ws.dirtyMask.reserve(maxNodes);
    }
    if (ws.worldMatrices.capacity() < maxNodes) {
      ws.worldMatrices.reserve(maxNodes);
    }
    if (ws.skinOffsets.capacity() < maxSkins) {
      ws.skinOffsets.reserve(maxSkins);
    }
    if (ws.skinInverseBind.capacity() < maxSkinJoints) {
      ws.skinInverseBind.reserve(maxSkinJoints);
    }
    if (ws.clipChannelOffsets.capacity() < maxClips) {
      ws.clipChannelOffsets.reserve(maxClips);
    }
    if (ws.compiledChannels.capacity() < maxChannels) {
      ws.compiledChannels.reserve(maxChannels);
    }
  }
  BatchCacheResetGuard resetGuard(workspaces, neededWorkspaces);

  auto evaluateRange = [&](std::size_t workerIndex, std::size_t begin,
                           std::size_t end) {
    auto &ws = workspaces[workerIndex];
    for (std::size_t i = begin; i < end; ++i) {
      const auto &req = requests[i];
      if (!req.visible && !req.updateWhenOffscreen) {
        ++ws.lastCulled;
        continue;
      }
      if (req.model == nullptr || req.skinIndex >= req.model->skins.size()) {
        continue;
      }
      const auto &skin = req.model->skins[req.skinIndex];
      const std::size_t jointCount =
          req.paletteCount == 0
              ? skin.joints.size()
              : std::min(req.paletteCount, skin.joints.size());
      if (req.paletteOffset > paletteOut.size() ||
          jointCount > paletteOut.size() - req.paletteOffset) {
        throw std::out_of_range(
            "AnimationSystem::evaluateBatch: paletteOut slice out of range");
      }
      if (ws.batchModel != req.model) {
        prepareWorkspaceModel(*req.model, ws);
      }
      evaluatePreparedSkin(*req.model, req,
                           paletteOut.subspan(req.paletteOffset, jointCount),
                           ws);
      ++ws.lastEvaluated;
    }
  };

  if (pool != nullptr) {
    pool->parallelForIndexed(requests.size(), kDefaultBatchSize, evaluateRange);
  } else {
    evaluateRange(0, 0, requests.size());
  }

  AnimationBatchResult result{};
  for (std::size_t i = 0; i < neededWorkspaces; ++i) {
    result.evaluated += workspaces[i].lastEvaluated;
    result.culled += workspaces[i].lastCulled;
  }
  return result;
}

void AnimationSystem::evaluateSkinPalette(const PreparedModel &model,
                                          const AnimationEvalRequest &req,
                                          std::span<Affine3x4> skinOut,
                                          AnimationWorkspace &scratch) {
  if (req.skinIndex >= model.skins.size()) {
    throw std::out_of_range(
        "AnimationSystem::evaluateSkinPalette: skinIndex out of range");
  }
  scratch.clearBatchCache();
  SingleCacheResetGuard resetGuard(scratch);
  prepareWorkspaceModel(model, scratch);
  evaluatePreparedSkin(model, req, skinOut, scratch);
}

Affine3x4 AnimationSystem::evaluateJointWorld(const PreparedModel &model,
                                              const AnimationEvalRequest &req,
                                              int nodeIndex,
                                              AnimationWorkspace &scratch) {
  const std::size_t nodeCount = model.nodes.size();
  if (nodeIndex < 0 || static_cast<std::size_t>(nodeIndex) >= nodeCount) {
    throw std::out_of_range(
        "AnimationSystem::evaluateJointWorld: nodeIndex out of range");
  }

  buildParentTable(model, scratch.parents);
  if (scratch.ancestorMask.size() < nodeCount) {
    scratch.ancestorMask.resize(nodeCount, 0u);
  }

  scratch.ancestorChain.clear();
  int current = nodeIndex;
  for (std::size_t steps = 0; current >= 0 && steps < nodeCount; ++steps) {
    const auto idx = static_cast<std::size_t>(current);
    if (scratch.ancestorMask[idx] != 0) {
      break; // Defensive cycle guard.
    }
    scratch.ancestorMask[idx] = 1u;
    scratch.ancestorChain.push_back(current);
    current = scratch.parents[idx];
  }
  std::reverse(scratch.ancestorChain.begin(), scratch.ancestorChain.end());

  // Always clean up ancestorMask entries in O(depth) before returning.
  struct AncestorMaskGuard {
    std::vector<int> &chain;
    std::vector<std::uint8_t> &mask;
    AncestorMaskGuard(std::vector<int> &c,
                      std::vector<std::uint8_t> &m) noexcept
        : chain(c), mask(m) {}
    ~AncestorMaskGuard() {
      for (const int idx : chain) {
        mask[static_cast<std::size_t>(idx)] = 0u;
      }
    }
    AncestorMaskGuard(const AncestorMaskGuard &) = delete;
    AncestorMaskGuard &operator=(const AncestorMaskGuard &) = delete;
    AncestorMaskGuard(AncestorMaskGuard &&) = delete;
    AncestorMaskGuard &operator=(AncestorMaskGuard &&) = delete;
  } maskGuard(scratch.ancestorChain, scratch.ancestorMask);

  if (scratch.trsPrimary.size() < nodeCount) {
    scratch.trsPrimary.resize(nodeCount);
  }
  if (scratch.trsSecondary.size() < nodeCount) {
    scratch.trsSecondary.resize(nodeCount);
  }
  if (scratch.dirtyMask.size() < nodeCount) {
    scratch.dirtyMask.resize(nodeCount, 0u);
  }

  const std::size_t primaryClip =
      resolveClipIndex(model, req.clipIndex, req.clipName);
  const std::size_t crossFadeClip =
      resolveClipIndex(model, req.crossFadeClipIndex, req.crossFadeClipName);
  const float weight =
      std::isfinite(req.crossFadeWeight)
          ? std::clamp(req.crossFadeWeight, 0.0f, 1.0f)
          : 0.0f;

  const bool hasCrossFadeClip = crossFadeClip < model.animations.size();
  const bool useOnlyCrossFade = hasCrossFadeClip && weight >= 1.0f;
  const bool blendCrossFade =
      hasCrossFadeClip && weight > 0.0f && weight < 1.0f;

  for (const int idx : scratch.ancestorChain) {
    const auto i = static_cast<std::size_t>(idx);
    scratch.dirtyMask[i] = 0u;
    const AnimationNodeTrs rest = decomposeLocalMatrix(model.nodes[i].local);
    scratch.trsPrimary[i] = rest;
    if (blendCrossFade) {
      scratch.trsSecondary[i] = rest;
    }
  }

  if (useOnlyCrossFade) {
    sampleClipSubset(model, crossFadeClip, req.crossFadeTime, req.crossFadeLoop,
                     req.crossFadeCursor, scratch.ancestorMask,
                     scratch.trsPrimary, scratch.dirtyMask, 1u);
  } else if (blendCrossFade) {
    if (primaryClip < model.animations.size()) {
      sampleClipSubset(model, primaryClip, req.time, req.loop, req.cursor,
                       scratch.ancestorMask, scratch.trsPrimary,
                       scratch.dirtyMask, 1u);
    }
    sampleClipSubset(model, crossFadeClip, req.crossFadeTime, req.crossFadeLoop,
                     req.crossFadeCursor, scratch.ancestorMask,
                     scratch.trsSecondary, scratch.dirtyMask, 2u);
    for (const int idx : scratch.ancestorChain) {
      const auto i = static_cast<std::size_t>(idx);
      if (scratch.dirtyMask[i] != 0) {
        auto &a = scratch.trsPrimary[i];
        const auto &b = scratch.trsSecondary[i];
        a.translation = lerpVec3(a.translation, b.translation, weight);
        a.rotation = nlerpQuat(a.rotation, b.rotation, weight);
        a.scale = lerpVec3(a.scale, b.scale, weight);
      }
    }
  } else if (primaryClip < model.animations.size()) {
    sampleClipSubset(model, primaryClip, req.time, req.loop, req.cursor,
                     scratch.ancestorMask, scratch.trsPrimary,
                     scratch.dirtyMask, 1u);
  }

  Affine3x4 world = affineIdentity();
  for (const int idx : scratch.ancestorChain) {
    const auto i = static_cast<std::size_t>(idx);
    const Affine3x4 local =
        scratch.dirtyMask[i] != 0
            ? affineFromTrs(scratch.trsPrimary[i])
            : affineFromMatrix4(model.nodes[i].local);
    world = multiplyAffine(world, local);
  }
  return world;
}

} // namespace nodetool::game
