#include "World.h"
#include "core/Error.h"

#include <Jolt/Jolt.h>

#include <Jolt/Core/Factory.h>
#include <Jolt/Core/JobSystemSingleThreaded.h>
#include <Jolt/Core/TempAllocator.h>
#include <Jolt/Physics/Body/BodyCreationSettings.h>
#include <Jolt/Physics/Body/BodyLock.h>
#include <Jolt/Physics/Character/CharacterVirtual.h>
#include <Jolt/Physics/Collision/CastResult.h>
#include <Jolt/Physics/Collision/ContactListener.h>
#include <Jolt/Physics/Collision/RayCast.h>
#include <Jolt/Physics/Collision/Shape/BoxShape.h>
#include <Jolt/Physics/Collision/Shape/CapsuleShape.h>
#include <Jolt/Physics/Collision/Shape/MeshShape.h>
#include <Jolt/Physics/Collision/Shape/SphereShape.h>
#include <Jolt/Physics/PhysicsSystem.h>
#include <Jolt/Physics/StateRecorderImpl.h>
#include <Jolt/RegisterTypes.h>
#include <algorithm>
#include <cmath>
#include <map>
#include <mutex>
#include <set>
#include <type_traits>
#include <utility>
#include <vector>

namespace nodetool::game {
namespace {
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

Vec3 fromJoltVec(JPH::Vec3Arg v) {
  return Vec3{static_cast<double>(v.GetX()), static_cast<double>(v.GetY()),
              static_cast<double>(v.GetZ())};
}

Vec3 fromJoltPos(JPH::RVec3Arg v) {
  return Vec3{static_cast<double>(v.GetX()), static_cast<double>(v.GetY()),
              static_cast<double>(v.GetZ())};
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
  std::map<JPH::uint32, std::string> names;
  std::map<std::pair<JPH::uint32, JPH::uint32>, bool> activeContacts;
  std::map<std::string, JPH::BodyID> bodies;
  std::map<std::string, JPH::Ref<JPH::CharacterVirtual>> characters;
  std::uint32_t nextCharacterId = 1;

  void OnContactAdded(const JPH::Body &a, const JPH::Body &b,
                      const JPH::ContactManifold &,
                      JPH::ContactSettings &) override {
    activeContacts[{std::min(a.GetID().GetIndexAndSequenceNumber(),
                             b.GetID().GetIndexAndSequenceNumber()),
                    std::max(a.GetID().GetIndexAndSequenceNumber(),
                             b.GetID().GetIndexAndSequenceNumber())}] =
        a.IsSensor() || b.IsSensor();
  }
  void OnContactPersisted(const JPH::Body &a, const JPH::Body &b,
                          const JPH::ContactManifold &m,
                          JPH::ContactSettings &settings) override {
    OnContactAdded(a, b, m, settings);
  }
  void OnContactRemoved(const JPH::SubShapeIDPair &pair) override {
    const auto a = pair.GetBody1ID().GetIndexAndSequenceNumber(),
               b = pair.GetBody2ID().GetIndexAndSequenceNumber();
    activeContacts.erase({std::min(a, b), std::max(a, b)});
  }

  explicit Impl(std::span<const RuntimeEntity3D> entities,
                Vec3 gravityVec = {0.0, -9.81, 0.0},
                const std::map<std::string, JPH::uint32> *restoredIds = nullptr)
      : authored(entities.begin(), entities.end()), gravity(gravityVec) {
    init();
    world.SetContactListener(this);
    world.Init(20000, 0, 40000, 20000, broad, broadFilter, pairFilter);
    world.SetGravity(toJoltVec(gravity));
    for (const auto &e : authored) {
      add(e, restoredIds);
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
        if (effectiveShape == schema::NativeGameColliderOption0Shape::Box) {
          const auto half = toJoltVec(primitive->halfExtents);
          const auto minimum = std::min({half.GetX(), half.GetY(), half.GetZ()});
          if (minimum < .0001F) {
            throw Error("validation_error",
                        "Box extents must be at least .0001 meters");
          }
          auto shapeResult =
              JPH::BoxShapeSettings(half, std::min(.05F, minimum * .5F))
                  .Create();
          if (shapeResult.HasError()) {
            throw Error("validation_error",
                        "Invalid box collider: " +
                            std::string(shapeResult.GetError()));
          }
          geometry = shapeResult.Get();
        } else if (effectiveShape == schema::NativeGameColliderOption0Shape::Sphere) {
          const auto radius = static_cast<float>(primitive->radius);
          if (radius < .0001F) {
            throw Error("validation_error", "Sphere radius too small");
          }
          auto shapeResult = JPH::SphereShapeSettings(radius).Create();
          if (shapeResult.HasError()) {
            throw Error("validation_error",
                        "Invalid sphere collider: " +
                            std::string(shapeResult.GetError()));
          }
          geometry = shapeResult.Get();
        } else {
          const auto radius = static_cast<float>(primitive->radius);
          const auto height = static_cast<float>(primitive->halfHeight);
          if (radius < .0001F || height < .0001F) {
            throw Error("validation_error", "Capsule dimensions too small");
          }
          auto shapeResult = JPH::CapsuleShapeSettings(height, radius).Create();
          if (shapeResult.HasError()) {
            throw Error("validation_error",
                        "Invalid capsule collider: " +
                            std::string(shapeResult.GetError()));
          }
          geometry = shapeResult.Get();
        }
        isSensor = primitive->sensor;
        objLayer = makeObjectLayer(primitive->layer, primitive->mask);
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
      settings.mMaxSlopeAngle =
          static_cast<float>(entity.character->maxSlopeDegrees) * JPH::JPH_PI / 180.F;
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
      if (motion == JPH::EMotionType::Dynamic) {
        settings.mOverrideMassProperties =
            JPH::EOverrideMassProperties::CalculateInertia;
        settings.mMassPropertiesOverride.mMass =
            entity.body.has_value() ? static_cast<float>(entity.body->mass) : 1.F;
      }
      const Vec3 initialVelocity =
          e.velocity.has_value()
              ? *e.velocity
              : (entity.body.has_value() ? entity.body->velocity : Vec3{0.0, 0.0, 0.0});
      settings.mLinearVelocity = toJoltVec(initialVelocity);
      if (restoredIds) {
        if (const auto restoredIt = restoredIds->find(id);
            restoredIt != restoredIds->end()) {
          const JPH::BodyID assigned(restoredIt->second);
          if (!world.GetBodyInterface().CreateBodyWithID(assigned, settings)) {
            throw Error("snapshot_error", "Invalid body identity");
          }
          bodies[id] = assigned;
          world.GetBodyInterface().AddBody(assigned, JPH::EActivation::Activate);
        } else {
          bodies[id] = world.GetBodyInterface().CreateAndAddBody(
              settings, JPH::EActivation::Activate);
        }
      } else {
        bodies[id] = world.GetBodyInterface().CreateAndAddBody(
            settings, JPH::EActivation::Activate);
      }
      if (bodies[id].IsInvalid()) {
        throw Error("resource_limit", "Physics body capacity reached");
      }
      names[bodies[id].GetIndexAndSequenceNumber()] = id;
    }
  }

  ~Impl() {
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

PhysicsWorld::PhysicsWorld(std::span<const RuntimeEntity3D> entities,
                           Vec3 gravity)
    : impl_((init(), std::make_unique<Impl>(entities, gravity).release())) {}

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
  for (auto it = impl_->bodies.begin(); it != impl_->bodies.end();) {
    if (!ids.contains(it->first)) {
      impl_->names.erase(it->second.GetIndexAndSequenceNumber());
      bi.RemoveBody(it->second);
      bi.DestroyBody(it->second);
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
    auto move = toJoltVec(moveVec);
    if (move.LengthSq() > 1.F) {
      move = move.Normalized();
    }
    if (!entity.character.has_value()) {
      continue;
    }
    const auto &characterCfg = *entity.character;
    const float speed = static_cast<float>(characterCfg.speed);
    const float jumpSpeed = static_cast<float>(characterCfg.jumpSpeed);
    const float stepHeight = static_cast<float>(characterCfg.stepHeight);

    auto velocity = c.GetLinearVelocity();
    const bool grounded =
        c.GetGroundState() == JPH::CharacterBase::EGroundState::OnGround;
    velocity.SetX(move.GetX() * speed);
    velocity.SetZ(move.GetZ() * speed);
    if (grounded) {
      velocity.SetY(c.GetGroundVelocity().GetY());
      if (jump) {
        velocity.SetY(jumpSpeed);
      }
    } else {
      velocity += x.world.GetGravity() * dt;
    }
    c.SetLinearVelocity(velocity);
    JPH::CharacterVirtual::ExtendedUpdateSettings settings;
    settings.mWalkStairsStepUp = JPH::Vec3(0.F, stepHeight, 0.F);
    const auto objLayer = colliderLayer(entity.collider);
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
  for (const auto &[pair, sensor] : impl_->activeContacts) {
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
  snap.joltStateBytes.assign(
      reinterpret_cast<const std::uint8_t *>(worldBytes.data()),
      reinterpret_cast<const std::uint8_t *>(worldBytes.data()) +
          worldBytes.size());
  for (const auto &[id, c] : impl_->characters) {
    JPH::StateRecorderImpl saved;
    c->SaveState(saved);
    const auto &charBytes = saved.GetData();
    snap.characterStateBytes[id].assign(
        reinterpret_cast<const std::uint8_t *>(charBytes.data()),
        reinterpret_cast<const std::uint8_t *>(charBytes.data()) +
            charBytes.size());
  }
  snap.activeContacts.reserve(impl_->activeContacts.size());
  for (const auto &[pair, sensor] : impl_->activeContacts) {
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
      snap->joltStateBytes.size() > std::size_t{16} * 1024 * 1024) {
    throw Error("snapshot_error", "Invalid physics world state");
  }
  std::map<std::string, JPH::uint32> bodyIds;
  for (const auto &[id, rawId] : snap->bodyIds) {
    bodyIds[id] = static_cast<JPH::uint32>(rawId);
  }
  std::map<std::pair<JPH::uint32, JPH::uint32>, bool> contacts;
  for (const auto &c : snap->activeContacts) {
    contacts[{static_cast<JPH::uint32>(c.bodyA),
              static_cast<JPH::uint32>(c.bodyB)}] = c.sensor;
  }

  auto next = std::make_unique<Impl>(impl_->authored, impl_->gravity, &bodyIds);
  if (next->bodies.size() != bodyIds.size()) {
    throw Error("snapshot_error", "Mismatched physics body layout");
  }
  for (const auto &[id, rawId] : bodyIds) {
    (void)rawId;
    if (!next->bodies.contains(id)) {
      throw Error("snapshot_error", "Unknown physics body identity");
    }
  }
  next->nextCharacterId = snap->nextCharacterId;
  next->activeContacts = std::move(contacts);

  JPH::StateRecorderImpl stream;
  stream.WriteBytes(
      reinterpret_cast<const char *>(snap->joltStateBytes.data()),
      snap->joltStateBytes.size());
  stream.Rewind();
  if (!next->world.RestoreState(stream) || stream.IsFailed()) {
    throw Error("snapshot_error", "Invalid physics world state");
  }
  for (const auto &[id, c] : next->characters) {
    const auto it = snap->characterStateBytes.find(id);
    if (it == snap->characterStateBytes.end() ||
        it->second.size() > std::size_t{16} * 1024 * 1024) {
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
  }
  impl_.reset(next.release());
}
} // namespace nodetool::game
