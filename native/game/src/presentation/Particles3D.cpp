#include "Particles3D.h"
#include "NativeGameJsonCodec.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <map>
#include <numbers>
#include <optional>
#include <set>
#include <string>
#include <type_traits>
#include <utility>
#include <variant>
#include <vector>

namespace nodetool::game {
namespace {
constexpr std::size_t MaxParticles = 8192, MaxEmitters = 1024;
constexpr std::size_t MaxStateBytes = 8 * 1024 * 1024;
constexpr double SameTime = 1e-9, Seconds = 1. / 60;
using Vec = std::array<double, 3>;
using Quat = std::array<double, 4>;
using Particle = std::array<double, 14>;
constexpr Quat Identity = {0, 0, 0, 1};
struct Transform {
  Vec position{0, 0, 0};
  Quat rotation = Identity;
  Vec scale{1, 1, 1};
};
struct Emitter {
  std::string entityId, emitterId;
  schema::NativeGameParticleEmitter definition;
  std::uint32_t random = 0;
  double time = 0, accumulator = 0;
  std::uint32_t pending = 0;
  bool attached = false, playing = true;
  Transform transform;
  std::vector<Particle> particles;
};
double next(std::uint32_t &state) {
  state += 0x6d2b79f5U;
  auto value = state;
  value = (value ^ (value >> 15)) * (value | 1U);
  value ^= value + (value ^ (value >> 7)) * (value | 61U);
  return double(value ^ (value >> 14)) / 4294967296.;
}
std::uint32_t seedOf(const std::string &entity, const std::string &emitter) {
  auto result = 0x811c9dc5U;
  const auto hash = [&](std::uint32_t code) {
    result = (result ^ code) * 0x01000193U;
  };
  // FNV hashes JavaScript UTF-16 code units, including the emitter separator.
  const auto text = entity + '\0' + emitter;
  for (std::size_t index = 0; index < text.size();) {
    const auto lead = static_cast<unsigned char>(text[index++]);
    std::uint32_t code = lead;
    int remaining = 0;
    if (lead >= 0xf0) {
      code = lead & 7U;
      remaining = 3;
    } else if (lead >= 0xe0) {
      code = lead & 15U;
      remaining = 2;
    } else if (lead >= 0xc0) {
      code = lead & 31U;
      remaining = 1;
    }
    while (remaining-- > 0 && index < text.size()) {
      code = (code << 6) | (static_cast<unsigned char>(text[index++]) & 63U);
    }
    if (code > 0xffff) {
      code -= 0x10000;
      hash(0xd800U + (code >> 10));
      hash(0xdc00U + (code & 1023U));
    } else {
      hash(code);
    }
  }
  return result;
}
template <typename Variant>
double sampleRange(const Variant &value, bool omitted, double fallback,
                   std::uint32_t &random) {
  if (omitted) {
    return fallback;
  }
  return std::visit(
      [&](const auto &item) -> double {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
          return item;
        } else if constexpr (std::is_same_v<T, schema::OpaqueJson>) {
          throw Error("unsupported", "Unsupported native particle range value");
        } else {
          return item.min + (item.max - item.min) * next(random);
        }
      },
      value);
}
Vec rotate(const Quat &q, Vec p) {
  const Vec t = {2 * (q[1] * p[2] - q[2] * p[1]),
                 2 * (q[2] * p[0] - q[0] * p[2]),
                 2 * (q[0] * p[1] - q[1] * p[0])};
  return {p[0] + q[3] * t[0] + q[1] * t[2] - q[2] * t[1],
          p[1] + q[3] * t[1] + q[2] * t[0] - q[0] * t[2],
          p[2] + q[3] * t[2] + q[0] * t[1] - q[1] * t[0]};
}
template <typename KeyItem>
double curve(std::span<const KeyItem> keys, double time) {
  if (keys.empty()) {
    return 1.0;
  }
  if (time <= keys.front().t) {
    return keys.front().value;
  }
  for (std::size_t i = 1; i < keys.size(); ++i) {
    if (time <= keys[i].t) {
      const double previous = keys[i - 1].t, current = keys[i].t,
                   low = keys[i - 1].value, high = keys[i].value;
      return current <= previous ? high
                                 : low + (high - low) * (time - previous) /
                                             (current - previous);
    }
  }
  return keys.back().value;
}
Vec color(const std::string &hex) {
  if (hex.size() < 2) {
    return {1.0, 1.0, 1.0};
  }
  const auto value = std::stoul(hex.substr(1), nullptr, 16);
  return {double((value >> 16) & 255) / 255, double((value >> 8) & 255) / 255,
          double(value & 255) / 255};
}
Vec gradient(
    std::span<const schema::NativeGameParticleEmitterColorOverLifetimeItem>
        keys,
    double time) {
  if (keys.empty()) {
    return {1.0, 1.0, 1.0};
  }
  if (time <= keys.front().t) {
    return color(keys.front().color);
  }
  for (std::size_t i = 1; i < keys.size(); ++i) {
    if (time <= keys[i].t) {
      const double previous = keys[i - 1].t, current = keys[i].t,
                   mix = current <= previous
                             ? 1.0
                             : (time - previous) / (current - previous);
      auto low = color(keys[i - 1].color);
      const auto high = color(keys[i].color);
      for (std::size_t axis = 0; axis < 3; ++axis) {
        low[axis] += (high[axis] - low[axis]) * mix;
      }
      return low;
    }
  }
  return color(keys.back().color);
}
void shape(const schema::NativeGameParticleEmitterShape &definition,
           std::uint32_t &random, Vec &position, Vec &direction) {
  position = {0, 0, 0};
  direction = {0, 1, 0};
  const auto sphere = [&] {
    const double z = next(random) * 2 - 1,
                 turn = next(random) * 2 * std::numbers::pi,
                 ring = std::sqrt(std::max(0., 1 - z * z));
    direction = {ring * std::cos(turn), ring * std::sin(turn), z};
  };
  std::visit(
      [&](const auto &item) {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<
                          T, schema::NativeGameParticleEmitterShapePoint>) {
          sphere();
        } else if constexpr (
            std::is_same_v<T, schema::NativeGameParticleEmitterShapeSphere>) {
          sphere();
          const double unit = next(random),
                       radius = item.radius *
                                (item.fromSurface ? 1.0 : std::cbrt(unit));
          for (std::size_t axis = 0; axis < 3; ++axis) {
            position[axis] = direction[axis] * radius;
          }
        } else if constexpr (
            std::is_same_v<T, schema::NativeGameParticleEmitterShapeCone>) {
          const double cosine =
                           1.0 - next(random) *
                                     (1.0 - std::cos(item.angle *
                                                     std::numbers::pi / 180.0)),
                       sine = std::sqrt(std::max(0.0, 1.0 - cosine * cosine)),
                       turn = next(random) * std::numbers::pi * 2.0;
          direction = {sine * std::cos(turn), cosine, sine * std::sin(turn)};
          const double radius = item.radius * std::sqrt(next(random)),
                       base = next(random) * std::numbers::pi * 2.0;
          position = {radius * std::cos(base), 0.0, radius * std::sin(base)};
        } else if constexpr (
            std::is_same_v<T, schema::NativeGameParticleEmitterShapeBox>) {
          const double x = (next(random) - 0.5) * item.size.x;
          const double y = (next(random) - 0.5) * item.size.y;
          const double z = (next(random) - 0.5) * item.size.z;
          position = {x, y, z};
        } else {
          throw Error("unsupported", "Unsupported native particle shape");
        }
      },
      definition);
}
void supported(const schema::NativeGameParticleEmitter &definition) {
  if (!definition.render.has_value()) {
    return;
  }
  std::visit(
      [](const auto &render) {
        using T = std::decay_t<decltype(render)>;
        if constexpr (std::is_same_v<
                          T, schema::NativeGameParticleRenderBillboard>) {
          if (!render.kind.empty() && render.kind != "billboard") {
            throw Error("unsupported", "Unsupported native particle render style");
          }
        } else if constexpr (std::is_same_v<
                                 T, schema::NativeGameParticleRenderStretched>) {
          if (!render.kind.empty() && render.kind != "stretched") {
            throw Error("unsupported", "Unsupported native particle render style");
          }
        } else if constexpr (std::is_same_v<
                                 T, schema::NativeGameParticleRenderMesh>) {
          const auto &align = render.align;
          if ((!render.kind.empty() && render.kind != "mesh") ||
              render.shape != "tetrahedron" ||
              (!align.empty() && align != "world")) {
            throw Error("unsupported", "Unsupported native particle render style");
          }
        } else {
          throw Error("unsupported", "Unsupported native particle render style");
        }
      },
      *definition.render);
}
schema::NativeGameParticleRender normalizeRender(
    const std::optional<schema::NativeGameParticleRender> &render) {
  if (!render.has_value()) {
    schema::NativeGameParticleRenderBillboard out;
    out.kind = "billboard";
    return out;
  }
  return std::visit(
      [](const auto &item) -> schema::NativeGameParticleRender {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<
                          T, schema::NativeGameParticleRenderBillboard>) {
          schema::NativeGameParticleRenderBillboard out;
          out.kind = "billboard";
          return out;
        } else if constexpr (std::is_same_v<
                                 T, schema::NativeGameParticleRenderStretched>) {
          schema::NativeGameParticleRenderStretched out;
          out.kind = "stretched";
          out.length = item.length;
          out.speedScale = item.speedScale;
          return out;
        } else if constexpr (std::is_same_v<
                                 T, schema::NativeGameParticleRenderMesh>) {
          schema::NativeGameParticleRenderMesh out;
          out.kind = "mesh";
          out.shape = item.shape;
          out.align = item.align.empty() ? std::string("world") : item.align;
          return out;
        } else {
          throw Error("unsupported", "Unsupported native particle render style");
        }
      },
      *render);
}
schema::NativeGameParticleEmitter normalizeDefinitionForSnapshot(
    const schema::NativeGameParticleEmitter &definition) {
  auto copy = definition;
  std::visit(
      [](auto &item) {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<
                          T, schema::NativeGameParticleEmitterShapePoint>) {
          if (item.kind.empty()) {
            item.kind = "point";
          }
        } else if constexpr (
            std::is_same_v<T, schema::NativeGameParticleEmitterShapeSphere>) {
          if (item.kind.empty()) {
            item.kind = "sphere";
          }
        } else if constexpr (
            std::is_same_v<T, schema::NativeGameParticleEmitterShapeCone>) {
          if (item.kind.empty()) {
            item.kind = "cone";
          }
        } else if constexpr (
            std::is_same_v<T, schema::NativeGameParticleEmitterShapeBox>) {
          if (item.kind.empty()) {
            item.kind = "box";
          }
        }
      },
      copy.shape);
  if (copy.render.has_value()) {
    std::visit(
        [](auto &item) {
          using T = std::decay_t<decltype(item)>;
          if constexpr (std::is_same_v<
                            T, schema::NativeGameParticleRenderBillboard>) {
            if (item.kind.empty()) {
              item.kind = "billboard";
            }
          } else if constexpr (
              std::is_same_v<T, schema::NativeGameParticleRenderStretched>) {
            if (item.kind.empty()) {
              item.kind = "stretched";
            }
          } else if constexpr (
              std::is_same_v<T, schema::NativeGameParticleRenderMesh>) {
            if (item.kind.empty()) {
              item.kind = "mesh";
            }
            if (item.align.empty()) {
              item.align = "world";
            }
          }
        },
        *copy.render);
  }
  return copy;
}
std::size_t maxParticlesOf(const schema::NativeGameParticleEmitter &definition) {
  return definition.maxParticles > 0
             ? static_cast<std::size_t>(definition.maxParticles)
             : 0;
}
void validateJsonEmitter(const Json &definition) {
  if (!definition.is_object()) {
    throw Error("unsupported", "Unsupported native particle emitter branch");
  }
  if (definition.contains("sprite") ||
      !definition.value("onDeath", Json::array()).empty() ||
      definition.contains("speedOverLifetime") ||
      !definition.value("color", Json("#ffffff")).is_string()) {
    throw Error("unsupported", "Unsupported native particle emitter branch");
  }
  if (definition.contains("render")) {
    const auto &render = definition.at("render");
    if (!render.is_object() || !render.contains("kind") ||
        !render.at("kind").is_string()) {
      throw Error("unsupported", "Unsupported native particle render style");
    }
  }
}
} // namespace

struct ParticlePresentation3D::State {
  std::string scene;
  std::optional<std::uint64_t> tick;
  std::vector<Emitter> emitters;
  std::size_t count = 0;
};

ParticlePresentation3D::ParticlePresentation3D(std::uint32_t seed)
    : state_(std::make_unique<State>()) {
  // Legacy presentation streams depend only on entity/emitter ids,
  // independently of gameplay RNG.
  static_cast<void>(seed);
}

ParticlePresentation3D::~ParticlePresentation3D() = default;

void ParticlePresentation3D::stepTyped(
    const schema::NativeFrame3D &frame,
    std::span<const schema::NativePresentationEvent> emissions) {
  if (frame.tick < 0) {
    throw Error("presentation", "Particle ticks must be non-negative");
  }
  const auto tick = static_cast<std::uint64_t>(frame.tick);
  auto &state = *state_;
  if (state.scene != frame.sceneId) {
    state = State{};
    state.scene = frame.sceneId;
  }
  if (state.tick && tick != *state.tick + 1 && tick != *state.tick) {
    throw Error("presentation", "Particle ticks must be consecutive");
  }
  if (state.tick && tick == *state.tick) {
    return;
  }
  for (auto &emitter : state.emitters) {
    emitter.attached = false;
  }
  std::map<std::pair<std::string, std::string>, std::size_t> indexes;
  for (std::size_t i = 0; i < state.emitters.size(); ++i) {
    indexes[{state.emitters[i].entityId, state.emitters[i].emitterId}] = i;
  }
  for (const auto &entity : frame.entities) {
    if (!entity.particles.has_value()) {
      continue;
    }
    const auto &id = entity.id;
    for (const auto &definition : entity.particles->emitters) {
      supported(definition);
      const auto &emitterId = definition.id;
      const auto key = std::pair{id, emitterId};
      auto found = indexes.find(key);
      if (found == indexes.end()) {
        if (state.emitters.size() >= MaxEmitters) {
          throw Error("resource_limit",
                      "Native particle emitter budget exceeded");
        }
        Emitter emitter;
        emitter.entityId = id;
        emitter.emitterId = emitterId;
        emitter.random = seedOf(id, emitterId);
        emitter.playing = definition.playOnStart;
        indexes[key] = state.emitters.size();
        state.emitters.push_back(std::move(emitter));
        found = indexes.find(key);
      }
      auto &emitter = state.emitters[found->second];
      emitter.definition = definition;
      const auto &world = frame.worldTransforms.at(id);
      emitter.transform = {world.position, world.rotation, world.scale};
      emitter.attached = true;
      const auto maximum = maxParticlesOf(definition);
      while (emitter.particles.size() > maximum) {
        emitter.particles.pop_back();
        --state.count;
      }
    }
  }
  for (auto &emitter : state.emitters) {
    if (!emitter.attached &&
        emitter.definition.space ==
            schema::NativeGameParticleEmitterSpace::Local) {
      state.count -= emitter.particles.size();
      emitter.particles.clear();
    }
  }
  for (const auto &event : emissions) {
    const auto *particleEvent =
        std::get_if<schema::NativePresentationEventOption0>(&event);
    if (!particleEvent ||
        (!particleEvent->kind.empty() && particleEvent->kind != "particles")) {
      continue;
    }
    const std::string id = particleEvent->entityId.value_or(std::string{});
    for (auto &emitter : state.emitters) {
      if (emitter.entityId != id || !emitter.attached ||
          (particleEvent->emitter.has_value() &&
           *particleEvent->emitter != emitter.emitterId)) {
        continue;
      }
      if (particleEvent->count.has_value()) {
        if (*particleEvent->count > 0) {
          emitter.pending +=
              static_cast<std::uint32_t>(*particleEvent->count);
        }
      } else {
        emitter.time = 0;
        emitter.accumulator = 0;
        emitter.playing = true;
      }
      break;
    }
  }
  if (tick == 0 && !state.tick) {
    state.tick = tick;
    return;
  }
  for (auto &emitter : state.emitters) {
    const auto &d = emitter.definition;
    const Vec gravity = {d.gravity.x, d.gravity.y, d.gravity.z};
    const double damping = d.drag > 0 ? 1.0 / (1.0 + d.drag * Seconds) : 1.0;
    for (std::size_t i = 0; i < emitter.particles.size();) {
      auto &p = emitter.particles[i];
      const double age = p[6] + Seconds;
      if (age >= p[7]) {
        p = emitter.particles.back();
        emitter.particles.pop_back();
        --state.count;
        continue;
      }
      p[6] = age;
      for (std::size_t axis = 0; axis < 3; ++axis) {
        p[3 + axis] = (p[3 + axis] + gravity[axis] * Seconds) * damping;
        p[axis] += p[3 + axis] * Seconds;
      }
      p[9] += p[10] * Seconds;
      ++i;
    }
  }
  for (auto &emitter : state.emitters) {
    if (!emitter.attached) {
      continue;
    }
    const auto &d = emitter.definition;
    std::uint32_t emitted = emitter.pending;
    emitter.pending = 0;
    double remaining = Seconds;
    while (emitter.playing && remaining > 0) {
      if (d.duration <= 0.0) {
        emitter.playing = false;
        break;
      }
      const double start = emitter.time;
      const double length =
          std::max(0.0, std::min(remaining, d.duration - start));
      const double end = start + length;
      emitter.accumulator += d.rate * length;
      const auto whole = static_cast<std::uint32_t>(
          std::floor(emitter.accumulator + SameTime));
      emitter.accumulator = std::max(0.0, emitter.accumulator - whole);
      emitted += whole;
      for (const auto &burst : d.bursts) {
        const auto cycles =
            burst.cycles > 0 ? static_cast<std::uint32_t>(burst.cycles) : 0U;
        for (std::uint32_t cycle = 0; cycle < cycles; ++cycle) {
          const double at = burst.time + cycle * burst.interval;
          if (at >= start - SameTime && at < end - SameTime) {
            if (burst.count > 0) {
              emitted += static_cast<std::uint32_t>(burst.count);
            }
          }
        }
      }
      remaining -= length;
      emitter.time = end;
      if (emitter.time >= d.duration - SameTime) {
        if (d.loop) {
          emitter.time = 0;
        } else {
          emitter.playing = false;
        }
      }
    }
    const auto maximum = maxParticlesOf(d);
    if (emitted > 0 && emitter.particles.size() < maximum &&
        state.count < MaxParticles) {
      const Vec tint = color(d.color);
      while (emitted-- > 0 && emitter.particles.size() < maximum &&
             state.count < MaxParticles) {
        Vec position{}, direction{};
        shape(d.shape, emitter.random, position, direction);
        const double lifetime = sampleRange(
            d.lifetime, d.omittedFields_.test(9), 1.0, emitter.random);
        const double speed = sampleRange(
            d.speed, d.omittedFields_.test(10), 1.0, emitter.random);
        const double size = sampleRange(
            d.size, d.omittedFields_.test(11), 0.1, emitter.random);
        const double rotation = sampleRange(
            d.rotation, d.omittedFields_.test(12), 0.0, emitter.random);
        const double spin = sampleRange(
            d.angularVelocity, d.omittedFields_.test(13), 0.0, emitter.random);
        if (d.space == schema::NativeGameParticleEmitterSpace::World) {
          position = rotate(emitter.transform.rotation, position);
          direction = rotate(emitter.transform.rotation, direction);
          for (std::size_t axis = 0; axis < 3; ++axis) {
            position[axis] += emitter.transform.position[axis];
          }
        }
        emitter.particles.push_back(
            {position[0], position[1], position[2], direction[0] * speed,
             direction[1] * speed, direction[2] * speed, 0.0, lifetime, size,
             rotation, spin, tint[0], tint[1], tint[2]});
        ++state.count;
      }
    }
  }
  std::erase_if(state.emitters, [](const auto &emitter) {
    return !emitter.attached && emitter.particles.empty();
  });
  state.tick = tick;
}

std::vector<schema::NativeGameParticleSample>
ParticlePresentation3D::frameTyped() const {
  std::vector<schema::NativeGameParticleSample> result;
  result.reserve(state_->count);
  for (const auto &emitter : state_->emitters) {
    const auto &d = emitter.definition;
    const auto render = normalizeRender(d.render);
    const auto blend =
        d.blend == schema::NativeGameParticleEmitterBlend::Additive
            ? schema::NativeGameParticleSampleBlend::Additive
            : schema::NativeGameParticleSampleBlend::Normal;
    const bool unlit = d.unlit.value_or(false);
    const double softness = d.softness.value_or(0.0);
    const bool isLocal =
        d.space == schema::NativeGameParticleEmitterSpace::Local;
    for (const auto &p : emitter.particles) {
      const double life = p[7] > 0.0 ? std::min(1.0, p[6] / p[7]) : 1.0;
      Vec position = {p[0], p[1], p[2]};
      Vec velocity = {p[3], p[4], p[5]};
      Vec tint = {p[11], p[12], p[13]};
      if (isLocal) {
        position = rotate(emitter.transform.rotation, position);
        velocity = rotate(emitter.transform.rotation, velocity);
        for (std::size_t axis = 0; axis < 3; ++axis) {
          position[axis] += emitter.transform.position[axis];
        }
      }
      if (d.colorOverLifetime.has_value() && !d.colorOverLifetime->empty()) {
        const auto gradientColor = gradient(*d.colorOverLifetime, life);
        for (std::size_t axis = 0; axis < 3; ++axis) {
          tint[axis] *= gradientColor[axis];
        }
      }
      const double sizeScale =
          d.sizeOverLifetime.has_value() && !d.sizeOverLifetime->empty()
              ? curve(std::span<
                          const schema::
                              NativeGameParticleEmitterSizeOverLifetimeItem>(
                          *d.sizeOverLifetime),
                      life)
              : 1.0;
      const double opacityScale =
          d.opacityOverLifetime.has_value() && !d.opacityOverLifetime->empty()
              ? curve(std::span<
                          const schema::
                              NativeGameParticleEmitterOpacityOverLifetimeItem>(
                          *d.opacityOverLifetime),
                      life)
              : 1.0;
      schema::NativeGameParticleSample sample;
      sample.entityId = emitter.entityId;
      sample.emitterId = emitter.emitterId;
      sample.position = position;
      sample.velocity = velocity;
      sample.color = tint;
      sample.opacity = d.opacity * opacityScale;
      sample.life = life;
      sample.size = p[8] * sizeScale;
      sample.rotation = p[9];
      sample.age = p[6];
      sample.lifetime = p[7];
      sample.render = render;
      sample.blend = blend;
      sample.unlit = unlit;
      sample.softness = softness;
      result.push_back(std::move(sample));
    }
  }
  return result;
}

ParticleSnapshot3D ParticlePresentation3D::snapshotTyped() const {
  Json emitters = Json::array();
  for (const auto &e : state_->emitters) {
    emitters.push_back(
        {{"entityId", e.entityId},
         {"emitterId", e.emitterId},
         {"definition",
          schema::toJson(normalizeDefinitionForSnapshot(e.definition))},
         {"random", e.random},
                        {"time", e.time},
                        {"accumulator", e.accumulator},
                        {"pending", e.pending},
                        {"attached", e.attached},
                        {"playing", e.playing},
                        {"position", e.transform.position},
                        {"rotation", e.transform.rotation},
                        {"scale", e.transform.scale},
                        {"particles", e.particles}});
  }
  Json result = {{"scene", state_->scene},
                 {"tick", state_->tick ? Json(*state_->tick) : Json(nullptr)},
                 {"emitters", std::move(emitters)}};
  auto dumped = result.dump();
  if (dumped.size() > MaxStateBytes) {
    throw Error("resource_limit", "Native particle snapshot budget exceeded");
  }
  return ParticleSnapshot3D{schema::OpaqueJson{std::move(dumped)}};
}

void ParticlePresentation3D::restoreTyped(const ParticleSnapshot3D &saved) {
  if (saved.raw.raw.size() > MaxStateBytes) {
    throw Error("snapshot", "Invalid native particle snapshot");
  }
  Json parsed;
  try {
    parsed = schema::toJson(saved.raw);
  } catch (const std::exception &) {
    throw Error("snapshot", "Invalid native particle snapshot");
  }
  if (!parsed.is_object() || !parsed.contains("scene") ||
      !parsed.at("scene").is_string() || !parsed.contains("tick") ||
      !parsed.contains("emitters") || !parsed.at("emitters").is_array() ||
      parsed.at("emitters").size() > MaxEmitters) {
    throw Error("snapshot", "Invalid native particle snapshot");
  }
  auto nextState = std::make_unique<State>();
  nextState->scene = parsed.at("scene").get<std::string>();
  if (!parsed.at("tick").is_null()) {
    nextState->tick = parsed.at("tick").get<std::uint64_t>();
  }
  std::set<std::pair<std::string, std::string>> ids;
  for (const auto &value : parsed.at("emitters")) {
    Emitter e;
    e.entityId = value.at("entityId").get<std::string>();
    e.emitterId = value.at("emitterId").get<std::string>();
    if (!ids.emplace(e.entityId, e.emitterId).second) {
      throw Error("snapshot", "Duplicate native particle emitter");
    }
    const auto &rawDefinition = value.at("definition");
    validateJsonEmitter(rawDefinition);
    e.definition = schema::fromJson_NativeGameParticleEmitter(rawDefinition);
    supported(e.definition);
    e.random = value.at("random").get<std::uint32_t>();
    e.time = value.at("time").get<double>();
    e.accumulator = value.at("accumulator").get<double>();
    e.pending = value.at("pending").get<std::uint32_t>();
    e.attached = value.at("attached").get<bool>();
    e.playing = value.at("playing").get<bool>();
    e.transform.position = value.at("position").get<Vec>();
    e.transform.rotation = value.at("rotation").get<Quat>();
    e.transform.scale = value.at("scale").get<Vec>();
    e.particles = value.at("particles").get<std::vector<Particle>>();
    nextState->count += e.particles.size();
    if (nextState->count > MaxParticles ||
        e.particles.size() > maxParticlesOf(e.definition) ||
        !std::isfinite(e.time) || !std::isfinite(e.accumulator)) {
      throw Error("snapshot", "Invalid native particle count or clock");
    }
    for (const auto &p : e.particles) {
      if (!std::all_of(p.begin(), p.end(),
                       [](double v) { return std::isfinite(v); }) ||
          p[6] < 0 || p[7] <= 0 || p[6] >= p[7]) {
        throw Error("snapshot", "Invalid native particle payload");
      }
    }
    nextState->emitters.push_back(std::move(e));
  }
  state_ = std::move(nextState);
}

void ParticlePresentation3D::step(const Json &frame, const Json &emissions) {
  static_cast<void>(frame.at("sceneId").get<std::string>());
  static_cast<void>(frame.at("tick").get<std::uint64_t>());
  static_cast<void>(frame.at("worldTransforms"));
  for (const auto &entity : frame.at("entities")) {
    if (!entity.contains("particles")) {
      continue;
    }
    for (const auto &definition : entity.at("particles").at("emitters")) {
      validateJsonEmitter(definition);
      static_cast<void>(definition.at("id").get<std::string>());
    }
  }
  const auto typedFrame = schema::fromJson_NativeFrame3D(frame);
  std::vector<schema::NativePresentationEvent> typedEmissions;
  if (emissions.is_array()) {
    typedEmissions.reserve(emissions.size());
    for (const auto &event : emissions) {
      if (event.is_object() &&
          event.value("kind", std::string()) == "particles") {
        typedEmissions.push_back(
            schema::fromJson_NativePresentationEventOption0(event));
      } else {
        typedEmissions.push_back(schema::fromJson_NativePresentationEvent(event));
      }
    }
  }
  stepTyped(typedFrame, typedEmissions);
}

Json ParticlePresentation3D::frame() const {
  Json result = Json::array();
  for (const auto &sample : frameTyped()) {
    result.push_back(schema::toJson(sample));
  }
  return result;
}

Json ParticlePresentation3D::snapshot() const {
  return schema::toJson(snapshotTyped().raw);
}

void ParticlePresentation3D::restore(const Json &saved) {
  restoreTyped(ParticleSnapshot3D{schema::fromJson_OpaqueJson(saved)});
}
} // namespace nodetool::game
