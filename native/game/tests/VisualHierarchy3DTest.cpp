#include "boundary/RuntimeJsonCodec.h"
#include "core/Error.h"
#include "core/VisualHierarchy3D.h"
#include <chrono>
#include <cmath>
#include <iostream>
#include <limits>
#include <variant>
#include <vector>
using namespace nodetool::game;
namespace {
using Json = nlohmann::json;
void require(bool value, const char *message) { if (!value) { throw std::runtime_error(message); } }
void near(double actual, double expected) { require(std::abs(actual - expected) < 1e-8, "World pose coordinate mismatch"); }
Json entity(const std::string &id, Json position = {0, 0, 0}) { return {{"id", id}, {"transform", {{"position", position}, {"rotation", {0, 0, 0, 1}}, {"scale", {1, 1, 1}}}}}; }
struct JsonVisualHierarchyResult {
  Json entities;
  Json worldTransforms;
  Json camera;
};
JsonVisualHierarchyResult resolveFromJson(const Json &entities,
                                          const Json &fallbackCamera,
                                          std::string_view activeCameraId = {}) {
  std::vector<RuntimeEntity3D> typedEntities;
  typedEntities.reserve(entities.size());
  for (const auto &item : entities) {
    typedEntities.push_back(boundary::runtimeEntity3DFromJson(item));
  }
  const auto typedFallback = schema::fromJson_NativeGameFixedCamera(fallbackCamera);
  const auto typed = resolveVisualHierarchy3DTyped(typedEntities, typedFallback, activeCameraId);
  JsonVisualHierarchyResult out{entities, Json::object(), schema::toJson(typed.camera)};
  for (std::size_t i = 0; i < typed.entities.size(); ++i) {
    const auto &item = typed.entities[i];
    const auto resolvedTransform = schema::toJson(item.authored.transform);
    out.worldTransforms[item.authored.id] = resolvedTransform;
    out.entities[i]["transform"] = resolvedTransform;
    out.entities[i].erase("parentId");
    out.entities[i].erase("visualOverride");
    if (out.entities[i].contains("visual") && out.entities[i]["visual"].is_object()) {
      out.entities[i]["visual"].erase("cameraRelative");
    }
  }
  return out;
}
RuntimeEntity3D typedEntity(const std::string &id, Vec3 position = {0.0, 0.0, 0.0}) {
  RuntimeEntity3D item;
  item.authored.id = id;
  item.authored.transform.position = position;
  item.authored.transform.rotation = {0.0, 0.0, 0.0, 1.0};
  item.authored.transform.scale = {1.0, 1.0, 1.0};
  return item;
}
template<typename Callback> void rejects(Callback callback) {
  bool failed = false;
  try { callback(); } catch (const Error &) { failed = true; }
  require(failed, "Invalid hierarchy was admitted");
}

void runTypedTests() {
  const double h = std::sqrt(0.5);
  schema::NativeGameFixedCamera defaultCamera;

  // Parent/child/leaf composition and non-mutation of input
  auto root = typedEntity("root", {10.0, 20.0, 30.0});
  root.authored.transform.rotation = {0.0, h, 0.0, h};
  root.authored.transform.scale = {2.0, 3.0, 4.0};
  auto child = typedEntity("child", {1.0, 2.0, 3.0});
  child.authored.parentId = "root";
  child.authored.transform.scale = {0.5, 1.0, 2.0};
  auto leaf = typedEntity("leaf", {1.0, 0.0, 0.0});
  leaf.authored.parentId = "child";

  std::vector<RuntimeEntity3D> entities{leaf, child, root};
  const auto original = entities;
  const auto resolved = resolveVisualHierarchy3DTyped(entities, defaultCamera);
  require(entities == original, "Typed world resolution mutated local simulation entities");
  near(resolved.worldTransforms.at("child").position[0], 22.0);
  near(resolved.worldTransforms.at("child").position[1], 26.0);
  near(resolved.worldTransforms.at("child").position[2], 28.0);
  near(resolved.worldTransforms.at("leaf").position[2], 27.0);
  require(!resolved.entities[0].authored.parentId.has_value(), "Typed baked entities retained parentId");
  require(!resolved.entities[1].authored.parentId.has_value(), "Typed baked child retained parentId");

  // Non-uniform parent scaling shear checks
  auto scaledParent = typedEntity("scaled");
  scaledParent.authored.transform.scale = {2.0, 1.0, 1.0};
  auto rotatedChild = typedEntity("rotated");
  rotatedChild.authored.parentId = "scaled";
  rotatedChild.authored.transform.rotation = {0.0, h, 0.0, h};
  rejects([&] {
    std::vector<RuntimeEntity3D> pair{scaledParent, rotatedChild};
    resolveVisualHierarchy3DTyped(pair, defaultCamera);
  });
  rotatedChild.authored.transform.rotation = {h, 0.0, 0.0, h};
  {
    std::vector<RuntimeEntity3D> pair{scaledParent, rotatedChild};
    require(resolveVisualHierarchy3DTyped(pair, defaultCamera).entities.size() == 2,
            "Typed rotation within equally scaled axes was rejected");
  }
  rotatedChild.authored.transform.rotation = {0.0, 0.0, 0.0, 1.0};
  rotatedChild.visualOverride = schema::NativeGame3dVisualOverride{{0.0, h, 0.0, h}};
  rejects([&] {
    std::vector<RuntimeEntity3D> pair{scaledParent, rotatedChild};
    resolveVisualHierarchy3DTyped(pair, defaultCamera);
  });

  // Active camera entity + local visualOverride + child muzzle
  auto player = typedEntity("player", {2.0, 3.0, 4.0});
  auto camera = typedEntity("camera", {0.0, 0.65, 0.0});
  camera.authored.parentId = "player";
  schema::NativeGameCamera3D cameraDef;
  cameraDef.projection.kind = "perspective";
  cameraDef.projection.fov = 78.0;
  cameraDef.projection.near = 0.03;
  cameraDef.projection.far = 160.0;
  cameraDef.behavior.kind = "fixed";
  camera.authored.camera3d = cameraDef;
  camera.visualOverride = schema::NativeGame3dVisualOverride{{0.0, 0.0, h, h}};
  auto muzzle = typedEntity("muzzle", {0.3, -0.2, -1.0});
  muzzle.authored.parentId = "camera";

  {
    std::vector<RuntimeEntity3D> sceneEntities{muzzle, camera, player};
    const auto scene = resolveVisualHierarchy3DTyped(sceneEntities, defaultCamera, "camera");
    near(scene.camera.position[0], 2.0);
    near(scene.camera.position[1], 3.65);
    require(scene.camera.up.has_value(), "Typed active camera missing up vector");
    near((*scene.camera.up)[0], -1.0);
    near((*scene.camera.up)[1], 0.0);
    near(scene.camera.fov, 78.0);
    require(scene.camera.near.has_value() && scene.camera.far.has_value(), "Typed active camera missing clip planes");
    near(*scene.camera.near, 0.03);
    near(*scene.camera.far, 160.0);
    near(scene.worldTransforms.at("muzzle").position[0], 2.2);
    near(scene.worldTransforms.at("muzzle").position[1], 3.95);
    require(!scene.entities[1].visualOverride.has_value(), "Typed resolved camera retained visualOverride");
  }

  // Camera-relative visual model and child branch
  auto rifle = typedEntity("rifle", {0.0, -1.0, -2.0});
  schema::NativeGameVisualModel rifleModel;
  rifleModel.kind = "model";
  rifleModel.assetId = "rifle";
  rifleModel.cameraRelative = true;
  rifleModel.castShadow = true;
  rifleModel.receiveShadow = false;
  rifle.authored.visual = rifleModel;
  auto flash = typedEntity("flash", {1.0, 0.0, 0.0});
  flash.authored.parentId = "rifle";

  {
    std::vector<RuntimeEntity3D> relEntities{rifle, flash, camera, player};
    const auto relative = resolveVisualHierarchy3DTyped(relEntities, defaultCamera, "camera");
    near(relative.worldTransforms.at("rifle").position[0], 3.0);
    near(relative.worldTransforms.at("rifle").position[1], 3.65);
    near(relative.worldTransforms.at("flash").position[0], 3.0);
    near(relative.worldTransforms.at("flash").position[1], 4.65);
    const auto *resolvedModel = std::get_if<schema::NativeGameVisualModel>(&*relative.entities[0].authored.visual);
    require(resolvedModel != nullptr && !resolvedModel->cameraRelative.has_value() &&
                resolvedModel->castShadow == true && resolvedModel->receiveShadow == false,
            "Typed camera-relative flag was retained or model flags stripped");
  }

  // Fixed fallback camera with camera-relative model
  {
    schema::NativeGameFixedCamera fixedCamera;
    fixedCamera.position = {0.0, 0.0, 0.0};
    fixedCamera.target = {-1.0, 0.0, 0.0};
    std::vector<RuntimeEntity3D> rifleOnly{rifle};
    const auto fixed = resolveVisualHierarchy3DTyped(rifleOnly, fixedCamera);
    near(fixed.worldTransforms.at("rifle").position[0], -2.0);
    near(fixed.worldTransforms.at("rifle").position[1], -1.0);
  }

  // Cycle rejection
  {
    auto cycle = entities;
    cycle[2].authored.parentId = "leaf";
    rejects([&] { resolveVisualHierarchy3DTyped(cycle, defaultCamera); });
  }

  // Missing parent rejection
  {
    auto missing = entities;
    missing[0].authored.parentId = "missing";
    rejects([&] { resolveVisualHierarchy3DTyped(missing, defaultCamera); });
  }

  // Duplicate ID rejection
  {
    std::vector<RuntimeEntity3D> dup{typedEntity("dup"), typedEntity("dup")};
    rejects([&] { resolveVisualHierarchy3DTyped(dup, defaultCamera); });
  }

  // Non-finite transform rejection
  {
    auto bad = typedEntity("bad", {std::numeric_limits<double>::quiet_NaN(), 0.0, 0.0});
    std::vector<RuntimeEntity3D> list{bad};
    rejects([&] { resolveVisualHierarchy3DTyped(list, defaultCamera); });
  }

  // Active camera validation errors
  rejects([&] { resolveVisualHierarchy3DTyped(entities, defaultCamera, "root"); });
  {
    auto nestedCamera = camera;
    nestedCamera.authored.parentId = "rifle";
    std::vector<RuntimeEntity3D> list{rifle, nestedCamera};
    rejects([&] { resolveVisualHierarchy3DTyped(list, defaultCamera, "camera"); });
  }
  {
    auto orthoCamera = camera;
    orthoCamera.authored.parentId.reset();
    orthoCamera.authored.camera3d->projection.kind = "orthographic";
    std::vector<RuntimeEntity3D> list{orthoCamera};
    rejects([&] { resolveVisualHierarchy3DTyped(list, defaultCamera, "camera"); });
  }

  // Physics constraints in camera-relative branches and visualOverride
  {
    auto physical = flash;
    physical.authored.body = schema::NativeGameBody{};
    std::vector<RuntimeEntity3D> list{rifle, physical};
    rejects([&] { resolveVisualHierarchy3DTyped(list, defaultCamera); });
  }
  {
    auto overridePhysics = player;
    overridePhysics.authored.character = schema::NativeGameCharacter{};
    overridePhysics.visualOverride = schema::NativeGame3dVisualOverride{{0.0, 0.0, 0.0, 1.0}};
    std::vector<RuntimeEntity3D> list{overridePhysics};
    rejects([&] { resolveVisualHierarchy3DTyped(list, defaultCamera); });
  }
}
}
int main() {
  try {
    runTypedTests();
    const double h = std::sqrt(.5);
    auto root = entity("root", {10, 20, 30});
    root["transform"]["rotation"] = {0, h, 0, h}; root["transform"]["scale"] = {2, 3, 4};
    auto child = entity("child", {1, 2, 3}); child["parentId"] = "root"; child["transform"]["scale"] = {.5, 1, 2};
    auto leaf = entity("leaf", {1, 0, 0}); leaf["parentId"] = "child";
    auto entities = Json::array({leaf, child, root});
    const auto original = entities;
    const auto resolved = resolveFromJson(entities, Json::object());
    require(entities == original, "World resolution mutated local simulation entities");
    near(resolved.worldTransforms["child"]["position"][0], 22);
    near(resolved.worldTransforms["child"]["position"][1], 26);
    near(resolved.worldTransforms["child"]["position"][2], 28);
    near(resolved.worldTransforms["leaf"]["position"][2], 27);
    require(!resolved.entities[0].contains("parentId"), "Baked entities retained parent transforms");
    auto scaledParent = entity("scaled"); scaledParent["transform"]["scale"] = {2, 1, 1};
    auto rotatedChild = entity("rotated"); rotatedChild["parentId"] = "scaled";
    rotatedChild["transform"]["rotation"] = {0, std::sin(std::acos(-1.) / 8), 0, std::cos(std::acos(-1.) / 8)};
    rejects([&] { resolveFromJson(Json::array({scaledParent, rotatedChild}), Json::object()); });
    rotatedChild["transform"]["rotation"] = {0, h, 0, h};
    rejects([&] { resolveFromJson(Json::array({scaledParent, rotatedChild}), Json::object()); });
    rotatedChild["transform"]["rotation"] = {h, 0, 0, h};
    require(resolveFromJson(Json::array({scaledParent, rotatedChild}), Json::object()).entities.size() == 2, "Rotation within equally scaled axes was rejected");
    scaledParent["transform"]["scale"] = {2, 2, 2}; rotatedChild["transform"]["rotation"] = {0, h, 0, h};
    require(resolveFromJson(Json::array({scaledParent, rotatedChild}), Json::object()).entities.size() == 2, "Uniform parent rotation was rejected");
    scaledParent["transform"]["scale"] = {2, 1, 1}; rotatedChild["transform"]["rotation"] = {0, 0, 0, 1}; rotatedChild["visualOverride"] = {{"rotation", {0, h, 0, h}}};
    rejects([&] { resolveFromJson(Json::array({scaledParent, rotatedChild}), Json::object()); });
    auto player = entity("player", {2, 3, 4});
    auto camera = entity("camera", {0, .65, 0}); camera["parentId"] = "player";
    camera["camera3d"] = {{"projection", {{"kind", "perspective"}, {"fov", 78}, {"near", .03}, {"far", 160}}}, {"behavior", {{"kind", "fixed"}}}};
    camera["visualOverride"] = {{"rotation", {0, 0, h, h}}};
    auto muzzle = entity("muzzle", {.3, -.2, -1}); muzzle["parentId"] = "camera";
    auto scene = resolveFromJson(Json::array({muzzle, camera, player}), Json::object(), "camera");
    near(scene.camera["position"][0], 2); near(scene.camera["position"][1], 3.65);
    near(scene.camera["up"][0], -1); near(scene.camera["up"][1], 0);
    near(scene.worldTransforms["muzzle"]["position"][0], 2.2);
    near(scene.worldTransforms["muzzle"]["position"][1], 3.95);
    require(!scene.entities[1].contains("visualOverride"), "Resolved camera retained local override");
    near(scene.camera["near"], .03); near(scene.camera["far"], 160);
    auto rifle = entity("rifle", {0, -1, -2}); rifle["visual"] = {{"kind", "model"}, {"assetId", "rifle"}, {"cameraRelative", true}, {"animation", 2}, {"animationTime", 1.5}, {"animationLoop", true}}; rifle["customTag"] = "preserved";
    auto flash = entity("flash", {1, 0, 0}); flash["parentId"] = "rifle";
    const auto relative = resolveFromJson(Json::array({rifle, flash, camera, player}), Json::object(), "camera");
    near(relative.worldTransforms["rifle"]["position"][0], 3);
    near(relative.worldTransforms["rifle"]["position"][1], 3.65);
    near(relative.worldTransforms["flash"]["position"][0], 3);
    near(relative.worldTransforms["flash"]["position"][1], 4.65);
    require(!relative.entities[0]["visual"].contains("cameraRelative"), "Camera-relative flag was applied twice");
    require(relative.entities[0]["visual"]["animation"] == 2 && relative.entities[0]["visual"]["animationLoop"] == true, "Extra visual fields were stripped");
    near(relative.entities[0]["visual"]["animationTime"], 1.5);
    require(relative.entities[0]["customTag"] == "preserved", "Extra entity fields were stripped");
    auto fixed = resolveFromJson(Json::array({rifle}), {{"position", {0, 0, 0}}, {"target", {-1, 0, 0}}});
    near(fixed.worldTransforms["rifle"]["position"][0], -2);
    near(fixed.worldTransforms["rifle"]["position"][1], -1);
    auto cycle = entities; cycle[2]["parentId"] = "leaf";
    rejects([&] { resolveFromJson(cycle, Json::object()); });
    auto missing = entities; missing[0]["parentId"] = "missing";
    rejects([&] { resolveFromJson(missing, Json::object()); });
    rejects([&] { resolveFromJson(entities, Json::object(), "root"); });
    auto nestedCamera = camera; nestedCamera["parentId"] = "rifle";
    rejects([&] { resolveFromJson(Json::array({rifle, nestedCamera}), Json::object(), "camera"); });
    auto physical = flash; physical["body"] = {{"type", "static"}};
    rejects([&] { resolveFromJson(Json::array({rifle, physical}), Json::object()); });
    auto overridePhysics = player; overridePhysics["character"] = Json::object(); overridePhysics["visualOverride"] = {{"rotation", {0, 0, 0, 1}}};
    rejects([&] { resolveFromJson(Json::array({overridePhysics}), Json::object()); });
    std::vector<RuntimeEntity3D> chain;
    chain.reserve(20000);
    for (std::size_t i = 0; i < 20000; ++i) {
      auto item = typedEntity("node-" + std::to_string(i), {1.0, 0.0, 0.0});
      if (i != 0) { item.authored.parentId = "node-" + std::to_string(i - 1); }
      chain.push_back(std::move(item));
    }
    const auto start = std::chrono::steady_clock::now();
    const auto large = resolveVisualHierarchy3DTyped(chain, schema::NativeGameFixedCamera{});
    near(large.worldTransforms.at("node-19999").position[0], 20000.0);
    require(large.entities.size() == chain.size(), "Large hierarchy was not fully inspected");
    std::cout << "Visual hierarchy, active camera roll, local overrides, relative children and 20000-node chain passed in "
      << std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count() << " ms\n";
  } catch (const std::exception &error) { std::cerr << error.what() << '\n'; return 1; }
}
