#pragma once
#include <QtQmlIntegration/qqmlintegration.h>

#include "RasterItem.h"
#include <QColor>
#include <QMatrix4x4>
#include <QString>
#include <QUrl>
#include <QVector3D>
#include <vector>

namespace nodetool::outputviews {

// Interactive software-rasterized 3D viewer for GLB, glTF and OBJ outputs.
// UI thread only. Owned by the QML scene.
class Model3DView : public RasterItem {
  Q_OBJECT
  QML_ELEMENT
  Q_PROPERTY(QUrl source READ source WRITE setSource NOTIFY sourceChanged)
  Q_PROPERTY(QString status READ status NOTIFY modelChanged)
  Q_PROPERTY(QString errorMessage READ errorMessage NOTIFY modelChanged)
  Q_PROPERTY(QString format READ format NOTIFY modelChanged)
  Q_PROPERTY(int meshCount READ meshCount NOTIFY modelChanged)
  Q_PROPERTY(int vertexCount READ vertexCount NOTIFY modelChanged)
  Q_PROPERTY(int triangleCount READ triangleCount NOTIFY modelChanged)
  Q_PROPERTY(qreal yaw READ yaw WRITE setYaw NOTIFY cameraChanged)
  Q_PROPERTY(qreal pitch READ pitch WRITE setPitch NOTIFY cameraChanged)
  Q_PROPERTY(qreal distance READ distance WRITE setDistance NOTIFY cameraChanged)
  Q_PROPERTY(bool wireframe READ wireframe WRITE setWireframe NOTIFY cameraChanged)
  Q_PROPERTY(QColor backgroundColor READ backgroundColor WRITE setBackgroundColor NOTIFY styleChanged)
  Q_PROPERTY(QColor gridColor READ gridColor WRITE setGridColor NOTIFY styleChanged)
  Q_PROPERTY(QColor meshColor READ meshColor WRITE setMeshColor NOTIFY styleChanged)
  Q_PROPERTY(QColor wireColor READ wireColor WRITE setWireColor NOTIFY styleChanged)

public:
  explicit Model3DView(QQuickItem *parent = nullptr);

  QUrl source() const { return source_; }
  void setSource(const QUrl &url);

  QString status() const { return status_; }
  QString errorMessage() const { return errorMessage_; }
  QString format() const { return format_; }
  int meshCount() const { return meshCount_; }
  int vertexCount() const { return vertexCount_; }
  int triangleCount() const { return int(triangles_.size()); }

  qreal yaw() const { return yaw_; }
  void setYaw(qreal degrees);
  qreal pitch() const { return pitch_; }
  void setPitch(qreal degrees);
  qreal distance() const { return distance_; }
  void setDistance(qreal value);
  bool wireframe() const { return wireframe_; }
  void setWireframe(bool enabled);

  QColor backgroundColor() const { return backgroundColor_; }
  void setBackgroundColor(const QColor &color);
  QColor gridColor() const { return gridColor_; }
  void setGridColor(const QColor &color);
  QColor meshColor() const { return meshColor_; }
  void setMeshColor(const QColor &color);
  QColor wireColor() const { return wireColor_; }
  void setWireColor(const QColor &color);

  Q_INVOKABLE void loadBytes(const QByteArray &bytes, const QString &formatHint = {});
  Q_INVOKABLE void clear();
  Q_INVOKABLE void resetCamera();
  Q_INVOKABLE void orbit(qreal deltaX, qreal deltaY);
  Q_INVOKABLE void zoomBy(qreal delta);

signals:
  void sourceChanged();
  void modelChanged();
  void cameraChanged();
  void styleChanged();

protected:
  QImage rasterize(qreal devicePixelRatio) override;

private:
  struct Triangle {
    QVector3D v0;
    QVector3D v1;
    QVector3D v2;
    QVector3D n0;
    QVector3D n1;
    QVector3D n2;
    QVector3D color;
    bool hasMaterialColor = false;
  };

  void parseBytes(const QByteArray &bytes, const QString &formatHint);
  bool parseGlb(const QByteArray &bytes);
  bool parseGltfJson(const QByteArray &jsonBytes, const QByteArray &binChunk, const QString &detectedFormat);
  bool parseObj(const QByteArray &bytes);
  void normalizeGeometry();
  void fail(const QString &message);

  QUrl source_;
  QString status_ = QStringLiteral("empty");
  QString errorMessage_;
  QString format_;
  int meshCount_ = 0;
  int vertexCount_ = 0;
  std::vector<Triangle> triangles_;
  float groundY_ = -0.5F;

  qreal yaw_ = 35.0;
  qreal pitch_ = 22.0;
  qreal distance_ = 2.8;
  bool wireframe_ = false;

  QColor backgroundColor_ = QColor(18, 19, 22);
  QColor gridColor_ = QColor(64, 68, 78);
  QColor meshColor_ = QColor(186, 194, 210);
  QColor wireColor_ = QColor(116, 158, 255);
};

} // namespace nodetool::outputviews
