#include "core/Error.h"
#include "scene/ComponentRegistry.h"
#include "scene/SceneRegistry.h"
#include <chrono>
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <memory>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

using namespace nodetool::game;

namespace {

void require(bool condition, const char *message) {
  if (!condition) {
    throw std::runtime_error(message);
  }
}

template <typename Fn>
void expectErrorCode(Fn &&fn, const char *expectedCode, const char *message) {
  try {
    fn();
  } catch (const Error &err) {
    if (err.code == expectedCode) {
      return;
    }
    throw std::runtime_error(std::string(message) + " (got code: " + err.code +
                             ")");
  }
  throw std::runtime_error(message);
}

void testCreateFindAndDuplicateRejection() {
  SceneRegistry reg(SceneDimension::Dim3D);
  require(reg.dimension() == SceneDimension::Dim3D, "Dimension matches 3D");
  require(reg.liveCount() == 0, "Starts empty");

  const entt::entity a = reg.createEntity("alpha", "Alpha");
  const entt::entity b = reg.createEntity("beta", "Beta");
  require(reg.liveCount() == 2, "Live count tracks creations");
  require(reg.findById("alpha") == a, "findById locates alpha");
  require(reg.findById("beta") == b, "findById locates beta");
  require(reg.findById("missing") == entt::null, "findById returns null");
  require(reg.idOf(a) == "alpha", "idOf matches");
  require(reg.isAlive(a) && reg.isValid(a), "New entity is alive and valid");
  require(!reg.isAlive(entt::null) && !reg.isValid(entt::null),
          "Null entity is neither alive nor valid");

  expectErrorCode([&] { reg.createEntity(""); }, "command_error",
                  "Empty id must be rejected");
  expectErrorCode([&] { reg.createEntity("alpha"); }, "command_error",
                  "Duplicate live id must be rejected");
}

void testHierarchyAndCycles() {
  SceneRegistry reg(SceneDimension::Dim3D);
  const entt::entity root = reg.createEntity("root");
  const entt::entity child = reg.createEntity("child");
  const entt::entity grand = reg.createEntity("grand");
  const entt::entity other = reg.createEntity("other");

  reg.setParent(child, root);
  reg.setParent(grand, child);
  require(reg.parentOf(root) == entt::null && reg.depthOf(root) == 0,
          "Root depth is 0");
  require(reg.parentOf(child) == root && reg.depthOf(child) == 1,
          "Child depth is 1");
  require(reg.parentOf(grand) == child && reg.depthOf(grand) == 2,
          "Grandchild depth is 2");
  require(reg.childrenOf(root).size() == 1 && reg.childrenOf(root)[0] == child,
          "Root children contains child");

  // Reparent child under other -> depth of child and grandchild updates.
  reg.setParent(other, root);
  reg.setParent(child, other);
  require(reg.depthOf(other) == 1, "Other depth is 1");
  require(reg.depthOf(child) == 2, "Reparented child depth is 2");
  require(reg.depthOf(grand) == 3, "Reparented grandchild depth is 3");
  require(reg.childrenOf(root).size() == 1 && reg.childrenOf(root)[0] == other,
          "Old parent no longer lists reparented child");

  // Cycle rejection.
  expectErrorCode([&] { reg.setParent(root, root); }, "validation_error",
                  "Self-parent rejected");
  expectErrorCode([&] { reg.setParent(root, grand); }, "validation_error",
                  "Ancestor-descendant cycle rejected");

  // Detach resets subtree depths.
  reg.detachParent(child);
  require(reg.parentOf(child) == entt::null && reg.depthOf(child) == 0,
          "Detached child becomes root");
  require(reg.depthOf(grand) == 1, "Detached child's descendant depth updates");
}

void testDeepCascadeDestroyIterativeAndOrder() {
  SceneRegistry reg(SceneDimension::Dim3D);
  constexpr int kChainDepth = 1000;
  std::vector<entt::entity> chain;
  chain.reserve(kChainDepth);
  for (int i = 0; i < kChainDepth; ++i) {
    std::ostringstream id;
    id << "node_" << std::setw(4) << std::setfill('0') << i;
    const entt::entity e = reg.createEntity(id.str());
    if (i > 0) {
      reg.setParent(e, chain.back());
    }
    chain.push_back(e);
  }
  require(reg.depthOf(chain.back()) == kChainDepth - 1,
          "1000-deep chain depth computed iteratively");

  // Add siblings at depth 1 to test reverse-id tie-break.
  const entt::entity sibA = reg.createEntity("sib_a");
  const entt::entity sibZ = reg.createEntity("sib_z");
  reg.setParent(sibA, chain.front());
  reg.setParent(sibZ, chain.front());

  reg.markPendingDestroy(chain.front());
  require(reg.hasPendingDestroys(), "Pending destroys detected");
  require(reg.isAlive(chain.back()) && !reg.isValid(chain.back()),
          "Pending destroy entity is alive but not valid");

  const auto ordered = reg.collectCascadeDestroyOrder();
  require(ordered.size() == kChainDepth + 2,
          "All 1002 entities collected in cascade");
  require(ordered.front() == chain.back(),
          "Deepest leaf is destroyed first");
  require(ordered.back() == chain.front(), "Root is destroyed last");

  // Check reverse-id tie-break among depth-1 siblings: sib_z before sib_a before node_0001.
  std::size_t idxSibZ = ordered.size();
  std::size_t idxSibA = ordered.size();
  std::size_t idxNode1 = ordered.size();
  for (std::size_t i = 0; i < ordered.size(); ++i) {
    if (ordered[i] == sibZ) {
      idxSibZ = i;
    } else if (ordered[i] == sibA) {
      idxSibA = i;
    } else if (ordered[i] == chain[1]) {
      idxNode1 = i;
    }
  }
  require(idxSibZ < idxSibA && idxSibA < idxNode1,
          "Same-depth cascade breaks ties by reverse id");

  reg.flushDestroyedPhase2(ordered);
  require(reg.liveCount() == 0, "All cascaded entities removed from live index");
  require(!reg.hasPendingDestroys(), "No pending destroys remain after flush");
  require(!reg.isAlive(chain.front()) && !reg.isAlive(chain.back()),
          "Destroyed entities are no longer alive");
}

void testSixteenRoundCascadeCap() {
  // Exactly 16 rounds succeeds.
  {
    SceneRegistry reg(SceneDimension::Dim3D);
    std::vector<entt::entity> entities;
    for (int i = 0; i < 16; ++i) {
      entities.push_back(reg.createEntity("r_" + std::to_string(i)));
    }
    reg.markPendingDestroy(entities[0]);
    std::size_t idx = 0;
    const std::size_t rounds = reg.flushPendingDestroys(
        [&](std::span<const entt::entity> batch) {
          require(batch.size() == 1 && batch[0] == entities[idx],
                  "Phase 1 sees exact entity per round");
          ++idx;
          if (idx < entities.size()) {
            reg.markPendingDestroy(entities[idx]);
          }
        });
    require(rounds == 16, "Exactly 16 cascade rounds executed");
    require(reg.liveCount() == 0, "All 16 entities destroyed");
  }

  // 17th round throws resource_limit.
  {
    SceneRegistry reg(SceneDimension::Dim3D);
    std::vector<entt::entity> entities;
    for (int i = 0; i < 17; ++i) {
      entities.push_back(reg.createEntity("cap_" + std::to_string(i)));
    }
    reg.markPendingDestroy(entities[0]);
    std::size_t idx = 0;
    expectErrorCode(
        [&] {
          reg.flushPendingDestroys([&](std::span<const entt::entity>) {
            ++idx;
            if (idx < entities.size()) {
              reg.markPendingDestroy(entities[idx]);
            }
          });
        },
        "resource_limit", "Exceeding 16 cascade rounds throws resource_limit");
  }
}

void testDeterministicTeardownOrder() {
  SceneRegistry reg(SceneDimension::Dim3D);
  std::vector<std::string> teardownLog;

  reg.raw().on_destroy<VisualOverride3D>().connect<
      +[](std::vector<std::string> &log, entt::registry &, entt::entity) {
        log.push_back("presentation");
      }>(teardownLog);
  reg.raw().on_destroy<BehaviorRuntimeComponent>().connect<
      +[](std::vector<std::string> &log, entt::registry &, entt::entity) {
        log.push_back("script");
      }>(teardownLog);
  reg.raw().on_destroy<PhysicsState3D>().connect<
      +[](std::vector<std::string> &log, entt::registry &, entt::entity) {
        log.push_back("physics");
      }>(teardownLog);
  reg.raw().on_destroy<WorldTransform3D>().connect<
      +[](std::vector<std::string> &log, entt::registry &, entt::entity) {
        log.push_back("transform");
      }>(teardownLog);
  reg.raw().on_destroy<HierarchyComponent>().connect<
      +[](std::vector<std::string> &log, entt::registry &, entt::entity) {
        log.push_back("hierarchy");
      }>(teardownLog);
  reg.raw().on_destroy<IdentityComponent>().connect<
      +[](std::vector<std::string> &log, entt::registry &, entt::entity) {
        log.push_back("identity");
      }>(teardownLog);

  const entt::entity e = reg.createEntity("e1");
  // Deliberately emplace components in scrambled order; pool creation order
  // from SceneRegistry constructor must dictate teardown order.
  reg.raw().emplace<VisualOverride3D>(e);
  reg.raw().emplace<PhysicsState3D>(e);
  reg.raw().emplace<WorldTransform3D>(e);
  reg.raw().emplace<BehaviorRuntimeComponent>(e);

  reg.markPendingDestroy(e);
  reg.flushPendingDestroys();

  const std::vector<std::string> expected = {
      "presentation", "script", "physics", "transform", "hierarchy", "identity"};
  require(teardownLog == expected,
          "registry.destroy tears down pools in deterministic reverse category order");
}

void testDeterministicPoolOrderAfterChurn() {
  SceneRegistry reg(SceneDimension::Dim3D);
  const std::vector<std::string> ids = {"delta", "alpha", "echo", "charlie",
                                        "bravo", "foxtrot"};
  for (const auto &id : ids) {
    const entt::entity e = reg.createEntity(id);
    reg.raw().emplace<schema::NativeGameTransform>(e);
    reg.raw().emplace<PhysicsState3D>(e);
  }

  // Trigger swap-and-pop churn by destroying middle entities and creating new ones.
  reg.markPendingDestroy(reg.findById("alpha"));
  reg.markPendingDestroy(reg.findById("echo"));
  reg.flushPendingDestroys();

  const entt::entity zed = reg.createEntity("zed");
  reg.raw().emplace<schema::NativeGameTransform>(zed);
  reg.raw().emplace<PhysicsState3D>(zed);
  const entt::entity aardvark = reg.createEntity("aardvark");
  reg.raw().emplace<schema::NativeGameTransform>(aardvark);
  reg.raw().emplace<PhysicsState3D>(aardvark);

  require(reg.poolsDirty(), "Pools marked dirty after churn");
  reg.syncPoolOrder();
  require(!reg.poolsDirty(), "syncPoolOrder clears dirty flag");

  const std::vector<std::string> expected = {
      "aardvark", "bravo", "charlie", "delta", "foxtrot", "zed"};

  std::vector<std::string> identityOrder;
  for (auto [entity, identity] : reg.raw().view<IdentityComponent>().each()) {
    (void)entity;
    identityOrder.push_back(identity.id);
  }
  require(identityOrder == expected,
          "IdentityComponent pool iterates in ascending id order");

  std::vector<std::string> physicsOrder;
  for (const entt::entity entity : reg.raw().view<PhysicsState3D>()) {
    physicsOrder.emplace_back(reg.idOf(entity));
  }
  require(physicsOrder == expected,
          "PhysicsState3D pool aligns to IdentityComponent order");

  std::vector<std::string> transformOrder;
  for (const entt::entity entity :
       reg.raw().view<schema::NativeGameTransform>()) {
    transformOrder.emplace_back(reg.idOf(entity));
  }
  require(transformOrder == expected,
          "NativeGameTransform pool aligns to IdentityComponent order");
}

void testExactHandleAndFreeListPreservationAcrossClone() {
  SceneRegistry src(SceneDimension::Dim3D);
  const entt::entity e0 = src.createEntity("e0");
  const entt::entity e1 = src.createEntity("e1");
  const entt::entity e2 = src.createEntity("e2");
  const entt::entity e3 = src.createEntity("e3");
  const entt::entity e4 = src.createEntity("e4");

  // Attach shared immutable authored ref + mutable transform on e2.
  auto sharedAuthored = std::make_shared<schema::NativeGameEntity>();
  sharedAuthored->id = "e2";
  sharedAuthored->name = "SharedBlob";
  src.raw().emplace<ImmutableAuthoredRef>(e2,
                                          ImmutableAuthoredRef{sharedAuthored, 7});
  schema::NativeGameTransform tr;
  tr.position = {1.0, 2.0, 3.0};
  src.raw().emplace<schema::NativeGameTransform>(e2, tr);

  // Create non-trivial free-list state with version bumps.
  src.markPendingDestroy(e1);
  src.markPendingDestroy(e3);
  src.flushPendingDestroys();
  const entt::entity e5 = src.createEntity("e5"); // recycles one slot
  src.markPendingDestroy(e0);
  src.flushPendingDestroys();
  (void)e4;
  (void)e5;

  SceneRegistry dst = src.cloneMutable();

  // Verify ImmutableAuthoredRef shares the exact same pointer (zero deep copy).
  const auto &srcRef = src.raw().get<ImmutableAuthoredRef>(e2);
  const auto &dstRef = dst.raw().get<ImmutableAuthoredRef>(e2);
  require(srcRef.as3D() != nullptr && srcRef.as3D() == dstRef.as3D(),
          "cloneMutable shares ImmutableAuthoredRef pointer without deep copy");
  require(sharedAuthored.use_count() == 3,
          "Shared authored refcount increments without cloning payload");

  // Verify mutable components are isolated copies.
  dst.raw().get<schema::NativeGameTransform>(e2).position[0] = 99.0;
  require(src.raw().get<schema::NativeGameTransform>(e2).position[0] == 1.0,
          "Mutating clone does not affect source registry");

  // Verify entity storage free list + versions match identically across subsequent allocations.
  for (int i = 0; i < 6; ++i) {
    const std::string id = "next_" + std::to_string(i);
    const entt::entity hSrc = src.createEntity(id);
    const entt::entity hDst = dst.createEntity(id);
    require(hSrc == hDst,
            "Subsequent createEntity handles and versions must match exactly after cloneMutable");
    require(entt::to_entity(hSrc) == entt::to_entity(hDst) &&
                entt::to_version(hSrc) == entt::to_version(hDst),
            "Entity index and version match bit-for-bit");
  }
}

void testComponentRegistry2DAndDescriptors() {
  SceneRegistry reg2d(SceneDimension::Dim2D);
  require(ComponentRegistry::registeredPoolCount(SceneDimension::Dim3D) > 0 &&
              ComponentRegistry::registeredPoolCount(SceneDimension::Dim2D) > 0,
          "Registered pool counts are positive");
  const auto *t2d = ComponentRegistry::findAuthoredDescriptor(
      "transform", SceneDimension::Dim2D);
  const auto *t3d = ComponentRegistry::findAuthoredDescriptor(
      "transform", SceneDimension::Dim3D);
  require(t2d != nullptr &&
              t2d->id == schema::components::AuthoredComponentId::Transform2D,
          "2D transform descriptor resolved");
  require(t3d != nullptr &&
              t3d->id == schema::components::AuthoredComponentId::Transform3D,
          "3D transform descriptor resolved");

  const entt::entity hero = reg2d.createEntity("hero2d");
  reg2d.raw().emplace<schema::NativeGame2dTransform>(hero);
  reg2d.raw().emplace<schema::NativeGame2dEntitySprite>(hero);
  reg2d.raw().emplace<ActiveClip2D>(hero, ActiveClip2D{"run", 4});

  require(ComponentRegistry::hasAuthoredComponent(
              reg2d.raw(), hero,
              schema::components::AuthoredComponentId::Sprite2D,
              SceneDimension::Dim2D),
          "hasAuthoredComponent detects Sprite2D");
  require(ComponentRegistry::removeAuthoredComponent(
              reg2d.raw(), hero,
              schema::components::AuthoredComponentId::Sprite2D,
              SceneDimension::Dim2D),
          "removeAuthoredComponent removes Sprite2D");
  require(!ComponentRegistry::hasAuthoredComponent(
              reg2d.raw(), hero,
              schema::components::AuthoredComponentId::Sprite2D,
              SceneDimension::Dim2D),
          "Sprite2D removed cleanly");

  SceneRegistry cloned2d = reg2d.cloneMutable();
  require(cloned2d.raw().get<ActiveClip2D>(hero).clip == "run" &&
              cloned2d.raw().get<ActiveClip2D>(hero).animationTick == 4,
          "2D ActiveClip2D preserved across cloneMutable");
}

void testTenThousandEntityCloneBenchmark() {
  constexpr std::size_t kEntityCount = 10000;
  SceneRegistry reg(SceneDimension::Dim3D);

  auto sharedTemplate = std::make_shared<schema::NativeGameEntity>();
  sharedTemplate->id = "template";
  sharedTemplate->props["heavy"] = schema::OpaqueJson{"{\"payload\":[1,2,3,4]}"};

  for (std::size_t i = 0; i < kEntityCount; ++i) {
    const entt::entity e = reg.createEntity("e" + std::to_string(i));
    reg.raw().emplace<AuthoredOrderComponent>(e, AuthoredOrderComponent{i});
    reg.raw().emplace<ImmutableAuthoredRef>(
        e, ImmutableAuthoredRef{sharedTemplate, i});
    reg.raw().emplace<LifecycleMetaComponent>(e, LifecycleMetaComponent{0, i});
    schema::NativeGameTransform tr;
    tr.position = {static_cast<double>(i), 0.0, 0.0};
    reg.raw().emplace<schema::NativeGameTransform>(e, tr);
    reg.raw().emplace<WorldTransform3D>(e, WorldTransform3D{tr});
    reg.raw().emplace<PhysicsState3D>(e, PhysicsState3D{Vec3{0.0, 0.0, 0.0}, true});
    reg.raw().emplace<schema::NativeGameGameplay>(e);
  }
  reg.syncPoolOrder();

  // Warmup once, then measure median of 5 runs.
  {
    auto warmup = reg.cloneMutable();
    require(warmup.liveCount() == kEntityCount, "Warmup clone count matches");
  }

  std::vector<double> samplesMs;
  samplesMs.reserve(5);
  for (int run = 0; run < 5; ++run) {
    const auto start = std::chrono::steady_clock::now();
    SceneRegistry cloned = reg.cloneMutable();
    const auto end = std::chrono::steady_clock::now();
    const double ms =
        std::chrono::duration<double, std::milli>(end - start).count();
    samplesMs.push_back(ms);
    require(cloned.liveCount() == kEntityCount, "Cloned entity count matches");
  }
  std::sort(samplesMs.begin(), samplesMs.end());
  const double medianMs = samplesMs[samplesMs.size() / 2];
  std::cout << "10,000-entity SceneRegistry::cloneMutable() median: "
            << std::fixed << std::setprecision(3) << medianMs << " ms\n";
#if defined(__SANITIZE_ADDRESS__)
  constexpr double kCloneBudgetMs = 150.0;
#elif defined(__has_feature)
#if __has_feature(address_sanitizer)
  constexpr double kCloneBudgetMs = 150.0;
#elif !defined(NDEBUG)
  // Unoptimized Debug builds (-O0) run ~5-10x slower than Release on CI runners.
  constexpr double kCloneBudgetMs = 150.0;
#else
  constexpr double kCloneBudgetMs = 10.0;
#endif
#elif !defined(NDEBUG)
  // Unoptimized Debug builds (-O0) run ~5-10x slower than Release on CI runners.
  constexpr double kCloneBudgetMs = 150.0;
#else
  constexpr double kCloneBudgetMs = 10.0;
#endif
  require(medianMs < kCloneBudgetMs,
          "10,000-entity cloneMutable() exceeded latency budget");
}

} // namespace

int main() {
  try {
    testCreateFindAndDuplicateRejection();
    testHierarchyAndCycles();
    testDeepCascadeDestroyIterativeAndOrder();
    testSixteenRoundCascadeCap();
    testDeterministicTeardownOrder();
    testDeterministicPoolOrderAfterChurn();
    testExactHandleAndFreeListPreservationAcrossClone();
    testComponentRegistry2DAndDescriptors();
    testTenThousandEntityCloneBenchmark();
    std::cout << "SceneRegistry tests passed\n";
    return 0;
  } catch (const std::exception &err) {
    std::cerr << "SceneRegistryTest failed: " << err.what() << '\n';
    return 1;
  }
}
