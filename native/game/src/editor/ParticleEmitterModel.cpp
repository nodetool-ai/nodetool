#include "ParticleEmitterModel.h"
#include <QList>
#include <cmath>
#include <unordered_set>
#include <utility>

namespace nodetool::game {
namespace {

template <typename RangeVariant, typename RangeStruct>
std::pair<double, double> extractRange(const RangeVariant &value, double fallbackMin,
                                       double fallbackMax) {
  if (const auto *scalar = std::get_if<double>(&value)) {
    return {*scalar, *scalar};
  }
  if (const auto *range = std::get_if<RangeStruct>(&value)) {
    return {range->min, range->max};
  }
  return {fallbackMin, fallbackMax};
}

QString extractShapeKind(const schema::NativeGameParticleEmitterShape &shape) {
  if (std::holds_alternative<schema::NativeGameParticleEmitterShapeSphere>(shape)) {
    return QStringLiteral("sphere");
  }
  if (std::holds_alternative<schema::NativeGameParticleEmitterShapeCone>(shape)) {
    return QStringLiteral("cone");
  }
  if (std::holds_alternative<schema::NativeGameParticleEmitterShapeBox>(shape)) {
    return QStringLiteral("box");
  }
  return QStringLiteral("point");
}

QString extractSpace(schema::NativeGameParticleEmitterSpace space) {
  return space == schema::NativeGameParticleEmitterSpace::Local ? QStringLiteral("local")
                                                                : QStringLiteral("world");
}

QString extractBlend(const std::optional<schema::NativeGameParticleEmitterBlend> &blend) {
  if (blend.has_value() && *blend == schema::NativeGameParticleEmitterBlend::Additive) {
    return QStringLiteral("additive");
  }
  return QStringLiteral("alpha");
}

bool sameDouble(double a, double b) noexcept { return std::abs(a - b) <= 1e-9; }

} // namespace

ParticleEmitterModel::ParticleEmitterModel(QObject *parent) : QAbstractListModel(parent) {}

int ParticleEmitterModel::rowCount(const QModelIndex &parent) const {
  return parent.isValid() ? 0 : static_cast<int>(rows_.size());
}

QVariant ParticleEmitterModel::data(const QModelIndex &index, int role) const {
  if (!index.isValid() || index.row() < 0 ||
      static_cast<std::size_t>(index.row()) >= rows_.size()) {
    return {};
  }
  const auto &row = rows_[static_cast<std::size_t>(index.row())];
  switch (role) {
  case Qt::DisplayRole:
  case EmitterIdRole:
    return row.emitterId;
  case PlayOnStartRole:
    return row.playOnStart;
  case DurationRole:
    return row.duration;
  case LoopRole:
    return row.loop;
  case RateRole:
    return row.rate;
  case MaxParticlesRole:
    return row.maxParticles;
  case ShapeKindRole:
    return row.shapeKind;
  case SpaceRole:
    return row.space;
  case LifetimeMinRole:
    return row.lifetimeMin;
  case LifetimeMaxRole:
    return row.lifetimeMax;
  case SpeedMinRole:
    return row.speedMin;
  case SpeedMaxRole:
    return row.speedMax;
  case SizeMinRole:
    return row.sizeMin;
  case SizeMaxRole:
    return row.sizeMax;
  case ColorRole:
    return row.color;
  case OpacityRole:
    return row.opacity;
  case GravityXRole:
    return row.gravityX;
  case GravityYRole:
    return row.gravityY;
  case GravityZRole:
    return row.gravityZ;
  case DragRole:
    return row.drag;
  case BlendRole:
    return row.blend;
  case UnlitRole:
    return row.unlit;
  default:
    return {};
  }
}

QHash<int, QByteArray> ParticleEmitterModel::roleNames() const {
  return {
      {EmitterIdRole, QByteArrayLiteral("emitterId")},
      {PlayOnStartRole, QByteArrayLiteral("playOnStart")},
      {DurationRole, QByteArrayLiteral("duration")},
      {LoopRole, QByteArrayLiteral("loop")},
      {RateRole, QByteArrayLiteral("rate")},
      {MaxParticlesRole, QByteArrayLiteral("maxParticles")},
      {ShapeKindRole, QByteArrayLiteral("shapeKind")},
      {SpaceRole, QByteArrayLiteral("space")},
      {LifetimeMinRole, QByteArrayLiteral("lifetimeMin")},
      {LifetimeMaxRole, QByteArrayLiteral("lifetimeMax")},
      {SpeedMinRole, QByteArrayLiteral("speedMin")},
      {SpeedMaxRole, QByteArrayLiteral("speedMax")},
      {SizeMinRole, QByteArrayLiteral("sizeMin")},
      {SizeMaxRole, QByteArrayLiteral("sizeMax")},
      {ColorRole, QByteArrayLiteral("color")},
      {OpacityRole, QByteArrayLiteral("opacity")},
      {GravityXRole, QByteArrayLiteral("gravityX")},
      {GravityYRole, QByteArrayLiteral("gravityY")},
      {GravityZRole, QByteArrayLiteral("gravityZ")},
      {DragRole, QByteArrayLiteral("drag")},
      {BlendRole, QByteArrayLiteral("blend")},
      {UnlitRole, QByteArrayLiteral("unlit")},
  };
}

int ParticleEmitterModel::rowForEmitter(const QString &emitterId) const {
  for (std::size_t i = 0; i < rows_.size(); ++i) {
    if (rows_[i].emitterId == emitterId) {
      return static_cast<int>(i);
    }
  }
  return -1;
}

schema::NativeGameParticleEmitter ParticleEmitterModel::makePresetEmitter(const QString &emitterId,
                                                                          const QString &preset) {
  schema::NativeGameParticleEmitter emitter;
  emitter.id = emitterId.trimmed().isEmpty() ? std::string("emitter-1") : emitterId.toStdString();
  emitter.playOnStart = true;
  emitter.loop = true;
  emitter.bursts = {};
  emitter.rotation = 0.0;
  emitter.angularVelocity = 0.0;
  emitter.omittedFields_.reset();

  const QString key = preset.trimmed().toLower();
  if (key == QLatin1StringView("smoke")) {
    emitter.duration = 3.0;
    emitter.rate = 14.0;
    emitter.maxParticles = 180;
    schema::NativeGameParticleEmitterShapeCone cone;
    cone.kind = "cone";
    cone.angle = 25.0;
    cone.radius = 0.3;
    cone.omittedFields_.reset();
    emitter.shape = cone;
    emitter.space = schema::NativeGameParticleEmitterSpace::World;
    emitter.lifetime = schema::NativeGameParticleEmitterLifetimeOption1{1.5, 3.0};
    emitter.speed = schema::NativeGameParticleEmitterSpeedOption1{0.5, 1.4};
    emitter.size = schema::NativeGameParticleEmitterSizeOption1{0.35, 0.8};
    emitter.color = "#9aa0a6";
    emitter.opacity = 0.45;
    emitter.gravity = schema::NativeGameParticleEmitterGravity{0.0, 0.6, 0.0};
    emitter.drag = 1.2;
    emitter.blend = schema::NativeGameParticleEmitterBlend::Normal;
    emitter.unlit = false;
  } else if (key == QLatin1StringView("fire")) {
    emitter.duration = 1.5;
    emitter.rate = 35.0;
    emitter.maxParticles = 220;
    schema::NativeGameParticleEmitterShapeCone cone;
    cone.kind = "cone";
    cone.angle = 18.0;
    cone.radius = 0.2;
    cone.omittedFields_.reset();
    emitter.shape = cone;
    emitter.space = schema::NativeGameParticleEmitterSpace::World;
    emitter.lifetime = schema::NativeGameParticleEmitterLifetimeOption1{0.35, 0.85};
    emitter.speed = schema::NativeGameParticleEmitterSpeedOption1{1.2, 2.8};
    emitter.size = schema::NativeGameParticleEmitterSizeOption1{0.2, 0.55};
    emitter.color = "#ff6b1a";
    emitter.opacity = 0.9;
    emitter.gravity = schema::NativeGameParticleEmitterGravity{0.0, 2.2, 0.0};
    emitter.drag = 0.4;
    emitter.blend = schema::NativeGameParticleEmitterBlend::Additive;
    emitter.unlit = true;
  } else if (key == QLatin1StringView("rain")) {
    emitter.duration = 2.0;
    emitter.rate = 120.0;
    emitter.maxParticles = 600;
    schema::NativeGameParticleEmitterShapeBox box;
    box.kind = "box";
    box.size = schema::NativeGameParticleEmitterShapeBoxSize{8.0, 0.5, 8.0};
    box.omittedFields_.reset();
    emitter.shape = box;
    emitter.space = schema::NativeGameParticleEmitterSpace::World;
    emitter.lifetime = schema::NativeGameParticleEmitterLifetimeOption1{0.8, 1.4};
    emitter.speed = schema::NativeGameParticleEmitterSpeedOption1{6.0, 9.0};
    emitter.size = schema::NativeGameParticleEmitterSizeOption1{0.03, 0.06};
    emitter.color = "#8ecae6";
    emitter.opacity = 0.65;
    emitter.gravity = schema::NativeGameParticleEmitterGravity{0.0, -14.0, 0.0};
    emitter.drag = 0.0;
    emitter.blend = schema::NativeGameParticleEmitterBlend::Normal;
    emitter.unlit = true;
  } else if (key == QLatin1StringView("magic")) {
    emitter.duration = 2.0;
    emitter.rate = 28.0;
    emitter.maxParticles = 240;
    schema::NativeGameParticleEmitterShapeSphere sphere;
    sphere.kind = "sphere";
    sphere.radius = 0.8;
    sphere.fromSurface = true;
    sphere.omittedFields_.reset();
    emitter.shape = sphere;
    emitter.space = schema::NativeGameParticleEmitterSpace::Local;
    emitter.lifetime = schema::NativeGameParticleEmitterLifetimeOption1{0.6, 1.5};
    emitter.speed = schema::NativeGameParticleEmitterSpeedOption1{0.4, 1.6};
    emitter.size = schema::NativeGameParticleEmitterSizeOption1{0.08, 0.2};
    emitter.color = "#c084fc";
    emitter.opacity = 0.95;
    emitter.gravity = schema::NativeGameParticleEmitterGravity{0.0, 0.8, 0.0};
    emitter.drag = 0.8;
    emitter.blend = schema::NativeGameParticleEmitterBlend::Additive;
    emitter.unlit = true;
  } else {
    // Default: "sparks"
    emitter.duration = 1.0;
    emitter.rate = 45.0;
    emitter.maxParticles = 256;
    schema::NativeGameParticleEmitterShapePoint point;
    point.kind = "point";
    point.omittedFields_.reset();
    emitter.shape = point;
    emitter.space = schema::NativeGameParticleEmitterSpace::World;
    emitter.lifetime = schema::NativeGameParticleEmitterLifetimeOption1{0.25, 0.7};
    emitter.speed = schema::NativeGameParticleEmitterSpeedOption1{3.0, 7.0};
    emitter.size = schema::NativeGameParticleEmitterSizeOption1{0.04, 0.1};
    emitter.color = "#ffcc44";
    emitter.opacity = 1.0;
    emitter.gravity = schema::NativeGameParticleEmitterGravity{0.0, -9.8, 0.0};
    emitter.drag = 0.5;
    emitter.blend = schema::NativeGameParticleEmitterBlend::Additive;
    emitter.unlit = true;
  }
  return emitter;
}

void ParticleEmitterModel::sync(const schema::NativeGameDocument *document,
                                const QString &activeSceneId, const QString &selectedEntityId) {
  std::vector<Row> next;
  bool nextHasComponent = false;

  if (document != nullptr && !selectedEntityId.isEmpty()) {
    if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(document)) {
      const std::string targetScene = activeSceneId.toStdString();
      const std::string targetEntity = selectedEntityId.toStdString();
      for (const auto &scene : doc3d->scenes) {
        if (!targetScene.empty() && scene.id != targetScene) {
          continue;
        }
        for (const auto &entity : scene.entities) {
          if (entity.id != targetEntity) {
            continue;
          }
          if (entity.particles.has_value()) {
            nextHasComponent = true;
            next.reserve(entity.particles->emitters.size());
            for (const auto &em : entity.particles->emitters) {
              const auto [lifeMin, lifeMax] =
                  extractRange<schema::NativeGameParticleEmitterLifetime,
                               schema::NativeGameParticleEmitterLifetimeOption1>(em.lifetime, 0.5,
                                                                                 1.0);
              const auto [spdMin, spdMax] =
                  extractRange<schema::NativeGameParticleEmitterSpeed,
                               schema::NativeGameParticleEmitterSpeedOption1>(em.speed, 1.0, 2.0);
              const auto [szMin, szMax] =
                  extractRange<schema::NativeGameParticleEmitterSize,
                               schema::NativeGameParticleEmitterSizeOption1>(em.size, 0.1, 0.2);
              Row row;
              row.emitterId = QString::fromStdString(em.id);
              row.playOnStart = em.playOnStart;
              row.duration = em.duration;
              row.loop = em.loop;
              row.rate = em.rate;
              row.maxParticles = static_cast<int>(em.maxParticles);
              row.shapeKind = extractShapeKind(em.shape);
              row.space = extractSpace(em.space);
              row.lifetimeMin = lifeMin;
              row.lifetimeMax = lifeMax;
              row.speedMin = spdMin;
              row.speedMax = spdMax;
              row.sizeMin = szMin;
              row.sizeMax = szMax;
              row.color =
                  em.color.empty() ? QStringLiteral("#ffffff") : QString::fromStdString(em.color);
              row.opacity = em.opacity;
              row.gravityX = em.gravity.x;
              row.gravityY = em.gravity.y;
              row.gravityZ = em.gravity.z;
              row.drag = em.drag;
              row.blend = extractBlend(em.blend);
              row.unlit = em.unlit.value_or(false);
              next.push_back(std::move(row));
            }
          }
          break;
        }
        break;
      }
    }
  }

  const int oldCount = static_cast<int>(rows_.size());
  const bool oldHasComponent = hasParticlesComponent_;
  hasParticlesComponent_ = nextHasComponent;

  auto emitIfChanged = [this](int rowIdx, Row &cur, const Row &target) {
    QList<int> changed;
    auto checkBool = [&](bool &field, bool val, int role) {
      if (field != val) {
        field = val;
        changed.push_back(role);
      }
    };
    auto checkInt = [&](int &field, int val, int role) {
      if (field != val) {
        field = val;
        changed.push_back(role);
      }
    };
    auto checkDouble = [&](double &field, double val, int role) {
      if (!sameDouble(field, val)) {
        field = val;
        changed.push_back(role);
      }
    };
    auto checkString = [&](QString &field, const QString &val, int role) {
      if (field != val) {
        field = val;
        changed.push_back(role);
      }
    };

    checkBool(cur.playOnStart, target.playOnStart, PlayOnStartRole);
    checkDouble(cur.duration, target.duration, DurationRole);
    checkBool(cur.loop, target.loop, LoopRole);
    checkDouble(cur.rate, target.rate, RateRole);
    checkInt(cur.maxParticles, target.maxParticles, MaxParticlesRole);
    checkString(cur.shapeKind, target.shapeKind, ShapeKindRole);
    checkString(cur.space, target.space, SpaceRole);
    checkDouble(cur.lifetimeMin, target.lifetimeMin, LifetimeMinRole);
    checkDouble(cur.lifetimeMax, target.lifetimeMax, LifetimeMaxRole);
    checkDouble(cur.speedMin, target.speedMin, SpeedMinRole);
    checkDouble(cur.speedMax, target.speedMax, SpeedMaxRole);
    checkDouble(cur.sizeMin, target.sizeMin, SizeMinRole);
    checkDouble(cur.sizeMax, target.sizeMax, SizeMaxRole);
    checkString(cur.color, target.color, ColorRole);
    checkDouble(cur.opacity, target.opacity, OpacityRole);
    checkDouble(cur.gravityX, target.gravityX, GravityXRole);
    checkDouble(cur.gravityY, target.gravityY, GravityYRole);
    checkDouble(cur.gravityZ, target.gravityZ, GravityZRole);
    checkDouble(cur.drag, target.drag, DragRole);
    checkString(cur.blend, target.blend, BlendRole);
    checkBool(cur.unlit, target.unlit, UnlitRole);

    if (!changed.isEmpty()) {
      const QModelIndex idx = index(rowIdx, 0);
      emit dataChanged(idx, idx, changed);
    }
  };

  bool sameKeys = (rows_.size() == next.size());
  if (sameKeys) {
    for (std::size_t i = 0; i < rows_.size(); ++i) {
      if (rows_[i].emitterId != next[i].emitterId) {
        sameKeys = false;
        break;
      }
    }
  }
  if (sameKeys) {
    for (std::size_t i = 0; i < rows_.size(); ++i) {
      emitIfChanged(static_cast<int>(i), rows_[i], next[i]);
    }
    if (oldHasComponent != hasParticlesComponent_) {
      emit countChanged();
    }
    return;
  }

  std::unordered_set<QString> nextIds;
  nextIds.reserve(next.size());
  for (const auto &row : next) {
    nextIds.insert(row.emitterId);
  }
  for (int i = static_cast<int>(rows_.size()) - 1; i >= 0; --i) {
    if (!nextIds.contains(rows_[static_cast<std::size_t>(i)].emitterId)) {
      int start = i;
      while (start > 0 && !nextIds.contains(rows_[static_cast<std::size_t>(start - 1)].emitterId)) {
        --start;
      }
      beginRemoveRows(QModelIndex(), start, i);
      rows_.erase(rows_.begin() + start, rows_.begin() + i + 1);
      endRemoveRows();
      i = start;
    }
  }

  for (std::size_t i = 0; i < next.size(); ++i) {
    const int pos = static_cast<int>(i);
    if (i < rows_.size() && rows_[i].emitterId == next[i].emitterId) {
      emitIfChanged(pos, rows_[i], next[i]);
      continue;
    }
    int existing = -1;
    for (std::size_t j = i + 1; j < rows_.size(); ++j) {
      if (rows_[j].emitterId == next[i].emitterId) {
        existing = static_cast<int>(j);
        break;
      }
    }
    if (existing >= 0) {
      beginMoveRows(QModelIndex(), existing, existing, QModelIndex(), pos);
      Row moved = std::move(rows_[static_cast<std::size_t>(existing)]);
      rows_.erase(rows_.begin() + existing);
      rows_.insert(rows_.begin() + pos, std::move(moved));
      endMoveRows();
      emitIfChanged(pos, rows_[i], next[i]);
    } else {
      beginInsertRows(QModelIndex(), pos, pos);
      rows_.insert(rows_.begin() + pos, next[i]);
      endInsertRows();
    }
  }

  if (static_cast<int>(rows_.size()) != oldCount || oldHasComponent != hasParticlesComponent_) {
    emit countChanged();
  }
}

} // namespace nodetool::game
