#include "player/BlacksiteCup.h"
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <iostream>
#include <numbers>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

using namespace nodetool::game;

namespace {
void require(bool valid, const char *reason) {
  if (!valid) {
    throw std::runtime_error(reason);
  }
}

net::ReplicatedProp number(std::string key, double value) {
  net::ReplicatedProp p;
  p.key = std::move(key);
  p.kind = net::ReplicatedPropKind::Number;
  p.numberValue = value;
  return p;
}

void setProp(multiplayer::PresentationEntity &entity, std::string_view key, double value) {
  for (auto &prop : entity.props) {
    if (prop.key == key) {
      prop.numberValue = value;
      return;
    }
  }
  entity.props.push_back(number(std::string(key), value));
}

schema::NativeGame3dDocument makeHudDoc() {
  schema::NativeGame3dDocument doc;
  auto &ui = doc.ui.emplace();
  for (const char *panelId : {"damage", "confirm"}) {
    schema::NativeGameUiTreeNodesItemPanel panel;
    panel.kind = "panel";
    panel.id = panelId;
    panel.visible = true;
    ui.nodes.emplace_back(std::move(panel));
  }
  return doc;
}

multiplayer::PresentationView makeView(std::string controlledEntityId, double phase) {
  multiplayer::PresentationView view;
  view.controlledEntityId = std::move(controlledEntityId);
  auto &match = view.entities.emplace_back();
  match.entityId = "match";
  match.props = {number("phase", phase)};
  for (int i = 1; i <= 6; ++i) {
    auto &actor = view.entities.emplace_back();
    actor.entityId = "player_" + std::to_string(i);
    actor.props = {number("hp", 100), number("rank", i)};
  }
  return view;
}

schema::NativeFrame3D presentFrame(player::BlacksiteCup &cup,
                                   const multiplayer::PresentationView &view,
                                   std::int64_t tick) {
  schema::NativeFrame frame = schema::NativeFrame3D{};
  auto &scene = std::get<schema::NativeFrame3D>(frame);
  scene.tick = tick;
  schema::NativeGameFixedCamera camera;
  camera.position = {0, 1.52, 7};
  camera.target = {0, 1.52, 6};
  scene.camera = camera;
  scene.entities.emplace_back().id = "weapon";
  cup.present(frame, view);
  return std::get<schema::NativeFrame3D>(std::move(frame));
}

std::vector<std::string> audioIds(const schema::NativeFrame3D &frame, std::string_view asset) {
  std::vector<std::string> ids;
  for (const auto &event : frame.presentationEvents) {
    if (const auto *audio = std::get_if<schema::NativePresentationEventOption1>(&event)) {
      if (audio->presentationType == "audio" && audio->assetId == asset) {
        require(!audio->id.empty() && audio->id.size() <= 128, "Invalid audio event id");
        ids.push_back(audio->id);
      }
    }
  }
  return ids;
}

bool panelVisible(const schema::NativeFrame3D &frame, std::string_view id) {
  if (!frame.ui.has_value()) {
    throw std::runtime_error("Missing UI frame");
  }
  for (const auto &node : frame.ui->nodes) {
    if (const auto *panel = std::get_if<schema::NativeGameUiTreeNodesItemPanel>(&node)) {
      if (panel->id == id) {
        if (!panel->visible.has_value()) {
          throw std::runtime_error("Panel visibility was not set");
        }
        return *panel->visible;
      }
    }
  }
  throw std::runtime_error("Missing panel " + std::string(id));
}
} // namespace

int main() {
  try {
    multiplayer::ClientPredictorConfig predictor;
    player::BlacksiteCup cup({}, predictor);
    multiplayer::PresentationView view;
    view.controlledEntityId = "player_1";
    auto &match = view.entities.emplace_back();
    match.entityId = "match";
    match.props = {number("phase", 2)};
    for (int i = 1; i <= 6; ++i) {
      auto &actor = view.entities.emplace_back();
      actor.entityId = "player_" + std::to_string(i);
      actor.props = {number("hp", 100), number("rank", i)};
    }
    auto capture = [&](int tick = 0) {
      schema::NativeFrame frame = schema::NativeFrame3D{};
      auto &scene = std::get<schema::NativeFrame3D>(frame);
      scene.tick = tick;
      schema::NativeGameFixedCamera camera;
      camera.position = {0, 1.52, 7};
      camera.target = {0, 1.52, 6};
      scene.camera = camera;
      scene.entities.emplace_back().id = "weapon";
      cup.present(frame, view);
      return std::get<schema::NativeFrame3D>(std::move(frame));
    };

    auto &runner = view.entities[2];
    runner.linearVelocity = {0, 0, -6};
    const auto first = capture();
    require(!first.worldTransforms.contains("player_1-helmet"), "Local avatar blocked the camera");
    require(first.worldTransforms.contains("player_2-visor"), "Missing remote character");
    runner.position[2] = -0.3f;
    const auto second = capture();
    require(first.worldTransforms.at("player_2-thigh-l").rotation !=
                second.worldTransforms.at("player_2-thigh-l").rotation,
            "The remote runner slid without taking a step");
    require(view.entities.size() == 7, "Presentation changed simulation entities");

    std::array<float, 3> forward{0, 0, -1};
    cup.input(forward, std::numbers::pi / 2, false);
    require(forward[0] > 0.99f && std::abs(forward[2]) < 0.01f, "Movement ignored camera yaw");
    require(first.particles.empty(), "Spurious flash before a shot");
    auto has = [](const auto &frame, std::string_view entity, std::string_view effect) {
      for (const auto &particle : frame.particles) {
        if (particle.entityId == entity && particle.emitterId == effect && particle.opacity > 0) {
          return true;
        }
      }
      return false;
    };
    for (int i : {1, 2}) {
      auto &props = view.entities[i].props;
      props.insert(props.end(), {number("shot", 100), number("endX", 3), number("endY", 1),
                                 number("endZ", -10), number("impact", 1)});
    }
    const auto shot = capture(105);
    const auto shotIds = audioIds(shot, "shot");
    require(shotIds.size() == 2 && shotIds[0] != shotIds[1],
            "Simultaneous shots did not emit distinct audio event IDs");
    for (auto id : {"player_1", "player_2"}) {
      require(has(shot, id, "muzzle"), "Missing flash on delayed snapshot");
      require(has(shot, id, "tracer"), "Missing tracer");
      require(has(shot, id, "impact"), "No impact sparks");
    }
    require(!has(capture(113), "player_1", "muzzle"), "Stale shot replayed");
    runner.props[0].numberValue = 0;
    require(has(capture(114), "player_2", "explosion"), "Elimination did not explode");
    require(has(capture(126), "player_2", "explosion"), "Explosion vanished too soon");
    require(capture(160).particles.empty(), "Effects did not expire");
    view.entities[1].props[0].numberValue = 0;
    require(!capture(161).worldTransforms.contains("player_2-helmet"),
            "Dead player stayed visible");
    cup.input(forward, 0, false);
    require(forward[0] == 0 && forward[2] == 0, "Local prediction moved during respawn");

    // F1: distinct audio event IDs when multiple fighters shoot or die in the same snapshot,
    // including when the local player is in a later slot.
    {
      multiplayer::ClientPredictorConfig f1Predictor;
      player::BlacksiteCup f1Cup({}, f1Predictor);
      auto f1View = makeView("player_2", 2);
      (void)presentFrame(f1Cup, f1View, 100);

      for (const std::size_t idx : {std::size_t{1}, std::size_t{2}}) {
        setProp(f1View.entities[idx], "shot", 102);
        setProp(f1View.entities[idx], "endX", 3);
        setProp(f1View.entities[idx], "endY", 1);
        setProp(f1View.entities[idx], "endZ", -10);
        setProp(f1View.entities[idx], "impact", 1);
      }
      const auto dualShot = presentFrame(f1Cup, f1View, 103);
      const auto dualShotIds = audioIds(dualShot, "shot");
      require(dualShotIds.size() == 2 && dualShotIds[0] != dualShotIds[1],
              "Simultaneous shots with local player in later slot collided on audio event ID");

      setProp(f1View.entities[3], "hp", 0);
      setProp(f1View.entities[4], "hp", 0);
      const auto dualElim = presentFrame(f1Cup, f1View, 106);
      const auto dualElimIds = audioIds(dualElim, "destroyed");
      require(dualElimIds.size() == 2 && dualElimIds[0] != dualElimIds[1],
              "Simultaneous eliminations did not emit distinct destroyed audio event IDs");
    }

    // F3: first present() on mid-round or podium join must not emit spurious audio, damage flash,
    // or hit-confirm, while subsequent real transitions still emit expected events.
    {
      const auto hudDoc = makeHudDoc();
      multiplayer::ClientPredictorConfig midPredictor;
      player::BlacksiteCup midCup(hudDoc, midPredictor);
      auto midView = makeView("player_2", 2);
      setProp(midView.entities[2], "hp", 50);
      setProp(midView.entities[2], "reload", 40);
      setProp(midView.entities[2], "hit", 500);
      setProp(midView.entities[2], "shot", 500);

      const auto joinFrame = presentFrame(midCup, midView, 502);
      require(joinFrame.presentationEvents.empty(),
              "Mid-round first present emitted spurious audio events");
      require(!panelVisible(joinFrame, "damage"),
              "Mid-round first present showed spurious damage flash");
      require(!panelVisible(joinFrame, "confirm"),
              "Mid-round first present showed spurious hit-confirm");

      setProp(midView.entities[2], "hp", 25);
      const auto hurtFrame = presentFrame(midCup, midView, 505);
      require(audioIds(hurtFrame, "hurt").size() == 1, "Real hp drop did not emit hurt audio");
      require(panelVisible(hurtFrame, "damage"), "Real hp drop did not show damage flash");

      setProp(midView.entities[2], "reload", 72);
      const auto reloadFrame = presentFrame(midCup, midView, 508);
      require(audioIds(reloadFrame, "reload").size() == 1,
              "Real reload rise did not emit reload audio");

      setProp(midView.entities[2], "hit", 511);
      const auto hitFrame = presentFrame(midCup, midView, 511);
      require(audioIds(hitFrame, "hit").size() == 1, "Real hit rise did not emit hit audio");
      require(panelVisible(hitFrame, "confirm"), "Real hit did not show hit-confirm");

      setProp(midView.entities[0], "phase", 4);
      const auto victoryFrame = presentFrame(midCup, midView, 514);
      require(audioIds(victoryFrame, "victory").size() == 1,
              "Entering podium phase did not emit victory audio");

      const auto repeatPodium = presentFrame(midCup, midView, 517);
      require(audioIds(repeatPodium, "victory").empty(),
              "Staying in podium phase re-emitted victory audio");
    }
    {
      const auto hudDoc = makeHudDoc();
      multiplayer::ClientPredictorConfig podiumPredictor;
      player::BlacksiteCup podiumCup(hudDoc, podiumPredictor);
      auto podiumView = makeView("player_1", 4);

      const auto joinPodium = presentFrame(podiumCup, podiumView, 900);
      require(joinPodium.presentationEvents.empty(),
              "Podium first present emitted spurious victory audio");
      const auto stayPodium = presentFrame(podiumCup, podiumView, 903);
      require(stayPodium.presentationEvents.empty(),
              "Repeated podium frame emitted spurious victory audio");

      setProp(podiumView.entities[0], "phase", 2);
      (void)presentFrame(podiumCup, podiumView, 906);
      setProp(podiumView.entities[0], "phase", 4);
      const auto nextVictory = presentFrame(podiumCup, podiumView, 909);
      require(audioIds(nextVictory, "victory").size() == 1,
              "Real transition to podium after rematch did not emit victory audio");
    }
    return 0;
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
