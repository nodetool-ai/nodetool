#pragma once

#include <QColor>
#include <QQuickPaintedItem>
#include <QString>
#include <QVariantList>
#include <QVariantMap>
#include <vector>

namespace nodetool::node_editor {

// Native 2D chart renderer for plotly_config outputs (scatter/line, bar, pie, histogram).
// UI thread only. Owned by the QML scene.
class ChartView : public QQuickPaintedItem {
  Q_OBJECT
  Q_PROPERTY(QVariantMap config READ config WRITE setConfig NOTIFY configChanged)
  Q_PROPERTY(bool hasChart READ hasChart NOTIFY configChanged)
  Q_PROPERTY(QString chartTitle READ chartTitle NOTIFY configChanged)
  Q_PROPERTY(int seriesCount READ seriesCount NOTIFY configChanged)
  Q_PROPERTY(QColor backgroundColor READ backgroundColor WRITE setBackgroundColor NOTIFY styleChanged)
  Q_PROPERTY(QColor gridColor READ gridColor WRITE setGridColor NOTIFY styleChanged)
  Q_PROPERTY(QColor axisColor READ axisColor WRITE setAxisColor NOTIFY styleChanged)
  Q_PROPERTY(QColor textColor READ textColor WRITE setTextColor NOTIFY styleChanged)
  Q_PROPERTY(QVariantList paletteColors READ paletteColors WRITE setPaletteColors NOTIFY styleChanged)

public:
  explicit ChartView(QQuickItem *parent = nullptr);

  QVariantMap config() const { return config_; }
  void setConfig(const QVariantMap &config);

  bool hasChart() const { return !traces_.empty(); }
  QString chartTitle() const { return title_; }
  int seriesCount() const { return int(traces_.size()); }

  QColor backgroundColor() const { return backgroundColor_; }
  void setBackgroundColor(const QColor &color);
  QColor gridColor() const { return gridColor_; }
  void setGridColor(const QColor &color);
  QColor axisColor() const { return axisColor_; }
  void setAxisColor(const QColor &color);
  QColor textColor() const { return textColor_; }
  void setTextColor(const QColor &color);
  QVariantList paletteColors() const { return paletteColors_; }
  void setPaletteColors(const QVariantList &colors);

  void paint(QPainter *painter) override;

signals:
  void configChanged();
  void styleChanged();

private:
  enum class TraceKind { Line, Bar, Pie };
  struct Trace {
    TraceKind kind = TraceKind::Line;
    QString name;
    QString mode;
    bool fillToZero = false;
    bool horizontal = false;
    QColor color;
    QStringList categories;
    std::vector<double> xs;
    std::vector<double> ys;
    bool categoricalX = false;
  };

  void rebuild();
  QColor seriesColor(size_t index, const QColor &explicitColor) const;
  void paintPie(QPainter *painter, const QRectF &plotRect) const;
  void paintCartesian(QPainter *painter, const QRectF &plotRect) const;

  QVariantMap config_;
  QString title_;
  QString xAxisTitle_;
  QString yAxisTitle_;
  bool stackedBars_ = false;
  bool showLegend_ = true;
  std::vector<Trace> traces_;

  QColor backgroundColor_ = QColor(18, 19, 22);
  QColor gridColor_ = QColor(48, 52, 60);
  QColor axisColor_ = QColor(96, 102, 114);
  QColor textColor_ = QColor(220, 224, 232);
  QVariantList paletteColors_;
};

} // namespace nodetool::node_editor
