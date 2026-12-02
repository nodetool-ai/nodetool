#pragma once
#include "NativeGameTypes.h"
#include <QAbstractListModel>
#include <QString>
#include <vector>

namespace nodetool::game {

// Thread affinity: Qt GUI thread only.
class ParticleEmitterModel final : public QAbstractListModel {
  Q_OBJECT
  Q_PROPERTY(int count READ count NOTIFY countChanged)
  Q_PROPERTY(bool hasParticlesComponent READ hasParticlesComponent NOTIFY countChanged)

public:
  enum Roles {
    EmitterIdRole = Qt::UserRole + 1,
    PlayOnStartRole,
    DurationRole,
    LoopRole,
    RateRole,
    MaxParticlesRole,
    ShapeKindRole,
    SpaceRole,
    LifetimeMinRole,
    LifetimeMaxRole,
    SpeedMinRole,
    SpeedMaxRole,
    SizeMinRole,
    SizeMaxRole,
    ColorRole,
    OpacityRole,
    GravityXRole,
    GravityYRole,
    GravityZRole,
    DragRole,
    BlendRole,
    UnlitRole,
  };
  Q_ENUM(Roles)

  explicit ParticleEmitterModel(QObject *parent = nullptr);

  int rowCount(const QModelIndex &parent = QModelIndex()) const override;
  QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
  QHash<int, QByteArray> roleNames() const override;

  int count() const noexcept { return static_cast<int>(rows_.size()); }
  bool hasParticlesComponent() const noexcept { return hasParticlesComponent_; }

  Q_INVOKABLE int rowForEmitter(const QString &emitterId) const;

  void sync(const schema::NativeGameDocument *document, const QString &activeSceneId,
            const QString &selectedEntityId);

  static schema::NativeGameParticleEmitter makePresetEmitter(const QString &emitterId,
                                                             const QString &preset);

signals:
  void countChanged();

private:
  struct Row {
    QString emitterId;
    bool playOnStart = true;
    double duration = 1.0;
    bool loop = true;
    double rate = 10.0;
    int maxParticles = 256;
    QString shapeKind = QStringLiteral("point");
    QString space = QStringLiteral("world");
    double lifetimeMin = 0.5;
    double lifetimeMax = 1.0;
    double speedMin = 1.0;
    double speedMax = 3.0;
    double sizeMin = 0.1;
    double sizeMax = 0.25;
    QString color = QStringLiteral("#ffffff");
    double opacity = 1.0;
    double gravityX = 0.0;
    double gravityY = 0.0;
    double gravityZ = 0.0;
    double drag = 0.0;
    QString blend = QStringLiteral("alpha");
    bool unlit = false;
  };

  std::vector<Row> rows_;
  bool hasParticlesComponent_ = false;
};

} // namespace nodetool::game
