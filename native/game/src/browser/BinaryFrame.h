#pragma once
// Thread affinity: stateless binary codec functions (no shared mutable state).
// Strictly JSON-free: never includes <nlohmann/json.hpp> or JSON boundary codecs.

#include "NativeGameTypes.h"
#include "core/RuntimeTypes.h"
#include <cstddef>
#include <cstdint>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::game::browser {

inline constexpr std::uint32_t kBinaryFrameMagic = 0x4642474Eu; // 'NGBF' little-endian
inline constexpr std::uint32_t kBinaryFrameVersion = 1u;
inline constexpr std::uint32_t kBinaryInputMagic = 0x4942474Eu; // 'NGBI' little-endian
inline constexpr std::uint32_t kBinaryInputVersion = 1u;

inline constexpr std::uint32_t kBinaryNoString = 0xFFFFFFFFu;
inline constexpr std::uint32_t kBinarySectionCount = 15u;
inline constexpr std::size_t kBinaryFrameFixedHeaderBytes = 64u;
inline constexpr std::size_t kBinarySectionDescriptorBytes = 16u;
inline constexpr std::size_t kBinaryFrameHeaderBytes =
    kBinaryFrameFixedHeaderBytes + kBinarySectionCount * kBinarySectionDescriptorBytes; // 304
inline constexpr std::size_t kBinaryInputHeaderBytes = 72u;

inline constexpr std::size_t kBinaryMaxFrameBytes = std::size_t{16} * 1024 * 1024;
inline constexpr std::size_t kBinaryMaxInputBytes = 65536u;
inline constexpr std::size_t kBinaryMaxPacketBytes = 65536u;

enum class BinarySection : std::uint32_t {
  StringIndex = 0,
  StringData = 1,
  SceneCamera = 2,
  AuthoredOrder = 3,
  WorldTransforms = 4,
  Entities = 5,
  EntityAux = 6,
  Particles = 7,
  Hud = 8,
  Events = 9,
  PresentationEvents = 10,
  Music = 11,
  HostRequests = 12,
  QueryResults = 13,
  Logs = 14,
};

inline constexpr std::uint32_t kFrameFlagHasCamera = 1u << 0u;
inline constexpr std::uint32_t kFrameFlagHasEnvironment = 1u << 1u;
inline constexpr std::uint32_t kFrameFlagHasPresentation = 1u << 2u;
inline constexpr std::uint32_t kFrameFlagHasUi = 1u << 3u;
inline constexpr std::uint32_t kFrameFlagHasLighting2D = 1u << 4u;

inline constexpr std::uint32_t kStrideStringIndex = 8u;
inline constexpr std::uint32_t kStrideAuthoredOrder = 16u;
inline constexpr std::uint32_t kStrideWorldTransform3D = 88u;
inline constexpr std::uint32_t kStrideWorldTransform2D = 48u;
inline constexpr std::uint32_t kStrideEntity3D = 184u;
inline constexpr std::uint32_t kStrideEntity2D = 120u;
inline constexpr std::uint32_t kStrideParticle3D = 168u;
inline constexpr std::uint32_t kStrideHud = 56u;
inline constexpr std::uint32_t kStrideEvent = 40u;
inline constexpr std::uint32_t kStridePresentationEvent = 80u;
inline constexpr std::uint32_t kStrideQueryResult = 72u;
inline constexpr std::uint32_t kStrideLog = 24u;

inline constexpr std::uint32_t kInputFlagHasMove = 1u << 0u;
inline constexpr std::uint32_t kInputFlagMoveIs2D = 1u << 1u;
inline constexpr std::uint32_t kInputFlagJump = 1u << 2u;
inline constexpr std::uint32_t kInputFlagHasLook = 1u << 3u;

struct BinarySectionDescriptor {
  std::uint32_t offset = 0;
  std::uint32_t length = 0;
  std::uint32_t stride = 0;
  std::uint32_t count = 0;
};

struct DecodedBinaryTickInput {
  std::string sessionId;
  TickInput input;
};

// Encodes a typed NativeFrame into a versioned little-endian NGBF v1 byte buffer.
// Reuses `out` capacity to avoid repeated heap allocations on hot ticks.
// Throws Error("validation_error" | "resource_limit") on non-finite values or bound violations.
void encodeBinaryFrame(const schema::NativeFrame &frame, std::uint64_t frameSeq,
                       std::vector<std::uint8_t> &out);

// Decodes and strictly validates an NGBF v1 byte buffer back into a typed NativeFrame.
// Rejects bad magic/version, out-of-range offsets/lengths/strides/counts, and non-finite numbers.
schema::NativeFrame decodeBinaryFrame(std::span<const std::uint8_t> bytes,
                                      std::uint64_t *outFrameSeq = nullptr);

// Encodes a sessionId + TickInput into an NGBI v1 little-endian byte buffer.
void encodeBinaryTickInput(std::string_view sessionId, const TickInput &input,
                           std::vector<std::uint8_t> &out);

// Decodes and strictly validates an NGBI v1 byte buffer.
DecodedBinaryTickInput decodeBinaryTickInput(std::span<const std::uint8_t> bytes);

} // namespace nodetool::game::browser
