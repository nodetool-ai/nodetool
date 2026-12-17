#include "player/BlacksiteCup.h"
#include <QQuaternion>
#include <QVector3D>
#include <algorithm>
#include <cmath>
#include <numbers>

namespace nodetool::game::player {
namespace {
using Entity = multiplayer::PresentationEntity;
using Frame = schema::NativeFrame3D;
using Shape = schema::NativeGameVisualPrimitiveShape;
using Color = std::array<double, 4>;
constexpr std::array<Color, 6> colors{{{0.1, 0.94, 1, 1},
                                       {1, 0.24, 0.12, 1},
                                       {1, 0.73, 0.05, 1},
                                       {0.65, 0.36, 1, 1},
                                       {0.46, 1, 0.18, 1},
                                       {1, 0.19, 0.62, 1}}};
constexpr Color graphite{0.12, 0.17, 0.21, 1};
constexpr Color steel{0.39, 0.48, 0.54, 1};
constexpr Color glow{0.65, 1, 1, 1};
constexpr float degrees = 180.0f / std::numbers::pi_v<float>;

double prop(const Entity &e, std::string_view key) {
  for (const auto &p : e.props) {
    if (p.key == key) {
      return p.numberValue;
    }
  }
  return 0;
}

int stat(const Entity &e, std::string_view key) {
  return static_cast<int>(std::clamp(prop(e, key), 0.0, 2147483647.0));
}

void sound(Frame &frame, const std::string &asset, float volume) {
  schema::NativePresentationEventOption1 audio;
  audio.presentationType = "audio";
  audio.kind = "play";
  audio.assetId = asset;
  audio.id = asset + "-" + std::to_string(frame.tick) + "-" +
             std::to_string(frame.presentationEvents.size());
  audio.tick = frame.tick;
  audio.generation = frame.generation;
  audio.bus = "sfx";
  audio.volume = volume;
  frame.presentationEvents.emplace_back(std::move(audio));
}

using RGB = std::array<double, 3>;
constexpr RGB whiteHot{1, 0.96, 0.72};
constexpr RGB gold{1, 0.57, 0.08};
constexpr RGB plasma{0.12, 0.87, 1};

QVector3D point(const RGB &v) { return QVector3D(v[0], v[1], v[2]); }

// The renderer expands a stretched particle along its view-plane velocity.
void spark(Frame &frame, const Entity &actor, const char *effect, QVector3D position, RGB color,
           float size, float opacity, QVector3D stretch = {}) {
  if (opacity <= 0 || size <= 0) {
    return;
  }
  auto &sample = frame.particles.emplace_back();
  sample.entityId = actor.entityId;
  sample.emitterId = effect;
  sample.position = {position.x(), position.y(), position.z()};
  sample.color = color;
  sample.opacity = opacity;
  sample.size = size;
  sample.lifetime = 1;
  sample.blend = schema::NativeGameParticleSampleBlend::Additive;
  sample.unlit = true;
  if (stretch.isNull()) {
    sample.render.emplace<schema::NativeGameParticleRenderBillboard>().kind = "billboard";
  } else {
    auto &render = sample.render.emplace<schema::NativeGameParticleRenderStretched>();
    render.kind = "stretched";
    render.length = stretch.length() / size;
    render.speedScale = 0;
    sample.velocity = {stretch.x(), stretch.y(), stretch.z()};
  }
}

// Project short sections onto the particle plane. A single billboard would
// flatten a long tracer against the camera and overshoot its impact point.
void tracer(Frame &frame, const Entity &actor, QVector3D start, QVector3D end,
            const schema::NativeGameFixedCamera &camera, float fade, bool local) {
  const auto eye = point(camera.position);
  const auto forward = (point(camera.target) - eye).normalized();
  auto depth = [&](QVector3D p) { return QVector3D::dotProduct(p - eye, forward); };
  constexpr int pieces = 12;
  for (int i = 0; i < pieces; ++i) {
    const auto a = start + (end - start) * (float(i) / pieces);
    const auto b = start + (end - start) * (float(i + 1) / pieces);
    const float za = depth(a), zb = depth(b);
    if (std::min(za, zb) <= 0.12f) {
      continue;
    }
    const float z = 2 * za * zb / (za + zb);
    const auto u = (a - eye) * (z / za), v = (b - eye) * (z / zb);
    const auto mid = eye + (u + v) * 0.5f;
    const auto streak = (v - u) * 1.95f;
    const float width = std::clamp(z * 0.009f, 0.009f, 0.09f);
    spark(frame, actor, "tracer", mid, local ? plasma : gold, width * 3.4f, 0.54f * fade, streak);
    spark(frame, actor, "tracer", mid, whiteHot, width, fade, streak);
  }
}

// Analytic paths keep each burst stable across repeated network snapshots.
void burst(Frame &frame, const Entity &actor, QVector3D origin, float age, bool explosion) {
  const auto *effect = explosion ? "explosion" : "impact";
  const float t = age / (explosion ? 32.0f : 7.0f);
  const float radius = explosion ? 1.65f : 0.48f;
  const float fade = 1 - t;
  const float travel = radius * (0.1f + t * (2 - t));
  const int count = explosion ? 36 : 10;
  spark(frame, actor, effect, origin, gold, radius * (1.4f + 1.6f * t), fade * 0.85f);
  spark(frame, actor, effect, origin, whiteHot, radius * 0.95f, 1 - 3 * t);
  for (int i = 0; i < count; ++i) {
    const float angle = 2.4f * i + 0.3f;
    const float y = (2.0f * i + 1) / count - 1;
    const float r = std::sqrt(1 - y * y);
    const QVector3D dir(r * std::cos(angle), y, r * std::sin(angle));
    const auto p = origin + dir * (travel * (0.75f + 0.12f * (i % 5))) +
                   QVector3D(0, explosion ? t * (0.65f - t) : -0.07f * t * t, 0);
    spark(frame, actor, effect, p, i % 3 ? gold : whiteHot, radius * 0.071f, fade,
          dir * (radius * (0.18f + 0.36f * fade)));
    if (explosion && i % 3 == 0) {
      spark(frame, actor, effect, p, {1, 0.28, 0.04}, radius * 0.81f, fade * fade);
    }
  }
}

void shotEffects(Frame &frame, const Entity &actor, bool local, float age) {
  const auto *camera = std::get_if<schema::NativeGameFixedCamera>(&frame.camera);
  const auto anchor = frame.worldTransforms.find(local ? "weapon" : actor.entityId + "-tip");
  if (!camera || anchor == frame.worldTransforms.end()) {
    return;
  }
  const auto &transform = anchor->second;
  const auto &r = transform.rotation;
  const QQuaternion orientation(r[3], r[0], r[1], r[2]);
  const auto offset = local ? QVector3D(0.30f, -0.222f, -1.21f) : QVector3D(0, 0, -0.06f);
  const auto origin = point(transform.position) + orientation.rotatedVector(offset);
  const QVector3D end(prop(actor, "endX"), prop(actor, "endY"), prop(actor, "endZ"));
  const float fade = 1 - age / 7;
  const float size = (local ? 0.29f : 0.78f) * (1 - age * 0.1f);
  const auto tint = local ? plasma : gold;
  spark(frame, actor, "muzzle", origin, tint, size * 1.65f, 0.72f * fade);
  spark(frame, actor, "muzzle", origin, whiteHot, size * 0.69f, fade);
  for (int i = 0; i < 3; ++i) {
    const float angle = i * 1.0472f + stat(actor, "shot") % 11;
    const QVector3D axis(std::cos(angle), std::sin(angle), 0);
    spark(frame, actor, "muzzle", origin, i ? tint : whiteHot, size * 0.15f, fade,
          orientation.rotatedVector(axis) * (size * (1.05f + i * 0.22f)));
  }
  tracer(frame, actor, origin, end, *camera, fade, local);
  if (stat(actor, "impact")) {
    burst(frame, actor, end + (origin - end).normalized() * 0.06f, age, false);
  }
}

void fighter(Frame &frame, const Entity &e, float yaw, float stride, Color armor) {
  const QVector3D root(e.position[0], e.position[1], e.position[2]);
  const auto facing = QQuaternion::fromAxisAndAngle(0, 1, 0, -degrees * yaw);
  const auto aim = QQuaternion::fromAxisAndAngle(1, 0, 0, degrees * prop(e, "pitch"));
  const auto velocity =
      facing.conjugated().rotatedVector({e.linearVelocity[0], 0, e.linearVelocity[2]});
  const float speed = std::min(1.0f, velocity.length() / 6);
  const bool air = std::abs(e.linearVelocity[1]) > 1;
  const float lift = air ? 0.01f : std::abs(std::cos(stride)) * speed * 0.05f;
  const int shot = stat(e, "shot");
  const bool firing = shot > 0 && frame.tick - shot < 4;
  const QVector3D chest(velocity.x() * 0.012f, 0.35f + lift, velocity.z() * 0.012f);
  const auto part = [&](const std::string &name, QVector3D local, QVector3D size, Color color,
                        QQuaternion rotation = {}, Shape shape = Shape::Box) {
    schema::NativeFrameEntity3D piece;
    piece.id = e.entityId + "-" + name;
    const auto position = root + facing.rotatedVector(local);
    const auto q = facing * rotation;
    piece.transform.position = {position.x(), position.y(), position.z()};
    piece.transform.rotation = {q.x(), q.y(), q.z(), q.scalar()};
    schema::NativeGameVisualPrimitive visual;
    visual.kind = "primitive";
    visual.shape = shape;
    visual.size = {size.x(), size.y(), size.z()};
    visual.color = color;
    visual.castShadow = true;
    if (color == glow) {
      visual.material.emplace().emissive = "#7ffbff";
    }
    piece.visual = visual;
    frame.worldTransforms.emplace(piece.id, piece.transform);
    frame.entities.push_back(std::move(piece));
  };
  // Solve the bend in the plane of the pole and the two endpoints. This keeps
  // knees forward and elbows down as the feet and hands change direction.
  const auto joint = [](QVector3D a, QVector3D b, QVector3D pole, float length) {
    const auto axis = (b - a).normalized();
    const auto bend = (pole - axis * QVector3D::dotProduct(pole, axis)).normalized();
    const float h = std::sqrt(std::max(0.0f, length * length - (b - a).lengthSquared() * 0.25f));
    return (a + b) * 0.5f + bend * h;
  };
  const auto limb = [&](const std::string &name, QVector3D a, QVector3D b, float width,
                        Color color) {
    part(name, (a + b) * 0.5f, {width, ((a - b).length() + 0.09f) / 1.5f, width}, color,
         QQuaternion::rotationTo({0, 1, 0}, b - a), Shape::Capsule);
  };

  part("core", {0, 0.12f + lift, 0}, {0.35f, 0.34f, 0.26f}, graphite);
  part("belt", {0, 0.055f + lift, 0}, {0.39f, 0.084f, 0.29f}, steel);
  part("armor", chest, {0.46f, 0.41f, 0.33f}, armor, {}, Shape::Sphere);
  part("plate", chest + QVector3D(0, 0.01f, -0.11f), {0.34f, 0.21f, 0.115f}, armor);
  part("badge", chest + QVector3D(-0.09f, 0.055f, -0.175f), {0.088f, 0.035f, 0.025f}, glow);
  part("pack", chest + QVector3D(0, 0, 0.17f), {0.29f, 0.36f, 0.15f}, steel);
  part("stripe", chest + QVector3D(0, 0, 0.255f), {0.18f, 0.04f, 0.02f}, glow);
  const auto head = chest + QVector3D(0, 0.336f, -0.035f);
  part("collar", chest + QVector3D(0, 0.17f, 0), {0.27f, 0.1f, 0.26f}, graphite);
  part("helmet", head, {0.345f, 0.38f, 0.36f}, armor, aim, Shape::Sphere);
  part("mask", head + aim.rotatedVector({0, -0.025f, -0.12f}), {0.29f, 0.19f, 0.14f}, graphite,
       aim);
  part("visor", head + aim.rotatedVector({0, 0.01f, -0.195f}), {0.25f, 0.061f, 0.02f}, glow, aim);
  const auto grip = chest + QVector3D(0.13f, 0.02f, firing ? 0.06f : 0);
  for (float side : {-1.0f, 1.0f}) {
    const std::string suffix = side < 0 ? "-l" : "-r";
    const float step = side * std::sin(stride);
    part("ear" + suffix, head + aim.rotatedVector({side * 0.153f, 0, 0}), {0.052f, 0.15f, 0.12f},
         steel, aim);
    const float raise =
        air ? 0.15f + side * 0.07f : speed * 0.16f * std::max(0.0f, side * std::cos(stride));
    const QVector3D hip(side * 0.109f, 0.005f + lift, 0);
    const auto foot = QVector3D(side * 0.14f, -0.78f + raise, 0) + velocity * (step * 0.042f);
    const auto knee = joint(hip, foot, {side * 0.22f, 0, -1}, 0.426f);
    limb("thigh" + suffix, hip, knee, 0.195f, graphite);
    limb("shin" + suffix, knee, foot, 0.167f, steel);
    part("knee" + suffix, knee + QVector3D(0, 0, -0.045f), {0.17f, 0.2f, 0.155f}, armor, {},
         Shape::Sphere);
    part("boot" + suffix, foot + QVector3D(0, -0.01f, -0.04f), {0.17f, 0.15f, 0.29f}, graphite);
    const auto shoulder = chest + QVector3D(0.235f * side, 0.06f, 0);
    const auto hand =
        grip + aim.rotatedVector({side * 0.037f, -0.079f, side > 0 ? -0.22f : -0.49f});
    const auto elbow = joint(shoulder, hand, {side * 0.41f, -1, 0.25f}, 0.323f);
    limb("arm" + suffix, shoulder, elbow, 0.15f, graphite);
    limb("gauntlet" + suffix, elbow, hand, 0.14f, steel);
    part("glove" + suffix, hand, {0.14f, 0.14f, 0.16f}, graphite, aim, Shape::Sphere);
    part("shoulder" + suffix, shoulder, {0.24f, 0.24f, 0.29f}, armor, {}, Shape::Sphere);
  }
  part("caster", grip + aim.rotatedVector({0, 0, -0.43f}), {0.13f, 0.15f, 0.71f}, graphite, aim);
  part("tip", grip + aim.rotatedVector({0, 0, -0.8f}), {0.09f, 0.09f, 0.06f}, glow, aim);
}
} // namespace

BlacksiteCup::BlacksiteCup(const schema::NativeGame3dDocument &doc,
                           multiplayer::ClientPredictorConfig &config) {
  if (doc.ui) {
    hud_.nodes = doc.ui->nodes;
  }
  config.gravity = doc.gravity.value_or(config.gravity);
  for (const auto &scene : doc.scenes) {
    for (const auto &actor : scene.entities) {
      if (!actor.playerSpawn || !actor.character || !actor.collider) {
        continue;
      }
      const auto slot = static_cast<std::size_t>(actor.playerSpawn->slot);
      if (slot < names_.size()) {
        names_[slot] = actor.name;
      }
      config.maxSpeed = actor.character->speed;
      config.jumpSpeed = actor.character->jumpSpeed;
      config.motorConfig = actor.character->motor;
      if (auto *capsule = std::get_if<schema::NativeGameColliderOption0>(&*actor.collider)) {
        config.capsuleRadius = capsule->radius;
        config.capsuleHalfHeight = capsule->halfHeight;
      }
    }
  }
}

void BlacksiteCup::input(std::array<float, 3> &move, double yaw, bool scores) {
  scores_ = scores;
  const auto x = move[0], z = move[2];
  const float scale = canMove_ ? 1.0f / std::max(1.0f, std::hypot(x, z)) : 0.0f;
  move[0] = static_cast<float>((x * std::cos(yaw) - z * std::sin(yaw)) * scale);
  move[2] = static_cast<float>((x * std::sin(yaw) + z * std::cos(yaw)) * scale);
}

void BlacksiteCup::present(schema::NativeFrame &native, const multiplayer::PresentationView &view) {
  auto *frame = std::get_if<Frame>(&native);
  const auto *match = view.findEntity("match");
  const auto *me = view.findEntity(view.controlledEntityId);
  if (!frame || !match || !me) {
    return;
  }
  const int phase = stat(*match, "phase"), hp = stat(*me, "hp"), reload = stat(*me, "reload");
  const int round = stat(*match, "round"), seconds = (stat(*match, "left") + 59) / 60;
  const bool live = phase == 2, final = phase == 4;
  const bool board = scores_ || phase == 0 || phase >= 3;
  canMove_ = live && hp > 0;
  // Snapshots arrive every three simulation ticks. Start effects on receipt
  // and animate the intervening client frames without replaying a shot.
  effectTick_ = std::clamp(effectTick_ + 1, frame->tick, frame->tick + 2);
  std::array<const Entity *, 6> actors{};
  int local = 0;
  for (int i = 0; i < 6; ++i) {
    const auto *actor = view.findEntity("player_" + std::to_string(i + 1));
    if (!actor) {
      return;
    }
    actors[i] = actor;
    if (actor == me) {
      local = i;
    }
    auto &pose = poses_[i];
    const auto &p = actor->position;
    const auto yaw = static_cast<float>(prop(*actor, "yaw"));
    const int shot = stat(*actor, "shot");
    if (pose.initialized) {
      const auto distance = std::hypot(p[0] - pose.previous[0], p[2] - pose.previous[2]);
      if (distance < 1) {
        pose.stride += distance * 3.65f;
      }
      pose.yaw += 0.54f * std::remainder(yaw - pose.yaw, 2 * std::numbers::pi_v<float>);
      const auto d = std::hypot(p[0] - me->position[0], p[2] - me->position[2]);
      if (pose.health > 0 && stat(*actor, "hp") == 0 && phase_ == 2) {
        pose.explosionTick = effectTick_;
        pose.explosionPosition = p;
        sound(*frame, "destroyed", 0.82f / (1 + d * 0.11f));
      }
      if (shot > pose.shot && (live || phase_ == 2)) {
        pose.flashTick = effectTick_;
        sound(*frame, "shot", actor == me ? 0.7f : 0.18f / (1 + d * 0.13f));
      }
    } else {
      pose.yaw = yaw;
    }
    pose.initialized = true;
    pose.previous = p;
    pose.shot = shot;
    pose.health = stat(*actor, "hp");
    if (actor != me && stat(*actor, "hp") > 0) {
      fighter(*frame, *actor, pose.yaw, pose.stride, colors[i]);
    }
  }
  const int hit = stat(*me, "hit");
  if (initialized_) {
    if (hp < health_ && live) {
      sound(*frame, "hurt", 0.7f);
      damageUntil_ = frame->tick + 9;
    }
    if (reload > reload_ && live) {
      sound(*frame, "reload", 0.65f);
    }
    if (hit > hit_ && live) {
      sound(*frame, "hit", 0.65f);
      confirmUntil_ = static_cast<std::int64_t>(hit) + 7;
    }
    if (final && phase_ != phase) {
      sound(*frame, "victory", 0.8f);
    }
  }
  initialized_ = true;
  health_ = hp;
  hit_ = hit;
  reload_ = reload;
  phase_ = phase;
  for (auto &e : frame->entities) {
    if (e.id == "weapon") {
      const auto &pose = poses_[local];
      const double kick = pose.shot ? std::max(0.0, 1.0 - (frame->tick - pose.shot) / 6.0) : 0;
      const double dip = std::sin(reload * std::numbers::pi / 72.0);
      const auto *camera = std::get_if<schema::NativeGameFixedCamera>(&frame->camera);
      if (!camera) {
        continue;
      }
      const auto &p = camera->position;
      const auto &t = camera->target;
      const auto view =
          QQuaternion::fromDirection(QVector3D(p[0] - t[0], p[1] - t[1], p[2] - t[2]), {0, 1, 0});
      const auto offset =
          view.rotatedVector(QVector3D(0.012 * std::sin(pose.stride), -0.15 * dip, 0.06 * kick));
      const auto q = view * QQuaternion::fromAxisAndAngle(1, 0, 0, 4 * kick - 16 * dip);
      e.transform.position = {p[0] + offset.x(), p[1] + offset.y(), p[2] + offset.z()};
      e.transform.rotation = {q.x(), q.y(), q.z(), q.scalar()};
      frame->worldTransforms[e.id] = e.transform;
      if (hp == 0) {
        e.visual.reset();
      }
    }
  }

  for (int i = 0; i < 6; ++i) {
    const auto &pose = poses_[i];
    const auto flashAge = effectTick_ - pose.flashTick;
    if (flashAge >= 0 && flashAge < 7 && pose.health > 0) {
      shotEffects(*frame, *actors[i], i == local, static_cast<float>(flashAge));
    }
    const auto explosionAge = effectTick_ - pose.explosionTick;
    if (explosionAge >= 0 && explosionAge < 32 && !pose.health) {
      const auto &p = pose.explosionPosition;
      burst(*frame, *actors[i], {p[0], p[1], p[2]}, static_cast<float>(explosionAge), true);
    }
  }

  std::array<int, 6> order{0, 1, 2, 3, 4, 5};
  std::ranges::stable_sort(order, {}, [&](int i) { return stat(*actors[i], "rank"); });
  const bool host = stat(*match, "host") == local + 1;
  const auto leader = names_[order[0]];
  const auto time = std::to_string(seconds / 60) + (seconds % 60 < 10 ? ":0" : ":") +
                    std::to_string(seconds % 60);
  std::string status;
  if (phase == 0 || final) {
    status =
        host ? (final ? "ENTER    Play again" : "ENTER    Start tournament") : "Waiting for host";
  } else if (phase == 1) {
    status = "Round " + std::to_string(round) + "     /     " + std::to_string(seconds);
  } else if (phase == 3) {
    status = "Next round in " + std::to_string(seconds);
  } else if (!hp) {
    status = "Respawn in " + std::to_string((stat(*me, "respawn") + 59) / 60);
  }
  auto &ui = frame->ui.emplace(hud_);
  for (auto &item : ui.nodes) {
    if (auto *panel = std::get_if<schema::NativeGameUiTreeNodesItemPanel>(&item)) {
      const auto &id = panel->id;
      if (id.starts_with("board")) {
        panel->visible = board;
      }
      if (id.starts_with("aim")) {
        panel->visible = !board && hp > 0;
      }
      if (id == "confirm") {
        panel->visible = hit > 0 && frame->tick < confirmUntil_ && !board;
      }
      if (id == "damage") {
        panel->visible = frame->tick < damageUntil_;
      }
      if (id == "banner") {
        panel->visible = !status.empty();
      }
    }
    auto *node = std::get_if<schema::NativeGameUiTreeNodesItemText>(&item);
    if (!node) {
      continue;
    }
    const auto &id = node->id;
    auto &text = node->text;
    if (id == "title" || id.starts_with("col") || id.starts_with("cell")) {
      node->visible = board;
    }
    if (id == "title") {
      text = final ? leader + " wins the cup" : (phase == 0 ? "REACTOR CUP" : "ROUND STANDINGS");
    } else if (id == "status") {
      text = status;
    } else if (id == "clock") {
      text = phase == 0 ? "3 ROUNDS     /     6 PILOTS"
             : final    ? "FINAL STANDINGS"
                        : "ROUND  " + std::to_string(round) + " / 3       " + time +
                              "       FIRST TO " + std::to_string(stat(*match, "limit"));
    } else if (id == "leader") {
      text = phase == 0 ? "LOBBY" : "LEADER    " + leader;
    } else if (id == "feed") {
      const int a = stat(*match, "killer"), b = stat(*match, "victim"), tick = stat(*match, "feed");
      text = live && tick && frame->tick - tick < 150 && a >= 1 && a <= 6 && b >= 1 && b <= 6
                 ? names_[a - 1] + "   eliminated   " + names_[b - 1]
                 : "";
    } else if (id == "pilot") {
      text = names_[local] + "    /    " + std::to_string(stat(*me, "points")) + " CUP PT";
    } else if (id == "health") {
      text = std::to_string(hp) + (stat(*me, "shield") && live ? "   SHIELD" : "   HEALTH");
    } else if (id == "ammo") {
      text = reload ? "RELOADING" : std::to_string(stat(*me, "ammo")) + "  /  18";
    } else if (id == "roundScore") {
      text = std::to_string(stat(*me, "frags")) + " FRAGS    /    " +
             std::to_string(stat(*me, "deaths")) + " DEATHS";
    } else if (id.size() == 6 && id.starts_with("cell") && id[4] >= '0' && id[4] <= '5') {
      const int i = order[id[4] - '0'];
      const auto &actor = *actors[i];
      node->color = i == local ? "#58edff" : "#eefaff";
      if (id[5] == '0') {
        text = names_[i] + (i == local ? "   YOU" : actor.ownerPlayerId ? "   NET" : "   BOT");
      }
      if (id[5] == '1') {
        text = std::to_string(stat(actor, final ? "total" : "frags"));
      }
      if (id[5] == '2') {
        text = std::to_string(stat(actor, final ? "lost" : "deaths"));
      }
      if (id[5] == '3') {
        text = std::to_string(stat(actor, "points"));
      }
    }
  }
}
} // namespace nodetool::game::player
