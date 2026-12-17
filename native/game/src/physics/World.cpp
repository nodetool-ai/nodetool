#include "World.h"
#include "core/Error.h"
#include "physics/CharacterMotor.h"

#include <Jolt/Jolt.h>

#include <Jolt/Core/Factory.h>
#include <Jolt/Core/JobSystemSingleThreaded.h>
#include <Jolt/Core/TempAllocator.h>
#include <Jolt/Physics/Body/BodyCreationSettings.h>
#include <Jolt/Physics/Body/BodyLock.h>
#include <Jolt/Physics/Body/BodyLockMulti.h>
#include <Jolt/Physics/Character/CharacterVirtual.h>
#include <Jolt/Physics/Collision/CastResult.h>
#include <Jolt/Physics/Collision/ContactListener.h>
#include <Jolt/Physics/Collision/RayCast.h>
#include <Jolt/Physics/Collision/Shape/BoxShape.h>
#include <Jolt/Physics/Collision/Shape/CapsuleShape.h>
#include <Jolt/Physics/Collision/Shape/MeshShape.h>
#include <Jolt/Physics/Collision/Shape/SphereShape.h>
#include <Jolt/Physics/Collision/Shape/StaticCompoundShape.h>
#include <Jolt/Physics/Constraints/HingeConstraint.h>
#include <Jolt/Physics/PhysicsSystem.h>
#include <Jolt/Physics/StateRecorderImpl.h>
#include <Jolt/RegisterTypes.h>

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <compare>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <map>
#include <mutex>
#include <optional>
#include <set>
#include <span>
#include <string>
#include <string_view>
#include <type_traits>
#include <utility>
#include <vector>

namespace nodetool::game {
namespace {

constexpr double kPi = 3.14159265358979323846;
constexpr std::array<std::uint8_t, 8> kSnapshotMagic = {'N', 'T', 'P', 'H',
                                                        'Y', 'S', '0', '1'};
constexpr std::uint32_t kSnapshotFormatVersionV1 = 1U;
constexpr std::uint32_t kSnapshotFormatVersion = 2U;
constexpr std::size_t kMaxSnapshotBytes = std::size_t{16} * 1024 * 1024;
constexpr std::uint32_t kMaxBodies = 20000U;
constexpr std::uint32_t kMaxJoints = 1024U;
constexpr std::uint32_t kMaxSubShapeContacts = 100000U;
constexpr std::size_t kMaxCompoundSubShapes = 64U;

struct SubShapeContactKey {
  JPH::uint32 body1 = 0;
  JPH::uint32 subShape1 = 0;
  JPH::uint32 body2 = 0;
  JPH::uint32 subShape2 = 0;
  auto operator<=>(const SubShapeContactKey &) const = default;
};

SubShapeContactKey makeSubShapeContactKey(JPH::uint32 bodyA,
                                          JPH::uint32 subA,
                                          JPH::uint32 bodyB,
                                          JPH::uint32 subB) noexcept {
  if (bodyA < bodyB || (bodyA == bodyB && subA <= subB)) {
    return SubShapeContactKey{bodyA, subA, bodyB, subB};
  }
  return SubShapeContactKey{bodyB, subB, bodyA, subA};
}

struct BodyAllocatorState {
  std::uint32_t nextBodySlot = 0;
  std::vector<std::uint32_t> freeBodySlots;
  std::map<std::uint32_t, std::uint8_t> slotSequences;
};

class Broad final : public JPH::BroadPhaseLayerInterface {
public:
  JPH::uint GetNumBroadPhaseLayers() const override { return 1; }
  JPH::BroadPhaseLayer GetBroadPhaseLayer(JPH::ObjectLayer) const override {
    return JPH::BroadPhaseLayer(0);
  }
};
class BroadFilter final : public JPH::ObjectVsBroadPhaseLayerFilter {
public:
  bool ShouldCollide(JPH::ObjectLayer, JPH::BroadPhaseLayer) const override {
    return true;
  }
};
class PairFilter final : public JPH::ObjectLayerPairFilter {
public:
  bool ShouldCollide(JPH::ObjectLayer a, JPH::ObjectLayer b) const override {
    return ((a & 65535U) & (1U << (b >> 16U))) != 0 &&
           ((b & 65535U) & (1U << (a >> 16U))) != 0;
  }
};

JPH::ObjectLayer makeObjectLayer(std::int64_t group, std::int64_t mask) {
  if (group < 0 || group > 15 || mask < 0 || mask > 65535) {
    throw Error("validation_error", "Invalid collision layer or mask");
  }
  return (static_cast<JPH::ObjectLayer>(group) << 16U) |
         static_cast<JPH::ObjectLayer>(mask);
}

JPH::ObjectLayer colliderLayer(const std::optional<schema::NativeGameCollider> &collider) {
  if (!collider.has_value()) {
    return makeObjectLayer(0, 65535);
  }
  if (const auto *primitive = std::get_if<schema::NativeGameColliderOption0>(&*collider)) {
    return makeObjectLayer(primitive->layer, primitive->mask);
  }
  if (const auto *mesh = std::get_if<schema::NativeGameColliderOption1>(&*collider)) {
    return makeObjectLayer(mesh->layer, mesh->mask);
  }
  if (const auto *compound = std::get_if<schema::NativeGameColliderOption2>(&*collider)) {
    return makeObjectLayer(compound->layer, compound->mask);
  }
  return makeObjectLayer(0, 65535);
}

JPH::Vec3 toJoltVec(const Vec3 &v) {
  for (double n : v) {
    if (!std::isfinite(n) || std::abs(n) > 1000000.) {
      throw Error("validation_error",
                  "Physics vector exceeds finite world bounds");
    }
  }
  return JPH::Vec3(static_cast<float>(v[0]), static_cast<float>(v[1]),
                   static_cast<float>(v[2]));
}

JPH::Quat toJoltQuat(const Quat &r) {
  return JPH::Quat(static_cast<float>(r[0]), static_cast<float>(r[1]),
                   static_cast<float>(r[2]), static_cast<float>(r[3]));
}

JPH::Quat toNormalizedJoltQuat(const Quat &r) {
  for (double n : r) {
    if (!std::isfinite(n)) {
      throw Error("validation_error", "Physics quaternion must be finite");
    }
  }
  const JPH::Quat q = toJoltQuat(r);
  if (q.LengthSq() < 1e-10F) {
    throw Error("validation_error", "Physics quaternion must be non-zero");
  }
  return q.Normalized();
}

Vec3 fromJoltVec(JPH::Vec3Arg v) {
  return Vec3{static_cast<double>(v.GetX()), static_cast<double>(v.GetY()),
              static_cast<double>(v.GetZ())};
}

Vec3 fromJoltPos(JPH::RVec3Arg v) {
  return Vec3{static_cast<double>(v.GetX()), static_cast<double>(v.GetY()),
              static_cast<double>(v.GetZ())};
}

double requireRange(double value, double minVal, double maxVal,
                    const char *message) {
  if (!std::isfinite(value) || value < minVal || value > maxVal) {
    throw Error("validation_error", message);
  }
  return value;
}

double requirePositiveRange(double value, double maxVal, const char *message) {
  if (!std::isfinite(value) || value <= 0.0 || value > maxVal) {
    throw Error("validation_error", message);
  }
  return value;
}

JPH::Vec3 perpendicularAxis(JPH::Vec3Arg unitAxis) {
  const JPH::Vec3 ref = (std::abs(unitAxis.GetX()) < 0.9F) ? JPH::Vec3::sAxisX()
                                                           : JPH::Vec3::sAxisY();
  return unitAxis.Cross(ref).Normalized();
}

JPH::RefConst<JPH::Shape> buildPrimitiveShape(
    schema::NativeGameColliderOption0Shape shapeKind,
    const Vec3 &halfExtents,
    double radiusVal,
    double halfHeightVal,
    double &outVolume) {
  if (shapeKind == schema::NativeGameColliderOption0Shape::Box) {
    const auto half = toJoltVec(halfExtents);
    const auto minimum = std::min({half.GetX(), half.GetY(), half.GetZ()});
    if (minimum < .0001F) {
      throw Error("validation_error",
                  "Box extents must be at least .0001 meters");
    }
    auto shapeResult =
        JPH::BoxShapeSettings(half, std::min(.05F, minimum * .5F)).Create();
    if (shapeResult.HasError()) {
      throw Error("validation_error",
                  "Invalid box collider: " + std::string(shapeResult.GetError()));
    }
    outVolume = 8.0 * halfExtents[0] * halfExtents[1] * halfExtents[2];
    return shapeResult.Get();
  }
  if (shapeKind == schema::NativeGameColliderOption0Shape::Sphere) {
    const auto radius = static_cast<float>(radiusVal);
    if (!std::isfinite(radiusVal) || radius < .0001F) {
      throw Error("validation_error", "Sphere radius too small");
    }
    auto shapeResult = JPH::SphereShapeSettings(radius).Create();
    if (shapeResult.HasError()) {
      throw Error("validation_error",
                  "Invalid sphere collider: " +
                      std::string(shapeResult.GetError()));
    }
    outVolume = (4.0 / 3.0) * kPi * radiusVal * radiusVal * radiusVal;
    return shapeResult.Get();
  }
  const auto radius = static_cast<float>(radiusVal);
  const auto height = static_cast<float>(halfHeightVal);
  if (!std::isfinite(radiusVal) || !std::isfinite(halfHeightVal) ||
      radius < .0001F || height < .0001F) {
    throw Error("validation_error", "Capsule dimensions too small");
  }
  auto shapeResult = JPH::CapsuleShapeSettings(height, radius).Create();
  if (shapeResult.HasError()) {
    throw Error("validation_error",
                "Invalid capsule collider: " +
                    std::string(shapeResult.GetError()));
  }
  outVolume = kPi * radiusVal * radiusVal * (2.0 * halfHeightVal) +
              (4.0 / 3.0) * kPi * radiusVal * radiusVal * radiusVal;
  return shapeResult.Get();
}

schema::NativeGameColliderOption0Shape toPrimitiveShapeKind(
    schema::NativeGameColliderSubShapeShape shape) {
  switch (shape) {
  case schema::NativeGameColliderSubShapeShape::Box:
    return schema::NativeGameColliderOption0Shape::Box;
  case schema::NativeGameColliderSubShapeShape::Sphere:
    return schema::NativeGameColliderOption0Shape::Sphere;
  case schema::NativeGameColliderSubShapeShape::Capsule:
    return schema::NativeGameColliderOption0Shape::Capsule;
  }
  return schema::NativeGameColliderOption0Shape::Capsule;
}

// --- Versioned Little-Endian Snapshot Framing for Joints + Jolt State ---

void writeU8(std::vector<std::uint8_t> &out, std::uint8_t v) {
  out.push_back(v);
}

void writeU32(std::vector<std::uint8_t> &out, std::uint32_t v) {
  out.push_back(static_cast<std::uint8_t>(v & 0xFFU));
  out.push_back(static_cast<std::uint8_t>((v >> 8U) & 0xFFU));
  out.push_back(static_cast<std::uint8_t>((v >> 16U) & 0xFFU));
  out.push_back(static_cast<std::uint8_t>((v >> 24U) & 0xFFU));
}

void writeU64(std::vector<std::uint8_t> &out, std::uint64_t v) {
  for (unsigned shift = 0; shift < 64; shift += 8) {
    out.push_back(static_cast<std::uint8_t>((v >> shift) & 0xFFU));
  }
}

void writeDouble(std::vector<std::uint8_t> &out, double v) {
  writeU64(out, std::bit_cast<std::uint64_t>(v));
}

void writeVec3(std::vector<std::uint8_t> &out, const Vec3 &v) {
  writeDouble(out, v[0]);
  writeDouble(out, v[1]);
  writeDouble(out, v[2]);
}

void writeString(std::vector<std::uint8_t> &out, std::string_view s) {
  writeU32(out, static_cast<std::uint32_t>(s.size()));
  out.insert(out.end(), reinterpret_cast<const std::uint8_t *>(s.data()),
             reinterpret_cast<const std::uint8_t *>(s.data()) + s.size());
}

struct ByteReader {
  std::span<const std::uint8_t> data;
  std::size_t pos = 0;

  void require(std::size_t count) const {
    if (count > data.size() - pos) {
      throw Error("snapshot_error", "Truncated physics snapshot frame");
    }
  }

  std::uint8_t readU8() {
    require(1);
    return data[pos++];
  }

  std::uint32_t readU32() {
    require(4);
    const std::uint32_t v =
        static_cast<std::uint32_t>(data[pos]) |
        (static_cast<std::uint32_t>(data[pos + 1]) << 8U) |
        (static_cast<std::uint32_t>(data[pos + 2]) << 16U) |
        (static_cast<std::uint32_t>(data[pos + 3]) << 24U);
    pos += 4;
    return v;
  }

  std::uint64_t readU64() {
    require(8);
    std::uint64_t v = 0;
    for (unsigned i = 0; i < 8; ++i) {
      v |= static_cast<std::uint64_t>(data[pos + i]) << (i * 8U);
    }
    pos += 8;
    return v;
  }

  double readDouble() {
    const double v = std::bit_cast<double>(readU64());
    if (!std::isfinite(v)) {
      throw Error("snapshot_error", "Non-finite value in physics snapshot");
    }
    return v;
  }

  Vec3 readVec3() {
    Vec3 v;
    v[0] = readDouble();
    v[1] = readDouble();
    v[2] = readDouble();
    return v;
  }

  std::string readString(std::size_t maxLen) {
    const std::uint32_t len = readU32();
    if (len > maxLen) {
      throw Error("snapshot_error", "Oversized string in physics snapshot");
    }
    require(len);
    std::string out(reinterpret_cast<const char *>(data.data() + pos), len);
    pos += len;
    return out;
  }
};

std::vector<std::uint8_t> encodeFramedWorldState(
    const std::vector<schema::NativeGameJoint3D> &joints,
    const BodyAllocatorState &allocatorState,
    const std::map<SubShapeContactKey, bool> &subShapeContacts,
    std::string_view rawJoltBytes) {
  std::vector<std::uint8_t> out;
  out.reserve(kSnapshotMagic.size() + 32 + joints.size() * 140 +
              allocatorState.freeBodySlots.size() * 4 +
              allocatorState.slotSequences.size() * 5 +
              subShapeContacts.size() * 17 + rawJoltBytes.size());
  out.insert(out.end(), kSnapshotMagic.begin(), kSnapshotMagic.end());
  writeU32(out, kSnapshotFormatVersion);
  writeU32(out, static_cast<std::uint32_t>(joints.size()));
  for (const auto &j : joints) {
    writeString(out, j.id);
    writeString(out, j.kind);
    writeString(out, j.entityA);
    writeU8(out, j.entityB.has_value() ? 1U : 0U);
    if (j.entityB.has_value()) {
      writeString(out, *j.entityB);
    }
    writeVec3(out, j.anchorA);
    writeVec3(out, j.anchorB);
    writeVec3(out, j.axisA);
    writeVec3(out, j.axisB);
    std::uint8_t flags = 0U;
    if (j.minAngle.has_value()) {
      flags |= 1U << 0U;
    }
    if (j.maxAngle.has_value()) {
      flags |= 1U << 1U;
    }
    if (j.motorEnabled.has_value()) {
      flags |= 1U << 2U;
    }
    if (j.motorTargetVelocity.has_value()) {
      flags |= 1U << 3U;
    }
    if (j.maxMotorTorque.has_value()) {
      flags |= 1U << 4U;
    }
    writeU8(out, flags);
    writeU8(out, static_cast<std::uint8_t>(j.omittedFields_.to_ulong()));
    if (j.minAngle.has_value()) {
      writeDouble(out, *j.minAngle);
    }
    if (j.maxAngle.has_value()) {
      writeDouble(out, *j.maxAngle);
    }
    if (j.motorEnabled.has_value()) {
      writeU8(out, *j.motorEnabled ? 1U : 0U);
    }
    if (j.motorTargetVelocity.has_value()) {
      writeDouble(out, *j.motorTargetVelocity);
    }
    if (j.maxMotorTorque.has_value()) {
      writeDouble(out, *j.maxMotorTorque);
    }
  }
  writeU32(out, allocatorState.nextBodySlot);
  writeU32(out, static_cast<std::uint32_t>(allocatorState.freeBodySlots.size()));
  for (const std::uint32_t slot : allocatorState.freeBodySlots) {
    writeU32(out, slot);
  }
  writeU32(out, static_cast<std::uint32_t>(allocatorState.slotSequences.size()));
  for (const auto &[slot, seq] : allocatorState.slotSequences) {
    writeU32(out, slot);
    writeU8(out, seq);
  }
  writeU32(out, static_cast<std::uint32_t>(subShapeContacts.size()));
  for (const auto &[key, sensor] : subShapeContacts) {
    writeU32(out, key.body1);
    writeU32(out, key.subShape1);
    writeU32(out, key.body2);
    writeU32(out, key.subShape2);
    writeU8(out, sensor ? 1U : 0U);
  }
  writeU32(out, static_cast<std::uint32_t>(rawJoltBytes.size()));
  out.insert(out.end(),
             reinterpret_cast<const std::uint8_t *>(rawJoltBytes.data()),
             reinterpret_cast<const std::uint8_t *>(rawJoltBytes.data()) +
                 rawJoltBytes.size());
  return out;
}

bool decodeFramedWorldState(
    std::span<const std::uint8_t> bytes,
    std::vector<schema::NativeGameJoint3D> &outJoints,
    std::optional<BodyAllocatorState> &outAllocatorState,
    std::optional<std::map<SubShapeContactKey, bool>> &outSubShapeContacts,
    std::span<const std::uint8_t> &outRawJolt) {
  outJoints.clear();
  outAllocatorState.reset();
  outSubShapeContacts.reset();
  if (bytes.size() < kSnapshotMagic.size() ||
      std::memcmp(bytes.data(), kSnapshotMagic.data(), kSnapshotMagic.size()) !=
          0) {
    outRawJolt = bytes;
    return false;
  }

  ByteReader reader{bytes, kSnapshotMagic.size()};
  const std::uint32_t version = reader.readU32();
  if (version != kSnapshotFormatVersionV1 && version != kSnapshotFormatVersion) {
    throw Error("snapshot_error", "Unsupported physics snapshot format version");
  }
  const std::uint32_t jointCount = reader.readU32();
  if (jointCount > kMaxJoints) {
    throw Error("snapshot_error", "Physics snapshot joint count exceeds limit");
  }
  outJoints.reserve(jointCount);
  for (std::uint32_t i = 0; i < jointCount; ++i) {
    schema::NativeGameJoint3D j;
    j.id = reader.readString(256);
    j.kind = reader.readString(64);
    j.entityA = reader.readString(256);
    const std::uint8_t hasB = reader.readU8();
    if (hasB > 1U) {
      throw Error("snapshot_error", "Invalid joint endpoint flag in snapshot");
    }
    if (hasB == 1U) {
      j.entityB = reader.readString(256);
    }
    j.anchorA = reader.readVec3();
    j.anchorB = reader.readVec3();
    j.axisA = reader.readVec3();
    j.axisB = reader.readVec3();
    const std::uint8_t flags = reader.readU8();
    const std::uint8_t omittedBits = reader.readU8();
    j.omittedFields_ = std::bitset<7>(omittedBits & 0x7FU);
    if ((flags & (1U << 0U)) != 0U) {
      j.minAngle = reader.readDouble();
    }
    if ((flags & (1U << 1U)) != 0U) {
      j.maxAngle = reader.readDouble();
    }
    if ((flags & (1U << 2U)) != 0U) {
      const std::uint8_t enabled = reader.readU8();
      if (enabled > 1U) {
        throw Error("snapshot_error", "Invalid joint motor flag in snapshot");
      }
      j.motorEnabled = (enabled == 1U);
    }
    if ((flags & (1U << 3U)) != 0U) {
      j.motorTargetVelocity = reader.readDouble();
    }
    if ((flags & (1U << 4U)) != 0U) {
      j.maxMotorTorque = reader.readDouble();
    }
    outJoints.push_back(std::move(j));
  }
  if (version >= kSnapshotFormatVersion) {
    BodyAllocatorState alloc;
    alloc.nextBodySlot = reader.readU32();
    if (alloc.nextBodySlot > kMaxBodies) {
      throw Error("snapshot_error", "Physics snapshot body slot cursor out of range");
    }
    const std::uint32_t freeCount = reader.readU32();
    if (freeCount > kMaxBodies) {
      throw Error("snapshot_error", "Physics snapshot free-slot count exceeds limit");
    }
    alloc.freeBodySlots.reserve(freeCount);
    for (std::uint32_t i = 0; i < freeCount; ++i) {
      const std::uint32_t slot = reader.readU32();
      if (slot >= kMaxBodies) {
        throw Error("snapshot_error", "Physics snapshot free slot out of range");
      }
      alloc.freeBodySlots.push_back(slot);
    }
    const std::uint32_t seqCount = reader.readU32();
    if (seqCount > kMaxBodies) {
      throw Error("snapshot_error", "Physics snapshot sequence table exceeds limit");
    }
    for (std::uint32_t i = 0; i < seqCount; ++i) {
      const std::uint32_t slot = reader.readU32();
      const std::uint8_t seq = reader.readU8();
      if (slot >= kMaxBodies) {
        throw Error("snapshot_error", "Physics snapshot sequence slot out of range");
      }
      alloc.slotSequences[slot] = seq;
    }
    outAllocatorState = std::move(alloc);

    const std::uint32_t contactCount = reader.readU32();
    if (contactCount > kMaxSubShapeContacts) {
      throw Error("snapshot_error", "Physics snapshot contact count exceeds limit");
    }
    std::map<SubShapeContactKey, bool> subContacts;
    for (std::uint32_t i = 0; i < contactCount; ++i) {
      const std::uint32_t b1 = reader.readU32();
      const std::uint32_t s1 = reader.readU32();
      const std::uint32_t b2 = reader.readU32();
      const std::uint32_t s2 = reader.readU32();
      const std::uint8_t sensorFlag = reader.readU8();
      if (sensorFlag > 1U) {
        throw Error("snapshot_error", "Invalid contact sensor flag in snapshot");
      }
      subContacts[makeSubShapeContactKey(b1, s1, b2, s2)] = (sensorFlag == 1U);
    }
    outSubShapeContacts = std::move(subContacts);
  }
  const std::uint32_t payloadLen = reader.readU32();
  reader.require(payloadLen);
  if (reader.pos + payloadLen != bytes.size()) {
    throw Error("snapshot_error", "Unexpected trailing bytes in physics snapshot");
  }
  outRawJolt = bytes.subspan(reader.pos, payloadLen);
  return true;
}

struct JoltRuntime {
  std::unique_ptr<JPH::Factory> factory;
  JoltRuntime() {
    JPH::RegisterDefaultAllocator();
    factory = std::make_unique<JPH::Factory>();
    JPH::Factory::sInstance = factory.get();
    JPH::RegisterTypes();
  }
  ~JoltRuntime() {
    JPH::UnregisterTypes();
    JPH::Factory::sInstance = nullptr;
  }
  JoltRuntime(const JoltRuntime &) = delete;
  JoltRuntime &operator=(const JoltRuntime &) = delete;
  JoltRuntime(JoltRuntime &&) = delete;
  JoltRuntime &operator=(JoltRuntime &&) = delete;
};

void init() {
  static JoltRuntime runtime;
  (void)runtime;
}

#ifdef __EMSCRIPTEN__
JPH::TempAllocatorImpl &browserScratch() {
  // Browser dispatch is synchronous and single-threaded, including all worlds.
  static JPH::TempAllocatorImpl allocator{std::size_t{64} * 1024 * 1024};
  return allocator;
}
#endif

} // namespace

struct PhysicsWorld::Impl : JPH::ContactListener {
  struct ActiveJoint {
    schema::NativeGameJoint3D def;
    JPH::Ref<JPH::HingeConstraint> constraint;
  };

  Broad broad;
  BroadFilter broadFilter;
  PairFilter pairFilter;
  JPH::PhysicsSystem world;
#ifdef __EMSCRIPTEN__
  JPH::TempAllocatorImpl &allocator = browserScratch();
#else
  JPH::TempAllocatorImpl allocator{std::size_t{64} * 1024 * 1024};
#endif
  JPH::JobSystemSingleThreaded jobs{JPH::cMaxPhysicsJobs};
  std::vector<RuntimeEntity3D> authored;
  Vec3 gravity{0.0, -9.81, 0.0};
  std::vector<schema::NativeGamePhysicsMaterial> materials;
  std::map<std::string, schema::NativeGamePhysicsMaterial> materialById;
  std::map<JPH::uint32, std::string> names;
  std::map<SubShapeContactKey, bool> activeSubShapeContacts;
  std::map<std::string, JPH::BodyID> bodies;
  std::map<std::string, JPH::Ref<JPH::CharacterVirtual>> characters;
  // Maintained in exact JPH::ConstraintManager::mConstraints index order via
  // swap-and-pop removal so snapshot/restore preserves constraint indices.
  std::vector<ActiveJoint> activeJoints;
  BodyAllocatorState bodyAllocator;
  std::uint32_t nextCharacterId = 1;

  JPH::BodyID allocateBodyId() {
    std::uint32_t slot = 0;
    if (!bodyAllocator.freeBodySlots.empty()) {
      slot = bodyAllocator.freeBodySlots.back();
      bodyAllocator.freeBodySlots.pop_back();
    } else if (bodyAllocator.nextBodySlot < kMaxBodies) {
      slot = bodyAllocator.nextBodySlot++;
    } else {
      throw Error("resource_limit", "Physics body capacity reached");
    }
    std::uint8_t &seq = bodyAllocator.slotSequences[slot];
    seq = (seq == 255U) ? 1U : static_cast<std::uint8_t>(seq + 1U);
    return JPH::BodyID(slot, seq);
  }

  void recordAllocatedBodyId(JPH::BodyID id) {
    if (id.IsInvalid()) {
      return;
    }
    const std::uint32_t slot = id.GetIndex();
    const std::uint8_t seq = id.GetSequenceNumber();
    if (slot < kMaxBodies) {
      if (slot + 1U > bodyAllocator.nextBodySlot) {
        bodyAllocator.nextBodySlot = slot + 1U;
      }
      auto &storedSeq = bodyAllocator.slotSequences[slot];
      if (seq > storedSeq) {
        storedSeq = seq;
      }
    }
  }

  void OnContactAdded(const JPH::Body &a, const JPH::Body &b,
                      const JPH::ContactManifold &manifold,
                      JPH::ContactSettings &) override {
    activeSubShapeContacts[makeSubShapeContactKey(
        a.GetID().GetIndexAndSequenceNumber(), manifold.mSubShapeID1.GetValue(),
        b.GetID().GetIndexAndSequenceNumber(),
        manifold.mSubShapeID2.GetValue())] = a.IsSensor() || b.IsSensor();
  }
  void OnContactPersisted(const JPH::Body &a, const JPH::Body &b,
                          const JPH::ContactManifold &m,
                          JPH::ContactSettings &settings) override {
    OnContactAdded(a, b, m, settings);
  }
  void OnContactRemoved(const JPH::SubShapeIDPair &pair) override {
    activeSubShapeContacts.erase(makeSubShapeContactKey(
        pair.GetBody1ID().GetIndexAndSequenceNumber(),
        pair.GetSubShapeID1().GetValue(),
        pair.GetBody2ID().GetIndexAndSequenceNumber(),
        pair.GetSubShapeID2().GetValue()));
  }

  std::map<std::pair<JPH::uint32, JPH::uint32>, bool>
  aggregatedBodyContacts() const {
    std::map<std::pair<JPH::uint32, JPH::uint32>, bool> out;
    for (const auto &[key, sensor] : activeSubShapeContacts) {
      const auto pair = std::pair<JPH::uint32, JPH::uint32>{
          std::min(key.body1, key.body2), std::max(key.body1, key.body2)};
      auto [it, inserted] = out.emplace(pair, sensor);
      if (!inserted && sensor) {
        it->second = true;
      }
    }
    return out;
  }

  explicit Impl(
      std::span<const RuntimeEntity3D> entities,
      Vec3 gravityVec = {0.0, -9.81, 0.0},
      std::span<const schema::NativeGamePhysicsMaterial> physicsMaterials = {},
      std::span<const schema::NativeGameJoint3D> joints = {},
      const std::map<std::string, JPH::uint32> *restoredIds = nullptr)
      : authored(entities.begin(), entities.end()),
        gravity(gravityVec),
        materials(physicsMaterials.begin(), physicsMaterials.end()) {
    init();
    for (const auto &mat : materials) {
      if (mat.id.empty()) {
        throw Error("validation_error", "Physics material id must be non-empty");
      }
      requireRange(mat.friction, 0.0, 100.0,
                   "Physics material friction out of range");
      requireRange(mat.restitution, 0.0, 1.0,
                   "Physics material restitution out of range");
      if (mat.linearDamping.has_value()) {
        requireRange(*mat.linearDamping, 0.0, 1.0,
                     "Physics material linearDamping out of range");
      }
      if (mat.angularDamping.has_value()) {
        requireRange(*mat.angularDamping, 0.0, 1.0,
                     "Physics material angularDamping out of range");
      }
      if (!materialById.emplace(mat.id, mat).second) {
        throw Error("validation_error",
                    "Duplicate physics material id: " + mat.id);
      }
    }

    world.SetContactListener(this);
    world.Init(kMaxBodies, 0, 40000, 20000, broad, broadFilter, pairFilter);
    world.SetGravity(toJoltVec(gravity));
    for (const auto &e : authored) {
      add(e, restoredIds);
    }
    validateJointList(joints);
    for (const auto &j : joints) {
      addJoint(j);
    }
  }

  void add(const RuntimeEntity3D &e,
           const std::map<std::string, JPH::uint32> *restoredIds = nullptr) {
    const auto &entity = e.authored;
    const auto &id = entity.id;
    if (!entity.collider.has_value() && !entity.character.has_value()) {
      return;
    }
    if (entity.body.has_value() && entity.character.has_value()) {
      throw Error("validation_error",
                  "Character and body cannot own the same transform");
    }
    for (double value : entity.transform.scale) {
      if (value != 1.) {
        throw Error("validation_error", "Physics scale must be identity");
      }
    }

    JPH::RefConst<JPH::Shape> geometry;
    bool isSensor = false;
    bool hasDefinedVolume = false;
    double colliderVolume = 0.0;
    JPH::ObjectLayer objLayer = makeObjectLayer(0, 65535);

    if (entity.collider.has_value()) {
      if (const auto *mesh =
              std::get_if<schema::NativeGameColliderOption1>(&*entity.collider)) {
        if (entity.character.has_value() ||
            (entity.body.has_value() &&
             entity.body->type != schema::NativeGameBodyType::Static)) {
          throw Error("validation_error", "Triangle mesh requires a static body");
        }
        const auto &vertices = mesh->vertices;
        const auto &indices = mesh->indices;
        if (indices.size() % 3 != 0) {
          throw Error("validation_error", "Mesh indices require triangles");
        }
        JPH::TriangleList triangles;
        triangles.reserve(indices.size() / 3);
        for (std::size_t i = 0; i < indices.size(); i += 3) {
          for (int j = 0; j < 3; ++j) {
            const auto idx = indices[i + j];
            if (idx < 0 || static_cast<std::size_t>(idx) >= vertices.size()) {
              throw Error("validation_error", "Mesh index out of range");
            }
          }
          triangles.emplace_back(
              toJoltVec(vertices[static_cast<std::size_t>(indices[i])]),
              toJoltVec(vertices[static_cast<std::size_t>(indices[i + 1])]),
              toJoltVec(vertices[static_cast<std::size_t>(indices[i + 2])]));
        }
        auto result = JPH::MeshShapeSettings(triangles).Create();
        if (result.HasError()) {
          throw Error("validation_error",
                      "Invalid prepared mesh: " + std::string(result.GetError()));
        }
        geometry = result.Get();
        isSensor = mesh->sensor;
        objLayer = makeObjectLayer(mesh->layer, mesh->mask);
      } else if (const auto *primitive =
                     std::get_if<schema::NativeGameColliderOption0>(&*entity.collider)) {
        // When shape was omitted in JSON, preserve the legacy default of capsule.
        const auto effectiveShape =
            primitive->omittedFields_.test(0)
                ? schema::NativeGameColliderOption0Shape::Capsule
                : primitive->shape;
        geometry = buildPrimitiveShape(effectiveShape, primitive->halfExtents,
                                       primitive->radius, primitive->halfHeight,
                                       colliderVolume);
        hasDefinedVolume = true;
        isSensor = primitive->sensor;
        objLayer = makeObjectLayer(primitive->layer, primitive->mask);
      } else if (const auto *compound =
                     std::get_if<schema::NativeGameColliderOption2>(&*entity.collider)) {
        if (compound->shapes.empty() ||
            compound->shapes.size() > kMaxCompoundSubShapes) {
          throw Error("validation_error",
                      "Compound collider requires between 1 and 64 sub-shapes");
        }
        JPH::StaticCompoundShapeSettings compoundSettings;
        double totalVolume = 0.0;
        for (const auto &sub : compound->shapes) {
          double subVolume = 0.0;
          const auto subShape = buildPrimitiveShape(
              toPrimitiveShapeKind(sub.shape), sub.halfExtents, sub.radius,
              sub.halfHeight, subVolume);
          compoundSettings.AddShape(toJoltVec(sub.position),
                                    toNormalizedJoltQuat(sub.rotation),
                                    subShape);
          totalVolume += subVolume;
        }
        auto result = compoundSettings.Create(allocator);
        if (result.HasError()) {
          throw Error("validation_error",
                      "Invalid compound collider: " +
                          std::string(result.GetError()));
        }
        geometry = result.Get();
        colliderVolume = totalVolume;
        hasDefinedVolume = true;
        isSensor = compound->sensor;
        objLayer = makeObjectLayer(compound->layer, compound->mask);
      } else {
        geometry = JPH::CapsuleShapeSettings(.5F, .5F).Create().Get();
      }
    } else {
      geometry = JPH::CapsuleShapeSettings(.5F, .5F).Create().Get();
    }

    const auto p = toJoltVec(entity.transform.position);
    const auto q = toJoltQuat(entity.transform.rotation);

    if (entity.character.has_value()) {
      JPH::CharacterVirtualSettings settings;
      settings.mShape = geometry;
      settings.mID = JPH::CharacterID(nextCharacterId++);
      const double slopeDegrees =
          entity.character->motor.has_value()
              ? CharacterMotor::effectiveMaxSlopeDegrees(*entity.character)
              : entity.character->maxSlopeDegrees;
      settings.mMaxSlopeAngle =
          static_cast<float>(slopeDegrees) * JPH::JPH_PI / 180.F;
      // JPH::Ref manages CharacterVirtual lifetime via intrusive AddRef/Release.
      characters[id] = new JPH::CharacterVirtual( // NOLINT(cppcoreguidelines-owning-memory)
          &settings, JPH::RVec3(p), q, &world);
      characters[id]->SetLinearVelocity(
          toJoltVec(e.velocity.value_or(Vec3{0.0, 0.0, 0.0})));
    } else {
      const auto bodyType = entity.body.has_value()
                                ? entity.body->type
                                : schema::NativeGameBodyType::Static;
      const auto motion =
          bodyType == schema::NativeGameBodyType::Dynamic     ? JPH::EMotionType::Dynamic
          : bodyType == schema::NativeGameBodyType::Kinematic ? JPH::EMotionType::Kinematic
                                                              : JPH::EMotionType::Static;
      JPH::BodyCreationSettings settings(geometry, JPH::RVec3(p), q, motion,
                                         objLayer);
      settings.mIsSensor = isSensor;

      if (entity.body.has_value()) {
        const auto &body = *entity.body;
        if (body.materialId.has_value()) {
          const auto matIt = materialById.find(*body.materialId);
          if (matIt == materialById.end()) {
            throw Error("validation_error",
                        "Unknown physics material: " + *body.materialId);
          }
          const auto &mat = matIt->second;
          settings.mFriction = static_cast<float>(mat.friction);
          settings.mRestitution = static_cast<float>(mat.restitution);
          if (mat.linearDamping.has_value()) {
            settings.mLinearDamping = static_cast<float>(*mat.linearDamping);
          }
          if (mat.angularDamping.has_value()) {
            settings.mAngularDamping = static_cast<float>(*mat.angularDamping);
          }
        }
        if (body.friction.has_value()) {
          settings.mFriction = static_cast<float>(
              requireRange(*body.friction, 0.0, 100.0,
                           "Body friction out of range"));
        }
        if (body.restitution.has_value()) {
          settings.mRestitution = static_cast<float>(
              requireRange(*body.restitution, 0.0, 1.0,
                           "Body restitution out of range"));
        }
        if (body.linearDamping.has_value()) {
          settings.mLinearDamping = static_cast<float>(
              requireRange(*body.linearDamping, 0.0, 1.0,
                           "Body linearDamping out of range"));
        }
        if (body.angularDamping.has_value()) {
          settings.mAngularDamping = static_cast<float>(
              requireRange(*body.angularDamping, 0.0, 1.0,
                           "Body angularDamping out of range"));
        }
        if (body.angularVelocity.has_value()) {
          settings.mAngularVelocity = toJoltVec(*body.angularVelocity);
        }
        if (motion != JPH::EMotionType::Static && body.ccd.value_or(false)) {
          settings.mMotionQuality = JPH::EMotionQuality::LinearCast;
        }
      }

      if (motion == JPH::EMotionType::Dynamic) {
        double resolvedMass = 1.0;
        if (entity.body.has_value()) {
          const auto &body = *entity.body;
          const bool massOmitted =
              body.omittedFields_.test(schema::NativeGameBody::kOmitted_mass);
          if (massOmitted && body.density.has_value()) {
            if (!hasDefinedVolume || colliderVolume <= 0.0) {
              throw Error("validation_error",
                          "Body density requires a collider with a defined volume");
            }
            const double density = requirePositiveRange(
                *body.density, 1000000.0, "Body density out of range");
            resolvedMass = colliderVolume * density;
            if (!std::isfinite(resolvedMass) || resolvedMass <= 0.0) {
              throw Error("validation_error",
                          "Derived body mass must be positive and finite");
            }
          } else {
            resolvedMass = requirePositiveRange(body.mass, 1000000.0,
                                                "Body mass out of range");
          }
        }
        settings.mOverrideMassProperties =
            JPH::EOverrideMassProperties::CalculateInertia;
        settings.mMassPropertiesOverride.mMass =
            static_cast<float>(resolvedMass);
      }

      const Vec3 initialVelocity =
          e.velocity.has_value()
              ? *e.velocity
              : (entity.body.has_value() ? entity.body->velocity : Vec3{0.0, 0.0, 0.0});
      settings.mLinearVelocity = toJoltVec(initialVelocity);
      JPH::BodyID assigned;
      if (restoredIds) {
        if (const auto restoredIt = restoredIds->find(id);
            restoredIt != restoredIds->end()) {
          assigned = JPH::BodyID(restoredIt->second);
          if (assigned.IsInvalid() || assigned.GetIndex() >= kMaxBodies ||
              !world.GetBodyInterface().CreateBodyWithID(assigned, settings)) {
            throw Error("snapshot_error", "Invalid body identity");
          }
          recordAllocatedBodyId(assigned);
        } else {
          assigned = allocateBodyId();
          if (!world.GetBodyInterface().CreateBodyWithID(assigned, settings)) {
            throw Error("resource_limit", "Physics body capacity reached");
          }
        }
      } else {
        assigned = allocateBodyId();
        if (!world.GetBodyInterface().CreateBodyWithID(assigned, settings)) {
          throw Error("resource_limit", "Physics body capacity reached");
        }
      }
      bodies[id] = assigned;
      world.GetBodyInterface().AddBody(assigned, JPH::EActivation::Activate);
      if (bodies[id].IsInvalid()) {
        throw Error("resource_limit", "Physics body capacity reached");
      }
      names[bodies[id].GetIndexAndSequenceNumber()] = id;
    }
  }

  void validateJointList(std::span<const schema::NativeGameJoint3D> joints) const {
    if (joints.size() > kMaxJoints) {
      throw Error("resource_limit", "Joint count exceeds physics limit");
    }
    std::set<std::string> seenIds;
    for (const auto &joint : joints) {
      if (joint.id.empty()) {
        throw Error("validation_error", "Joint id must be non-empty");
      }
      if (!seenIds.insert(joint.id).second) {
        throw Error("validation_error", "Duplicate joint id: " + joint.id);
      }
      if (joint.kind != "hinge") {
        throw Error("validation_error", "Unsupported joint kind: " + joint.kind);
      }
      if (!bodies.contains(joint.entityA)) {
        throw Error("validation_error",
                    "Joint entityA has no physics body: " + joint.entityA);
      }
      if (joint.entityB.has_value()) {
        if (*joint.entityB == joint.entityA) {
          throw Error("validation_error",
                      "Hinge joint cannot reference the same entity for entityA and entityB");
        }
        if (!bodies.contains(*joint.entityB)) {
          throw Error("validation_error",
                      "Joint entityB has no physics body: " + *joint.entityB);
        }
      }
      (void)toJoltVec(joint.anchorA);
      (void)toJoltVec(joint.anchorB);
      const auto axisA = toJoltVec(joint.axisA);
      if (axisA.LengthSq() < 1e-10F) {
        throw Error("validation_error", "Hinge joint axisA must be non-zero");
      }
      const auto axisB = toJoltVec(joint.axisB);
      if (axisB.LengthSq() < 1e-10F) {
        throw Error("validation_error", "Hinge joint axisB must be non-zero");
      }
      if (joint.minAngle.has_value()) {
        requireRange(*joint.minAngle, -2.0 * kPi, 2.0 * kPi,
                     "Hinge joint minAngle out of range");
      }
      if (joint.maxAngle.has_value()) {
        requireRange(*joint.maxAngle, -2.0 * kPi, 2.0 * kPi,
                     "Hinge joint maxAngle out of range");
      }
      if (joint.minAngle.has_value() && joint.maxAngle.has_value() &&
          *joint.minAngle > *joint.maxAngle) {
        throw Error("validation_error",
                    "Hinge joint minAngle cannot exceed maxAngle");
      }
      if (joint.motorTargetVelocity.has_value()) {
        requireRange(*joint.motorTargetVelocity, -1000.0, 1000.0,
                     "Hinge joint motorTargetVelocity out of range");
      }
      if (joint.maxMotorTorque.has_value()) {
        requireRange(*joint.maxMotorTorque, 0.0, 1000000.0,
                     "Hinge joint maxMotorTorque out of range");
      }
    }
  }

  void addJoint(const schema::NativeGameJoint3D &joint) {
    const JPH::BodyID bodyIdA = bodies.at(joint.entityA);
    const bool hasBodyB = joint.entityB.has_value();
    const JPH::BodyID bodyIdB =
        hasBodyB ? bodies.at(*joint.entityB) : JPH::BodyID();

    JPH::HingeConstraintSettings settings;
    settings.mSpace = JPH::EConstraintSpace::LocalToBodyCOM;

    const JPH::Vec3 anchorALocal = toJoltVec(joint.anchorA);
    const JPH::Vec3 axis1 = toJoltVec(joint.axisA).Normalized();
    const JPH::Vec3 normal1 = perpendicularAxis(axis1);

    JPH::Vec3 axis2 = toJoltVec(joint.axisB).Normalized();
    JPH::Ref<JPH::HingeConstraint> hinge;
    schema::NativeGameJoint3D storedDef = joint;

    auto configureLimitsAndMotor = [&](JPH::Vec3Arg unitAxis2,
                                       JPH::Vec3 &ioNormal2) {
      if (joint.minAngle.has_value() || joint.maxAngle.has_value()) {
        const float lo = joint.minAngle.has_value()
                             ? static_cast<float>(*joint.minAngle)
                             : -JPH::JPH_PI;
        const float hi = joint.maxAngle.has_value()
                             ? static_cast<float>(*joint.maxAngle)
                             : JPH::JPH_PI;
        if (hi - lo >= 2.0F * JPH::JPH_PI - 1e-4F) {
          settings.mLimitsMin = -JPH::JPH_PI;
          settings.mLimitsMax = JPH::JPH_PI;
        } else if (lo >= -JPH::JPH_PI && hi <= JPH::JPH_PI &&
                   lo <= 0.0F && hi >= 0.0F) {
          float clampedLo = lo;
          float clampedHi = hi;
          if (clampedLo == clampedHi) {
            clampedLo = -1e-4F;
            clampedHi = 1e-4F;
          }
          settings.mLimitsMin = clampedLo;
          settings.mLimitsMax = clampedHi;
        } else {
          // Shift the zero-angle reference frame to the midpoint so Jolt's
          // mLimitsMin <= 0 <= mLimitsMax and [-pi, pi] invariants hold for
          // both off-zero and asymmetric spans shorter than one revolution.
          const float mid = 0.5F * (lo + hi);
          float halfSpan = std::min(0.5F * (hi - lo), JPH::JPH_PI);
          if (halfSpan < 1e-4F) {
            halfSpan = 1e-4F;
          }
          ioNormal2 =
              (JPH::Quat::sRotation(unitAxis2, -mid) * ioNormal2).Normalized();
          settings.mLimitsMin = -halfSpan;
          settings.mLimitsMax = halfSpan;
        }
      }
      if (joint.motorEnabled.value_or(false) && joint.maxMotorTorque.has_value()) {
        settings.mMotorSettings.SetTorqueLimit(
            static_cast<float>(*joint.maxMotorTorque));
      }
    };

    if (hasBodyB) {
      const JPH::BodyID pair[2] = {bodyIdA, bodyIdB};
      JPH::BodyLockMultiWrite lock(world.GetBodyLockInterface(), pair, 2);
      JPH::Body *bodyA = lock.GetBody(0);
      JPH::Body *bodyB = lock.GetBody(1);
      if (!bodyA || !bodyB) {
        throw Error("physics_error", "Joint endpoint body is unavailable");
      }
      const JPH::Vec3 anchorBLocal = toJoltVec(joint.anchorB);
      const JPH::Vec3 comA = bodyA->GetShape()->GetCenterOfMass();
      const JPH::Vec3 comB = bodyB->GetShape()->GetCenterOfMass();
      JPH::Vec3 normal2 = perpendicularAxis(axis2);
      configureLimitsAndMotor(axis2, normal2);

      settings.mPoint1 = JPH::RVec3(anchorALocal - comA);
      settings.mHingeAxis1 = axis1;
      settings.mNormalAxis1 = normal1;
      settings.mPoint2 = JPH::RVec3(anchorBLocal - comB);
      settings.mHingeAxis2 = axis2;
      settings.mNormalAxis2 = normal2;

      hinge = static_cast<JPH::HingeConstraint *>(
          settings.Create(*bodyA, *bodyB));
    } else {
      JPH::BodyLockWrite lock(world.GetBodyLockInterface(), bodyIdA);
      if (!lock.Succeeded()) {
        throw Error("physics_error", "Joint endpoint bodyA is unavailable");
      }
      JPH::Body &bodyA = lock.GetBody();
      const JPH::Vec3 comA = bodyA.GetShape()->GetCenterOfMass();
      const JPH::RVec3 worldAnchorB =
          joint.omittedFields_.test(schema::NativeGameJoint3D::kOmitted_anchorB)
              ? (bodyA.GetPosition() +
                 JPH::RVec3(bodyA.GetRotation() * anchorALocal))
              : JPH::RVec3(toJoltVec(joint.anchorB));
      if (joint.omittedFields_.test(schema::NativeGameJoint3D::kOmitted_axisB)) {
        axis2 = (bodyA.GetRotation() * axis1).Normalized();
      }
      storedDef.anchorB = fromJoltPos(worldAnchorB);
      storedDef.omittedFields_.reset(schema::NativeGameJoint3D::kOmitted_anchorB);
      storedDef.axisB = fromJoltVec(axis2);
      storedDef.omittedFields_.reset(schema::NativeGameJoint3D::kOmitted_axisB);
      JPH::Vec3 normal2 = perpendicularAxis(axis2);
      configureLimitsAndMotor(axis2, normal2);

      settings.mPoint1 = JPH::RVec3(anchorALocal - comA);
      settings.mHingeAxis1 = axis1;
      settings.mNormalAxis1 = normal1;
      settings.mPoint2 = worldAnchorB;
      settings.mHingeAxis2 = axis2;
      settings.mNormalAxis2 = normal2;

      hinge = static_cast<JPH::HingeConstraint *>(
          settings.Create(bodyA, JPH::Body::sFixedToWorld));
    }

    if (joint.motorEnabled.value_or(false)) {
      hinge->SetMotorState(JPH::EMotorState::Velocity);
      hinge->SetTargetAngularVelocity(
          static_cast<float>(joint.motorTargetVelocity.value_or(0.0)));
    }
    world.AddConstraint(hinge.GetPtr());
    activeJoints.push_back(ActiveJoint{std::move(storedDef), std::move(hinge)});

    auto &bi = world.GetBodyInterface();
    bi.ActivateBody(bodyIdA);
    if (hasBodyB) {
      bi.ActivateBody(bodyIdB);
    }
  }

  void removeConstraintsForEntity(const std::string &entityId) {
    std::size_t idx = 0;
    while (idx < activeJoints.size()) {
      const auto &def = activeJoints[idx].def;
      const bool referencesEntity =
          def.entityA == entityId ||
          (def.entityB.has_value() && *def.entityB == entityId);
      if (referencesEntity) {
        world.RemoveConstraint(activeJoints[idx].constraint.GetPtr());
        if (idx + 1 < activeJoints.size()) {
          activeJoints[idx] = std::move(activeJoints.back());
        }
        activeJoints.pop_back();
      } else {
        ++idx;
      }
    }
  }

  void clearAllConstraints() {
    for (auto &aj : activeJoints) {
      world.RemoveConstraint(aj.constraint.GetPtr());
    }
    activeJoints.clear();
  }

  ~Impl() {
    // Always detach all constraints before removing or destroying any body.
    clearAllConstraints();
    characters.clear();
    auto &bi = world.GetBodyInterface();
    for (const auto &[id, body] : bodies) {
      (void)id;
      bi.RemoveBody(body);
      bi.DestroyBody(body);
    }
  }
  Impl(const Impl &) = delete;
  Impl &operator=(const Impl &) = delete;
  Impl(Impl &&) = delete;
  Impl &operator=(Impl &&) = delete;
};

PhysicsWorld::PhysicsWorld(
    std::span<const RuntimeEntity3D> entities,
    Vec3 gravity,
    std::span<const schema::NativeGamePhysicsMaterial> materials,
    std::span<const schema::NativeGameJoint3D> joints)
    : impl_((init(), std::make_unique<Impl>(entities, gravity, materials, joints)
                         .release())) {}

void PhysicsWorld::ImplDeleter::operator()(Impl *impl) const noexcept {
  std::default_delete<Impl>{}(impl);
}
PhysicsWorld::PhysicsWorld(PhysicsWorld &&) noexcept = default;
PhysicsWorld &PhysicsWorld::operator=(PhysicsWorld &&) noexcept = default;

void PhysicsWorld::reconcileTyped(std::span<const RuntimeEntity> entities) {
  std::vector<RuntimeEntity3D> nextAuthored;
  nextAuthored.reserve(entities.size());
  std::set<std::string> ids;
  for (const auto &entry : entities) {
    const auto *e3d = std::get_if<RuntimeEntity3D>(&entry);
    if (!e3d) {
      throw Error("validation_error", "3D physics world requires 3D entities");
    }
    ids.insert(e3d->authored.id);
    nextAuthored.push_back(*e3d);
  }
  auto &bi = impl_->world.GetBodyInterface();
  std::set<JPH::uint32> removedBodyRawIds;
  for (auto it = impl_->bodies.begin(); it != impl_->bodies.end();) {
    if (!ids.contains(it->first)) {
      const JPH::BodyID removedId = it->second;
      const JPH::uint32 rawId = removedId.GetIndexAndSequenceNumber();
      removedBodyRawIds.insert(rawId);
      // Remove every constraint referencing this body BEFORE removing the body.
      impl_->removeConstraintsForEntity(it->first);
      impl_->names.erase(rawId);
      for (auto cit = impl_->activeSubShapeContacts.begin();
           cit != impl_->activeSubShapeContacts.end();) {
        if (cit->first.body1 == rawId || cit->first.body2 == rawId) {
          cit = impl_->activeSubShapeContacts.erase(cit);
        } else {
          ++cit;
        }
      }
      bi.RemoveBody(removedId);
      bi.DestroyBody(removedId);
      if (!removedId.IsInvalid() && removedId.GetIndex() < kMaxBodies) {
        impl_->bodyAllocator.freeBodySlots.push_back(removedId.GetIndex());
      }
      it = impl_->bodies.erase(it);
    } else {
      ++it;
    }
  }
  for (auto it = impl_->characters.begin(); it != impl_->characters.end();) {
    if (!ids.contains(it->first)) {
      it = impl_->characters.erase(it);
    } else {
      ++it;
    }
  }
  // Invalidate character support references whose supporting body disappeared
  // BEFORE spawning any new bodies so stale ground body IDs can never linger.
  if (!removedBodyRawIds.empty()) {
    for (const auto &e : nextAuthored) {
      const auto charIt = impl_->characters.find(e.authored.id);
      if (charIt == impl_->characters.end()) {
        continue;
      }
      auto &c = *charIt->second;
      const JPH::BodyID groundId = c.GetGroundBodyID();
      if (!groundId.IsInvalid() &&
          removedBodyRawIds.contains(groundId.GetIndexAndSequenceNumber())) {
        const auto objLayer = colliderLayer(e.authored.collider);
        c.RefreshContacts(impl_->world.GetDefaultBroadPhaseLayerFilter(objLayer),
                          impl_->world.GetDefaultLayerFilter(objLayer), {}, {},
                          impl_->allocator);
      }
    }
  }
  for (const auto &e : nextAuthored) {
    const auto &id = e.authored.id;
    if (!impl_->bodies.contains(id) && !impl_->characters.contains(id)) {
      impl_->add(e);
    }
  }
  impl_->authored = std::move(nextAuthored);
}

void PhysicsWorld::stepTyped(const std::map<std::string, MovementIntent> &intents) {
  auto &x = *impl_;
  constexpr float dt = 1.F / 60.F;
  for (const auto &e : x.authored) {
    const auto &entity = e.authored;
    auto it = x.characters.find(entity.id);
    if (it == x.characters.end()) {
      continue;
    }
    auto &c = *it->second;
    Vec3 moveVec{0.0, 0.0, 0.0};
    bool jump = false;
    if (const auto intentIt = intents.find(entity.id); intentIt != intents.end()) {
      const auto &in = intentIt->second;
      if (const auto *v3 = std::get_if<Vec3>(&in.move)) {
        moveVec = *v3;
      } else if (const auto *v2 = std::get_if<schema::NativeGame2dVector>(&in.move)) {
        moveVec = Vec3{v2->x, 0.0, v2->y};
      }
      jump = in.jump;
    }
    (void)toJoltVec(moveVec);
    if (!entity.character.has_value()) {
      continue;
    }
    const auto &characterCfg = *entity.character;
    const float stepHeight = static_cast<float>(characterCfg.stepHeight);
    const auto objLayer = colliderLayer(entity.collider);

    // If a character's supporting ground body no longer exists (e.g. after
    // restore from a snapshot where ground was removed), refresh contacts so
    // stale ground state or velocity is never reused.
    const JPH::BodyID groundId = c.GetGroundBodyID();
    if (!groundId.IsInvalid() &&
        !x.names.contains(groundId.GetIndexAndSequenceNumber())) {
      c.RefreshContacts(x.world.GetDefaultBroadPhaseLayerFilter(objLayer),
                        x.world.GetDefaultLayerFilter(objLayer), {}, {},
                        x.allocator);
    }

    if (characterCfg.motor.has_value()) {
      // Refresh supporting ground body velocity (e.g. moving kinematic platform).
      c.UpdateGroundVelocity();
      const bool grounded =
          c.GetGroundState() == JPH::CharacterBase::EGroundState::OnGround;
      const Vec3 platformVel =
          grounded ? fromJoltVec(c.GetGroundVelocity()) : Vec3{0.0, 0.0, 0.0};
      const auto motorOut = CharacterMotor::step(
          fromJoltVec(c.GetLinearVelocity()), moveVec, grounded, jump,
          platformVel, *characterCfg.motor, characterCfg.speed,
          characterCfg.jumpSpeed, static_cast<double>(dt), x.gravity);
      c.SetLinearVelocity(toJoltVec(motorOut.velocity));
    } else {
      // Exact legacy character velocity behavior shared with ClientPredictor.
      const bool grounded =
          c.GetGroundState() == JPH::CharacterBase::EGroundState::OnGround;
      const auto legacyOut = CharacterMotor::stepLegacy3D(
          fromJoltVec(c.GetLinearVelocity()), moveVec, grounded, jump,
          fromJoltVec(c.GetGroundVelocity()), characterCfg.speed,
          characterCfg.jumpSpeed, static_cast<double>(dt), x.gravity);
      c.SetLinearVelocity(toJoltVec(legacyOut.velocity));
    }

    JPH::CharacterVirtual::ExtendedUpdateSettings settings;
    settings.mWalkStairsStepUp = JPH::Vec3(0.F, stepHeight, 0.F);
    c.ExtendedUpdate(dt, x.world.GetGravity(), settings,
                     x.world.GetDefaultBroadPhaseLayerFilter(objLayer),
                     x.world.GetDefaultLayerFilter(objLayer),
                     {}, {}, x.allocator);
  }
  checkCancellation();
  const auto status = x.world.Update(dt, 1, &x.allocator, &x.jobs);
  if (!x.allocator.IsEmpty()) {
    throw Error("physics_error", "Jolt step retained temporary allocations");
  }
  if (status != JPH::EPhysicsUpdateError::None) {
    throw Error("physics_error", "Jolt step capacity exceeded");
  }
}

void PhysicsWorld::commandTyped(const PhysicsCommand &command) {
  auto &x = *impl_;
  auto lookupBodyType = [&](const std::string &id) -> schema::NativeGameBodyType {
    const auto authored = std::find_if(
        x.authored.begin(), x.authored.end(),
        [&](const RuntimeEntity3D &e) { return e.authored.id == id; });
    if (authored != x.authored.end() && authored->authored.body.has_value()) {
      return authored->authored.body->type;
    }
    return schema::NativeGameBodyType::Static;
  };
  auto requireEntityId =
      [](const std::optional<std::string> &entityId) -> const std::string & {
    if (!entityId.has_value() || entityId->empty()) {
      throw Error("command_error", "Physics command requires entityId");
    }
    return *entityId;
  };
  auto &bi = x.world.GetBodyInterface();
  std::visit(
      [&](const auto &cmd) {
        using T = std::decay_t<decltype(cmd)>;
        if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandSetPosition>) {
          const auto &id = requireEntityId(cmd.entityId);
          auto body = x.bodies.find(id);
          auto character = x.characters.find(id);
          if (body == x.bodies.end() && character == x.characters.end()) {
            throw Error("command_error", "Entity has no physics owner: " + id);
          }
          const auto p = toJoltVec(cmd.position);
          if (character != x.characters.end()) {
            character->second->SetPosition(JPH::RVec3(p));
          } else {
            bi.SetPosition(body->second, JPH::RVec3(p), JPH::EActivation::Activate);
          }
        } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandSetVelocity>) {
          const auto &id = requireEntityId(cmd.entityId);
          auto body = x.bodies.find(id);
          auto character = x.characters.find(id);
          if (body == x.bodies.end() && character == x.characters.end()) {
            throw Error("command_error", "Entity has no physics owner: " + id);
          }
          if (body != x.bodies.end() &&
              lookupBodyType(id) == schema::NativeGameBodyType::Static) {
            throw Error("command_error", "Command requires movable body");
          }
          const auto v = toJoltVec(cmd.velocity);
          if (character != x.characters.end()) {
            character->second->SetLinearVelocity(v);
          } else {
            bi.SetLinearVelocity(body->second, v);
          }
        } else if constexpr (std::is_same_v<T, schema::NativeGameScriptCommandApplyImpulse>) {
          const auto &id = requireEntityId(cmd.entityId);
          auto body = x.bodies.find(id);
          auto character = x.characters.find(id);
          if (body == x.bodies.end() && character == x.characters.end()) {
            throw Error("command_error", "Entity has no physics owner: " + id);
          }
          if (body != x.bodies.end() &&
              lookupBodyType(id) != schema::NativeGameBodyType::Dynamic) {
            throw Error("command_error", "Command requires movable body");
          }
          if (body == x.bodies.end()) {
            throw Error("command_error", "Cannot apply impulse to virtual character");
          }
          bi.AddImpulse(body->second, toJoltVec(cmd.impulse));
        } else {
          throw Error("command_error", "Unsupported 2D physics command in 3D world");
        }
      },
      command);
}

void PhysicsWorld::applyTorqueTyped(const std::string &entityId,
                                    const Vec3 &torque) {
  auto &x = *impl_;
  auto body = x.bodies.find(entityId);
  if (body == x.bodies.end()) {
    if (x.characters.contains(entityId)) {
      throw Error("command_error", "Cannot apply torque to virtual character");
    }
    throw Error("command_error", "Entity has no physics owner: " + entityId);
  }
  auto &bi = x.world.GetBodyInterface();
  if (bi.GetMotionType(body->second) != JPH::EMotionType::Dynamic) {
    throw Error("command_error", "Torque requires a dynamic body");
  }
  bi.AddTorque(body->second, toJoltVec(torque), JPH::EActivation::Activate);
}

void PhysicsWorld::setAngularVelocityTyped(const std::string &entityId,
                                           const Vec3 &omega) {
  auto &x = *impl_;
  auto body = x.bodies.find(entityId);
  if (body == x.bodies.end()) {
    if (x.characters.contains(entityId)) {
      throw Error("command_error",
                  "Cannot set angular velocity on virtual character");
    }
    throw Error("command_error", "Entity has no physics owner: " + entityId);
  }
  auto &bi = x.world.GetBodyInterface();
  if (bi.GetMotionType(body->second) == JPH::EMotionType::Static) {
    throw Error("command_error", "Angular velocity requires a movable body");
  }
  bi.SetAngularVelocity(body->second, toJoltVec(omega));
}

std::optional<Vec3> PhysicsWorld::angularVelocityTyped(
    const std::string &entityId) const {
  const auto &x = *impl_;
  const auto body = x.bodies.find(entityId);
  if (body == x.bodies.end()) {
    return std::nullopt;
  }
  return fromJoltVec(x.world.GetBodyInterface().GetAngularVelocity(body->second));
}

void PhysicsWorld::setJointsTyped(
    std::span<const schema::NativeGameJoint3D> joints) {
  auto &x = *impl_;
  // Validate the replacement joint set before mutating live constraints.
  x.validateJointList(joints);
  x.clearAllConstraints();
  for (const auto &j : joints) {
    x.addJoint(j);
  }
}

std::vector<SpatialEntityState> PhysicsWorld::entitiesTyped() const {
  std::vector<SpatialEntityState> result;
  result.reserve(impl_->authored.size());
  const auto &bi = impl_->world.GetBodyInterface();
  for (const auto &e : impl_->authored) {
    const auto &id = e.authored.id;
    SpatialEntityState state;
    state.id = id;
    schema::NativeGameTransform transform = e.authored.transform;
    state.velocity = e.velocity;
    state.grounded = e.grounded;

    auto b = impl_->bodies.find(id);
    auto c = impl_->characters.find(id);
    if (b != impl_->bodies.end()) {
      transform.position = fromJoltPos(bi.GetPosition(b->second));
      transform.omittedFields_.reset(0);
      const auto q = bi.GetRotation(b->second);
      transform.rotation = {static_cast<double>(q.GetX()),
                            static_cast<double>(q.GetY()),
                            static_cast<double>(q.GetZ()),
                            static_cast<double>(q.GetW())};
      transform.omittedFields_.reset(1);
      state.velocity = fromJoltVec(bi.GetLinearVelocity(b->second));
    } else if (c != impl_->characters.end()) {
      transform.position = fromJoltPos(c->second->GetPosition());
      transform.omittedFields_.reset(0);
      state.velocity = fromJoltVec(c->second->GetLinearVelocity());
      state.grounded = c->second->GetGroundState() ==
                       JPH::CharacterBase::EGroundState::OnGround;
    }
    state.transform = std::move(transform);
    result.push_back(std::move(state));
  }
  return result;
}

std::vector<ContactEvent> PhysicsWorld::contactsTyped() const {
  std::map<std::pair<std::string, std::string>, bool> pairs;
  auto add = [&](const std::string &a, const std::string &b, bool sensor) {
    pairs[{std::min(a, b), std::max(a, b)}] = sensor;
  };
  for (const auto &[pair, sensor] : impl_->aggregatedBodyContacts()) {
    auto a = impl_->names.find(pair.first), b = impl_->names.find(pair.second);
    if (a != impl_->names.end() && b != impl_->names.end()) {
      add(a->second, b->second, sensor);
    }
  }
  for (const auto &[id, character] : impl_->characters) {
    for (const auto &c : character->GetActiveContacts()) {
      auto b = impl_->names.find(c.mBodyB.GetIndexAndSequenceNumber());
      if (b != impl_->names.end() && (c.mHadCollision || c.mIsSensorB)) {
        add(id, b->second, c.mIsSensorB);
      }
    }
  }
  std::vector<ContactEvent> result;
  result.reserve(pairs.size());
  for (const auto &[pair, sensor] : pairs) {
    ContactEvent ev;
    ev.kind = "contact";
    ev.a = pair.first;
    ev.b = pair.second;
    ev.sensor = sensor;
    result.push_back(std::move(ev));
  }
  return result;
}

SpatialQueryResult PhysicsWorld::queryTyped(const SpatialQuery &query) const {
  const auto *origin3 = std::get_if<Vec3>(&query.origin);
  const auto *dir3 = std::get_if<Vec3>(&query.direction);
  if (!origin3 || !dir3) {
    throw Error("command_error", "3D raycast requires 3D origin and direction");
  }
  const auto origin = toJoltVec(*origin3);
  auto direction = toJoltVec(*dir3);
  if (direction.LengthSq() < 1e-10F) {
    throw Error("command_error", "Ray direction must be nonzero");
  }
  if (!std::isfinite(query.maxDistance)) {
    throw Error("validation_error", "Ray maxDistance must be finite");
  }
  direction = direction.Normalized() * static_cast<float>(query.maxDistance);
  JPH::RayCastResult result;
  const bool hit = impl_->world.GetNarrowPhaseQuery().CastRay(
      JPH::RRayCast(JPH::RVec3(origin), direction), result);
  SpatialQueryResult out;
  out.queryId = query.queryId;
  out.ownerId = query.ownerId;
  out.hit = hit;
  if (hit) {
    if (const auto nameIt =
            impl_->names.find(result.mBodyID.GetIndexAndSequenceNumber());
        nameIt != impl_->names.end()) {
      out.entityId = nameIt->second;
    } else {
      for (const auto &[id, body] : impl_->bodies) {
        if (body == result.mBodyID) {
          out.entityId = id;
          break;
        }
      }
    }
    out.fraction = static_cast<double>(result.mFraction);
    const auto position = origin + direction * result.mFraction;
    out.position = fromJoltVec(position);
    const JPH::BodyLockRead lock(impl_->world.GetBodyLockInterface(), result.mBodyID);
    if (!lock.Succeeded()) {
      throw Error("physics_error", "Ray hit body is unavailable");
    }
    const auto normal = lock.GetBody().GetWorldSpaceSurfaceNormal(
        result.mSubShapeID2, JPH::RVec3(position));
    if (!std::isfinite(normal.GetX()) || !std::isfinite(normal.GetY()) ||
        !std::isfinite(normal.GetZ()) || normal.LengthSq() < 1e-10F) {
      throw Error("physics_error", "Ray hit surface normal is invalid");
    }
    out.normal = fromJoltVec(normal.Normalized());
  }
  return out;
}

PhysicsSnapshot PhysicsWorld::snapshotTyped() const {
  PhysicsSnapshot3D snap;
  JPH::StateRecorderImpl stream;
  impl_->world.SaveState(stream);
  const auto &worldBytes = stream.GetData();

  std::vector<schema::NativeGameJoint3D> jointDefs;
  jointDefs.reserve(impl_->activeJoints.size());
  for (const auto &aj : impl_->activeJoints) {
    jointDefs.push_back(aj.def);
  }
  snap.joltStateBytes = encodeFramedWorldState(
      jointDefs, impl_->bodyAllocator, impl_->activeSubShapeContacts,
      std::string_view(worldBytes.data(), worldBytes.size()));

  for (const auto &[id, c] : impl_->characters) {
    JPH::StateRecorderImpl saved;
    c->SaveState(saved);
    const auto &charBytes = saved.GetData();
    snap.characterStateBytes[id].assign(
        reinterpret_cast<const std::uint8_t *>(charBytes.data()),
        reinterpret_cast<const std::uint8_t *>(charBytes.data()) +
            charBytes.size());
  }
  const auto bodyContacts = impl_->aggregatedBodyContacts();
  snap.activeContacts.reserve(bodyContacts.size());
  for (const auto &[pair, sensor] : bodyContacts) {
    snap.activeContacts.push_back(
        PhysicsContactPair3D{pair.first, pair.second, sensor});
  }
  for (const auto &[id, body] : impl_->bodies) {
    snap.bodyIds[id] = body.GetIndexAndSequenceNumber();
  }
  snap.nextCharacterId = impl_->nextCharacterId;
  return PhysicsSnapshot{std::move(snap)};
}

void PhysicsWorld::restoreTyped(const PhysicsSnapshot &saved) {
  const auto *snap = std::get_if<PhysicsSnapshot3D>(&saved.data);
  if (!snap) {
    throw Error("snapshot_error", "Invalid 3D physics snapshot");
  }
  if (snap->joltStateBytes.empty() ||
      snap->joltStateBytes.size() > kMaxSnapshotBytes) {
    throw Error("snapshot_error", "Invalid physics world state");
  }

  std::vector<schema::NativeGameJoint3D> restoredJoints;
  std::optional<BodyAllocatorState> restoredAllocator;
  std::optional<std::map<SubShapeContactKey, bool>> restoredSubShapeContacts;
  std::span<const std::uint8_t> rawJoltBytes;
  (void)decodeFramedWorldState(snap->joltStateBytes, restoredJoints,
                               restoredAllocator, restoredSubShapeContacts,
                               rawJoltBytes);
  if (rawJoltBytes.empty() || rawJoltBytes.size() > kMaxSnapshotBytes) {
    throw Error("snapshot_error", "Invalid physics world state");
  }

  std::map<std::string, JPH::uint32> bodyIds;
  for (const auto &[id, rawId] : snap->bodyIds) {
    bodyIds[id] = static_cast<JPH::uint32>(rawId);
  }
  std::map<SubShapeContactKey, bool> subContacts;
  if (restoredSubShapeContacts.has_value()) {
    subContacts = std::move(*restoredSubShapeContacts);
  } else {
    for (const auto &c : snap->activeContacts) {
      subContacts[makeSubShapeContactKey(static_cast<JPH::uint32>(c.bodyA), 0U,
                                         static_cast<JPH::uint32>(c.bodyB),
                                         0U)] = c.sensor;
    }
  }

  auto next = std::make_unique<Impl>(impl_->authored, impl_->gravity,
                                     impl_->materials, restoredJoints,
                                     &bodyIds);
  if (next->bodies.size() != bodyIds.size()) {
    throw Error("snapshot_error", "Mismatched physics body layout");
  }
  for (const auto &[id, rawId] : bodyIds) {
    (void)rawId;
    if (!next->bodies.contains(id)) {
      throw Error("snapshot_error", "Unknown physics body identity");
    }
  }
  if (restoredAllocator.has_value()) {
    next->bodyAllocator = std::move(*restoredAllocator);
    // Ensure every live body's slot/sequence is reflected in the allocator state.
    for (const auto &[id, body] : next->bodies) {
      (void)id;
      next->recordAllocatedBodyId(body);
    }
  }
  next->nextCharacterId = snap->nextCharacterId;
  next->activeSubShapeContacts = std::move(subContacts);

  JPH::StateRecorderImpl stream;
  stream.WriteBytes(reinterpret_cast<const char *>(rawJoltBytes.data()),
                    rawJoltBytes.size());
  stream.Rewind();
  if (!next->world.RestoreState(stream) || stream.IsFailed()) {
    throw Error("snapshot_error", "Invalid physics world state");
  }
  for (const auto &[id, c] : next->characters) {
    const auto it = snap->characterStateBytes.find(id);
    if (it == snap->characterStateBytes.end() ||
        it->second.size() > kMaxSnapshotBytes) {
      throw Error("snapshot_error", "Missing character state");
    }
    JPH::StateRecorderImpl state;
    state.WriteBytes(reinterpret_cast<const char *>(it->second.data()),
                     it->second.size());
    state.Rewind();
    c->RestoreState(state);
    if (state.IsFailed()) {
      throw Error("snapshot_error", "Invalid character state");
    }
    // Preserve sequence counter for any saved character ground body ID even on
    // legacy v1 snapshots so future spawns cannot alias it.
    next->recordAllocatedBodyId(c->GetGroundBodyID());
  }
  impl_.reset(next.release());
}
} // namespace nodetool::game
