#pragma once
#include "NativeGameTypes.h"
#include <QAbstractListModel>
#include <QString>
#include <QStringList>
#include <vector>

namespace nodetool::game {

// Thread affinity: Qt GUI thread only.
class AnimationGraphModel final : public QAbstractListModel {
  Q_OBJECT
  Q_PROPERTY(int count READ count NOTIFY countChanged)
  Q_PROPERTY(bool hasAnimator3D READ hasAnimator3D NOTIFY graphChanged)
  Q_PROPERTY(QString targetEntityId READ targetEntityId NOTIFY graphChanged)
  Q_PROPERTY(QString initialClip READ initialClip NOTIFY graphChanged)
  Q_PROPERTY(double playbackRate READ playbackRate NOTIFY graphChanged)
  Q_PROPERTY(bool loop READ loop NOTIFY graphChanged)
  Q_PROPERTY(QString liveClipName READ liveClipName NOTIFY liveClipChanged)
  Q_PROPERTY(QStringList animatedEntityIds READ animatedEntityIds NOTIFY graphChanged)

public:
  enum Roles {
    StateNameRole = Qt::UserRole + 1,
    ClipNameRole,
    IsInitialRole,
    IsLiveActiveRole,
    NodeXRole,
    NodeYRole,
  };
  Q_ENUM(Roles)

  explicit AnimationGraphModel(QObject *parent = nullptr);

  int rowCount(const QModelIndex &parent = QModelIndex()) const override;
  QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
  QHash<int, QByteArray> roleNames() const override;

  int count() const noexcept { return static_cast<int>(rows_.size()); }
  bool hasAnimator3D() const noexcept { return hasAnimator3D_; }
  QString targetEntityId() const { return targetEntityId_; }
  QString initialClip() const { return initialClip_; }
  double playbackRate() const noexcept { return playbackRate_; }
  bool loop() const noexcept { return loop_; }
  QString liveClipName() const { return liveClipName_; }
  QStringList animatedEntityIds() const { return animatedEntityIds_; }

  Q_INVOKABLE int rowForState(const QString &stateName) const;

  void sync(const schema::NativeGameDocument *document, const QString &activeSceneId,
            const QString &selectedEntityId, const schema::NativeFrame *latestFrame = nullptr,
            bool playing = false);
  void syncLiveFrame(const schema::NativeFrame *latestFrame, bool playing);

signals:
  void countChanged();
  void graphChanged();
  void liveClipChanged();

private:
  struct Row {
    QString stateName;
    QString clipName;
    bool isInitial = false;
    bool isLiveActive = false;
    double nodeX = 0.0;
    double nodeY = 0.0;
  };

  QString resolveLiveStateName(const schema::NativeFrame *latestFrame, bool playing) const;

  std::vector<Row> rows_;
  bool hasAnimator3D_ = false;
  QString targetEntityId_;
  QString initialClip_;
  double playbackRate_ = 1.0;
  bool loop_ = true;
  QString liveClipName_;
  QStringList animatedEntityIds_;
};

} // namespace nodetool::game
