#pragma once

#include "assets/PreparedAssets.h"
#include "core/WorkerPool.h"

#include <array>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <span>
#include <string_view>
#include <vector>

namespace nodetool::game {

/**
 * Row-major 3x4 affine matrix matching GPU VSMainSkinned joint palette layout
 * (3 vec4 rows with implicit 4th row [0, 0, 0, 1]):
 *   row 0: m[0], m[1], m[2],  m[3]   (tx = m[3])
 *   row 1: m[4], m[5], m[6],  m[7]   (ty = m[7])
 *   row 2: m[8], m[9], m[10], m[11]  (tz = m[11])
 */
struct Affine3x4 {
  std::array<float, 12> m{
      1.0f, 0.0f, 0.0f, 0.0f,
      0.0f, 1.0f, 0.0f, 0.0f,
      0.0f, 0.0f, 1.0f, 0.0f,
  };

  bool operator==(const Affine3x4 &) const = default;
};

[[nodiscard]] Affine3x4 affineIdentity() noexcept;
[[nodiscard]] Affine3x4 affineFromMatrix4(const Matrix4 &columnMajor) noexcept;
[[nodiscard]] Matrix4 matrix4FromAffine(const Affine3x4 &affine) noexcept;
[[nodiscard]] Affine3x4 multiplyAffine(const Affine3x4 &a,
                                       const Affine3x4 &b) noexcept;

/**
 * Per-animator keyframe cursor cache for O(1) steady forward playback.
 *
 * Thread affinity: Single-thread / caller-owned per-animator state. Concurrent
 * requests inside evaluateBatch() must reference disjoint AnimationCursorState
 * instances.
 */
struct AnimationCursorState {
  std::uint32_t clipIndex = 0;
  std::vector<std::uint32_t> channelCursors;

  void reset() noexcept {
    clipIndex = 0;
    channelCursors.clear();
  }
};

struct AnimationNodeTrs {
  std::array<float, 3> translation{0.0f, 0.0f, 0.0f};
  std::array<float, 4> rotation{0.0f, 0.0f, 0.0f, 1.0f};
  std::array<float, 3> scale{1.0f, 1.0f, 1.0f};
};

/**
 * Reusable per-worker scratch buffers for zero-allocation steady-state pose
 * evaluation.
 *
 * Thread affinity: Single-thread scratch buffer. During evaluateBatch(), each
 * participating thread exclusively owns workspaces[workerIndex].
 */
struct alignas(64) AnimationWorkspace {
  static constexpr std::uint8_t kPathTranslation = 0;
  static constexpr std::uint8_t kPathRotation = 1;
  static constexpr std::uint8_t kPathScale = 2;
  static constexpr std::uint8_t kPathInvalid = 255;

  static constexpr std::uint8_t kInterpLinear = 0;
  static constexpr std::uint8_t kInterpStep = 1;
  static constexpr std::uint8_t kInterpCubicSpline = 2;
  static constexpr std::uint8_t kInterpInvalid = 255;

  struct CompiledChannel {
    int node = -1;
    std::uint8_t path = kPathInvalid;
    std::uint8_t interp = kInterpInvalid;
  };

  // Transient per-batch rig representation (cleared at the start and end of
  // every top-level evaluation so stale pointers never persist across calls).
  const PreparedModel *batchModel = nullptr;
  std::vector<int> parents;
  std::vector<int> topoOrder;
  std::vector<Affine3x4> restLocal;
  std::vector<AnimationNodeTrs> restTrs;
  std::vector<std::size_t> skinOffsets;
  std::vector<Affine3x4> skinInverseBind;
  std::vector<std::size_t> clipChannelOffsets;
  std::vector<CompiledChannel> compiledChannels;

  // Per-character scratch buffers reused across characters and frames.
  std::vector<AnimationNodeTrs> trsPrimary;
  std::vector<AnimationNodeTrs> trsSecondary;
  std::vector<std::uint8_t> dirtyMask;
  std::vector<Affine3x4> worldMatrices;

  // Ancestor-chain scratch for lazy single-joint queries.
  std::vector<int> ancestorChain;
  std::vector<std::uint8_t> ancestorMask;

  // Per-worker batch statistics aggregated on the calling thread after join.
  std::size_t lastEvaluated = 0;
  std::size_t lastCulled = 0;

  void clearBatchCache() noexcept { batchModel = nullptr; }
};

struct AnimationEvalRequest {
  static constexpr std::size_t kInvalidClip =
      std::numeric_limits<std::size_t>::max();

  const PreparedModel *model = nullptr;
  std::size_t skinIndex = 0;

  // Primary clip (resolved by clipIndex when != kInvalidClip, else clipName).
  std::size_t clipIndex = kInvalidClip;
  std::string_view clipName{};
  double time = 0.0;
  bool loop = true;

  // Optional cross-fade target clip (weight 0 = 100% primary, 1 = 100% target).
  std::size_t crossFadeClipIndex = kInvalidClip;
  std::string_view crossFadeClipName{};
  double crossFadeTime = 0.0;
  bool crossFadeLoop = true;
  float crossFadeWeight = 0.0f;

  // Optional caller-owned per-animator keyframe cursor caches.
  AnimationCursorState *cursor = nullptr;
  AnimationCursorState *crossFadeCursor = nullptr;

  // Destination slice in paletteOut for evaluateBatch().
  std::size_t paletteOffset = 0;
  std::size_t paletteCount = 0; // 0 = model->skins[skinIndex].joints.size()

  // Visibility culling control for evaluateBatch().
  bool visible = true;
  bool updateWhenOffscreen = false;
};

struct AnimationBatchResult {
  std::size_t evaluated = 0;
  std::size_t culled = 0;
  bool operator==(const AnimationBatchResult &) const = default;
};

/**
 * Pure deterministic headless skeletal animation evaluator.
 *
 * Thread affinity: Stateless and thread-safe. All methods are static and read
 * immutable PreparedModel data while writing only to caller-owned output
 * slices, workspaces, and cursor states. Callable identically from the render
 * thread (GPU skinning palettes) and from simulation (lazy socket queries).
 */
class AnimationSystem {
public:
  static constexpr std::size_t kDefaultBatchSize = 16;

  [[nodiscard]] static std::size_t
  resolveClipIndex(const PreparedModel &model, std::size_t clipIndex,
                   std::string_view clipName) noexcept;

  static AnimationBatchResult
  evaluateBatch(std::span<const AnimationEvalRequest> requests,
                std::span<Affine3x4> paletteOut,
                std::vector<AnimationWorkspace> &workspaces,
                WorkerPool *pool = nullptr);

  static void evaluateSkinPalette(const PreparedModel &model,
                                  const AnimationEvalRequest &req,
                                  std::span<Affine3x4> skinOut,
                                  AnimationWorkspace &scratch);

  [[nodiscard]] static Affine3x4
  evaluateJointWorld(const PreparedModel &model,
                     const AnimationEvalRequest &req, int nodeIndex,
                     AnimationWorkspace &scratch);
};

} // namespace nodetool::game
