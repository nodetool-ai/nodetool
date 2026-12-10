#pragma once
#include <QtQmlIntegration/qqmlintegration.h>

#include "RasterItem.h"
#include "OutputValues.h"
#include <QColor>
#include <QString>

namespace nodetool::outputviews {

// Native 2D chart renderer for plotly_config outputs (scatter/line, bar, pie, histogram).
// UI thread only. Owned by the QML scene.
class ChartView : public RasterItem {
  Q_OBJECT
  QML_ELEMENT
  Q_PROPERTY(nodetool::outputviews::OutputChart chart READ chart WRITE setChart NOTIFY chartChanged)
  Q_PROPERTY(bool hasChart READ hasChart NOTIFY chartChanged)
  Q_PROPERTY(QString chartTitle READ chartTitle NOTIFY chartChanged)
  Q_PROPERTY(QColor backgroundColor MEMBER backgroundColor_ NOTIFY styleChanged)
  Q_PROPERTY(QColor gridColor MEMBER gridColor_ NOTIFY styleChanged)
  Q_PROPERTY(QColor axisColor MEMBER axisColor_ NOTIFY styleChanged)
  Q_PROPERTY(QColor textColor MEMBER textColor_ NOTIFY styleChanged)
  Q_PROPERTY(QColor seriesColor1 MEMBER seriesColor1_ NOTIFY styleChanged)
  Q_PROPERTY(QColor seriesColor2 MEMBER seriesColor2_ NOTIFY styleChanged)
  Q_PROPERTY(QColor seriesColor3 MEMBER seriesColor3_ NOTIFY styleChanged)
  Q_PROPERTY(QColor seriesColor4 MEMBER seriesColor4_ NOTIFY styleChanged)
  Q_PROPERTY(QColor seriesColor5 MEMBER seriesColor5_ NOTIFY styleChanged)
  Q_PROPERTY(QColor seriesColor6 MEMBER seriesColor6_ NOTIFY styleChanged)

public:
  explicit ChartView(QQuickItem *parent = nullptr);

  OutputChart chart() const { return chart_; }
  void setChart(const OutputChart &chart);

  bool hasChart() const { return !chart_.traces.empty(); }
  QString chartTitle() const { return chart_.title; }

signals:
  void chartChanged();
  void styleChanged();

protected:
  QImage rasterize(qreal devicePixelRatio) override;

private:
  QColor seriesColor(size_t index, const QColor &explicitColor) const;
  void paintPie(QPainter *painter, const QRectF &plotRect) const;
  void paintCartesian(QPainter *painter, const QRectF &plotRect) const;

  OutputChart chart_;
  QColor backgroundColor_ = QColor(18, 19, 22);
  QColor gridColor_ = QColor(48, 52, 60);
  QColor axisColor_ = QColor(96, 102, 114);
  QColor textColor_ = QColor(220, 224, 232);
  QColor seriesColor1_ = QColor(116, 158, 255);
  QColor seriesColor2_ = QColor(86, 204, 157);
  QColor seriesColor3_ = QColor(245, 166, 35);
  QColor seriesColor4_ = QColor(235, 107, 134);
  QColor seriesColor5_ = QColor(168, 130, 255);
  QColor seriesColor6_ = QColor(79, 195, 247);
};

} // namespace nodetool::outputviews
