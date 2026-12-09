#include "ChartView.h"

#include <QFontMetricsF>
#include <QPainter>
#include <QHash>
#include <QPainterPath>
#include <QtMath>
#include <algorithm>
#include <array>
#include <cmath>
#include <limits>

namespace nodetool::outputviews {

ChartView::ChartView(QQuickItem *parent) : RasterItem(parent) {
  connect(this, &ChartView::styleChanged, this, &ChartView::requestRaster);
}

void ChartView::setChart(const OutputChart &chart) {
  if (chart_ == chart) { return; }
  chart_ = chart;
  emit chartChanged();
  requestRaster();
}

QColor ChartView::seriesColor(size_t index, const QColor &explicitColor) const {
  if (explicitColor.isValid()) { return explicitColor; }
  const std::array colors{seriesColor1_, seriesColor2_, seriesColor3_, seriesColor4_, seriesColor5_, seriesColor6_};
  return colors.at(index % colors.size());
}

void ChartView::paintPie(QPainter *painter, const QRectF &plotRect) const {
  const auto &trace = chart_.traces.front();
  double total = 0.0;
  for (const double v : trace.ys) { total += v; }
  if (total <= 0.0) { return; }

  const bool legendRight = plotRect.width() > 220;
  const qreal legendWidth = legendRight ? std::min<qreal>(130.0, plotRect.width() * 0.38) : 0.0;
  const QRectF pieArea(plotRect.left(), plotRect.top(), plotRect.width() - legendWidth, plotRect.height());
  const qreal diameter = std::max<qreal>(24.0, std::min(pieArea.width(), pieArea.height()) - 12.0);
  const QRectF circle(pieArea.center().x() - diameter / 2.0, pieArea.center().y() - diameter / 2.0, diameter, diameter);

  double startAngle = 90.0 * 16.0;
  for (size_t i = 0; i < trace.ys.size(); ++i) {
    const double span = -(trace.ys[i] / total) * 360.0 * 16.0;
    painter->setPen(QPen(backgroundColor_, 1.5));
    painter->setBrush(seriesColor(i, {}));
    painter->drawPie(circle, int(std::lround(startAngle)), int(std::lround(span)));
    startAngle += span;
  }

  if (legendRight && chart_.showLegend) {
    QFont font = painter->font();
    font.setPixelSize(11);
    painter->setFont(font);
    qreal ly = plotRect.top() + 8.0;
    for (size_t i = 0; i < trace.ys.size() && ly + 16.0 <= plotRect.bottom(); ++i) {
      const QRectF swatch(plotRect.right() - legendWidth + 6.0, ly + 2.0, 10.0, 10.0);
      painter->fillRect(swatch, seriesColor(i, {}));
      painter->setPen(textColor_);
      const QString pct = QString::number(trace.ys[i] * 100.0 / total, 'f', 0) + QLatin1Char('%');
      const QString label = QStringLiteral("%1 (%2)").arg(trace.categories.value(qsizetype(i)), pct);
      const QRectF textBox(swatch.right() + 6.0, ly, legendWidth - 26.0, 15.0);
      painter->drawText(textBox, Qt::AlignLeft | Qt::AlignVCenter,
                        QFontMetricsF(font).elidedText(label, Qt::ElideRight, textBox.width()));
      ly += 18.0;
    }
  }
}

void ChartView::paintCartesian(QPainter *painter, const QRectF &plotRect) const {
  if (plotRect.width() < 20.0 || plotRect.height() < 20.0) { return; }

  bool anyCategorical = false;
  QStringList allCategories;
  for (const auto &t : chart_.traces) {
    if (t.kind == OutputChartTrace::Kind::Pie) { continue; }
    if (t.categoricalX) {
      anyCategorical = true;
      for (const auto &c : t.categories) {
        if (!allCategories.contains(c)) { allCategories.append(c); }
      }
    }
  }

  double minX = std::numeric_limits<double>::max();
  double maxX = std::numeric_limits<double>::lowest();
  double minY = std::numeric_limits<double>::max();
  double maxY = std::numeric_limits<double>::lowest();
  bool hasBar = false;

  if (chart_.stackedBars) {
    QHash<int, double> posSums;
    QHash<int, double> negSums;
    for (const auto &t : chart_.traces) {
      if (t.kind == OutputChartTrace::Kind::Bar) {
        hasBar = true;
        for (size_t j = 0; j < t.ys.size(); ++j) {
          const int key = int(j);
          if (t.ys[j] >= 0.0) { posSums[key] += t.ys[j]; }
          else { negSums[key] += t.ys[j]; }
        }
      }
    }
    for (const double s : posSums) { maxY = std::max(maxY, s); }
    for (const double s : negSums) { minY = std::min(minY, s); }
  }

  for (const auto &t : chart_.traces) {
    if (t.kind == OutputChartTrace::Kind::Pie) { continue; }
    if (t.kind == OutputChartTrace::Kind::Bar) { hasBar = true; }
    if (!t.xs.empty()) {
      for (const double x : t.xs) {
        minX = std::min(minX, x);
        maxX = std::max(maxX, x);
      }
    } else if (!t.ys.empty()) {
      minX = std::min(minX, 0.0);
      maxX = std::max(maxX, double(t.ys.size() - 1));
    }
    for (const double y : t.ys) {
      minY = std::min(minY, y);
      maxY = std::max(maxY, y);
    }
  }
  if (hasBar) {
    minY = std::min(minY, 0.0);
    maxY = std::max(maxY, 0.0);
  }
  if (anyCategorical) {
    minX = 0.0;
    maxX = std::max(0.0, double(allCategories.size() - 1));
  }
  if (minX > maxX) {
    minX = 0.0;
    maxX = 1.0;
  } else if (minX == maxX) {
    minX -= 1.0;
    maxX += 1.0;
  }
  if (minY > maxY) {
    minY = 0.0;
    maxY = 1.0;
  } else if (minY == maxY) {
    minY -= 1.0;
    maxY += 1.0;
  } else {
    const double padY = (maxY - minY) * 0.08;
    if (!hasBar || minY < 0.0) { minY -= padY; }
    maxY += padY;
  }

  auto mapX = [&](double x) -> qreal {
    if (anyCategorical && !allCategories.isEmpty()) {
      const qreal slot = plotRect.width() / qreal(allCategories.size());
      return plotRect.left() + slot * (qreal(x) + 0.5);
    }
    return plotRect.left() + qreal((x - minX) / (maxX - minX)) * plotRect.width();
  };
  auto mapY = [&](double y) -> qreal {
    return plotRect.bottom() - qreal((y - minY) / (maxY - minY)) * plotRect.height();
  };

  // Gridlines and Y ticks.
  QFont tickFont = painter->font();
  tickFont.setPixelSize(10);
  painter->setFont(tickFont);
  constexpr int yTicks = 4;
  for (int i = 0; i <= yTicks; ++i) {
    const double val = minY + (maxY - minY) * double(i) / double(yTicks);
    const qreal py = mapY(val);
    painter->setPen(QPen(i == 0 ? axisColor_ : gridColor_, 1.0));
    painter->drawLine(QPointF(plotRect.left(), py), QPointF(plotRect.right(), py));
    painter->setPen(textColor_);
    painter->drawText(QRectF(2.0, py - 8.0, plotRect.left() - 6.0, 16.0),
                      Qt::AlignRight | Qt::AlignVCenter, formatChartTick(val));
  }
  painter->setPen(QPen(axisColor_, 1.0));
  painter->drawLine(plotRect.topLeft(), plotRect.bottomLeft());

  // X labels.
  painter->setPen(textColor_);
  if (anyCategorical && !allCategories.isEmpty()) {
    const int step = std::max(1, int(std::ceil(double(allCategories.size()) * 48.0 / std::max(1.0, plotRect.width()))));
    const qreal slot = plotRect.width() / qreal(allCategories.size());
    for (qsizetype i = 0; i < allCategories.size(); i += step) {
      const qreal cx = mapX(double(i));
      const QRectF labelBox(cx - slot * 0.5 * step, plotRect.bottom() + 3.0, slot * step, 14.0);
      painter->drawText(labelBox, Qt::AlignHCenter | Qt::AlignTop,
                        QFontMetricsF(tickFont).elidedText(allCategories[i], Qt::ElideRight, labelBox.width()));
    }
  } else {
    constexpr int xTicks = 4;
    for (int i = 0; i <= xTicks; ++i) {
      const double val = minX + (maxX - minX) * double(i) / double(xTicks);
      const qreal px = mapX(val);
      painter->drawText(QRectF(px - 28.0, plotRect.bottom() + 3.0, 56.0, 14.0),
                        Qt::AlignHCenter | Qt::AlignTop, formatChartTick(val));
    }
  }

  // Draw bar traces first, then line/scatter traces.
  int barTraceCount = 0;
  for (const auto &t : chart_.traces) {
    if (t.kind == OutputChartTrace::Kind::Bar) { ++barTraceCount; }
  }
  int barOrdinal = 0;
  QHash<int, double> stackPos;
  QHash<int, double> stackNeg;

  painter->save();
  painter->setClipRect(plotRect.adjusted(-2.0, -2.0, 2.0, 2.0));

  for (size_t idx = 0; idx < chart_.traces.size(); ++idx) {
    const auto &t = chart_.traces[idx];
    if (t.kind == OutputChartTrace::Kind::Pie) { continue; }
    const QColor color = seriesColor(idx, t.color);

    if (t.kind == OutputChartTrace::Kind::Bar) {
      const qreal groupWidth = anyCategorical && !allCategories.isEmpty()
                                   ? (plotRect.width() / qreal(allCategories.size())) * 0.72
                                   : std::max<qreal>(6.0, plotRect.width() / qreal(std::max<size_t>(t.ys.size(), 1)) * 0.68);
      const qreal barWidth = chart_.stackedBars ? groupWidth : groupWidth / qreal(std::max(1, barTraceCount));
      for (size_t j = 0; j < t.ys.size(); ++j) {
        const double xKey = anyCategorical && j < size_t(t.categories.size())
                                ? double(allCategories.indexOf(t.categories[qsizetype(j)]))
                                : (j < t.xs.size() ? t.xs[j] : double(j));
        const qreal center = mapX(xKey);
        const qreal left = chart_.stackedBars ? center - barWidth / 2.0
                                        : center - groupWidth / 2.0 + barWidth * qreal(barOrdinal);
        double baseVal = 0.0;
        if (chart_.stackedBars) {
          auto &acc = t.ys[j] >= 0.0 ? stackPos : stackNeg;
          baseVal = acc.value(int(j), 0.0);
          acc[int(j)] = baseVal + t.ys[j];
        }
        const qreal y0 = mapY(baseVal);
        const qreal y1 = mapY(baseVal + t.ys[j]);
        const QRectF barRect(left, std::min(y0, y1), std::max<qreal>(2.0, barWidth - 1.0),
                             std::max<qreal>(1.0, std::abs(y1 - y0)));
        painter->fillRect(barRect, color);
      }
      ++barOrdinal;
      continue;
    }

    const bool drawLines = !t.mode.contains(QLatin1String("markers")) || t.mode.contains(QLatin1String("lines"));
    const bool drawMarkers = t.mode.contains(QLatin1String("markers")) || t.ys.size() == 1;

    QPolygonF poly;
    poly.reserve(qsizetype(t.ys.size()));
    for (size_t j = 0; j < t.ys.size(); ++j) {
      const double xKey = anyCategorical && j < size_t(t.categories.size())
                              ? double(allCategories.indexOf(t.categories[qsizetype(j)]))
                              : (j < t.xs.size() ? t.xs[j] : double(j));
      poly.append(QPointF(mapX(xKey), mapY(t.ys[j])));
    }
    if (t.fillToZero && poly.size() >= 2) {
      QPainterPath area;
      const qreal zeroY = std::clamp(mapY(0.0), plotRect.top(), plotRect.bottom());
      area.moveTo(poly.first().x(), zeroY);
      for (const auto &pt : poly) { area.lineTo(pt); }
      area.lineTo(poly.last().x(), zeroY);
      area.closeSubpath();
      QColor fill = color;
      fill.setAlphaF(0.22);
      painter->fillPath(area, fill);
    }
    if (drawLines && poly.size() >= 2) {
      painter->setPen(QPen(color, 2.0, Qt::SolidLine, Qt::RoundCap, Qt::RoundJoin));
      painter->setBrush(Qt::NoBrush);
      painter->drawPolyline(poly);
    }
    if (drawMarkers) {
      painter->setPen(QPen(backgroundColor_, 1.0));
      painter->setBrush(color);
      for (const auto &pt : poly) { painter->drawEllipse(pt, 3.2, 3.2); }
    }
  }
  painter->restore();

  // Optional legend strip at top right when multiple named series exist.
  if (chart_.showLegend && chart_.traces.size() > 1) {
    qreal lx = plotRect.right();
    for (size_t idx = chart_.traces.size(); idx-- > 0;) {
      const QString label = chart_.traces[idx].name.isEmpty() ? QStringLiteral("Series %1").arg(idx + 1) : chart_.traces[idx].name;
      const qreal labelW = std::min<qreal>(90.0, QFontMetricsF(tickFont).horizontalAdvance(label) + 18.0);
      if (lx - labelW < plotRect.left()) { break; }
      lx -= labelW;
      painter->fillRect(QRectF(lx, plotRect.top() - 14.0, 8.0, 8.0), seriesColor(idx, chart_.traces[idx].color));
      painter->setPen(textColor_);
      painter->drawText(QRectF(lx + 11.0, plotRect.top() - 16.0, labelW - 14.0, 13.0),
                        Qt::AlignLeft | Qt::AlignVCenter,
                        QFontMetricsF(tickFont).elidedText(label, Qt::ElideRight, labelW - 14.0));
    }
  }
}

QImage ChartView::rasterize(qreal devicePixelRatio) {
  const QRectF bounds = boundingRect();
  QImage image((bounds.size() * devicePixelRatio).toSize(), QImage::Format_ARGB32_Premultiplied);
  image.setDevicePixelRatio(devicePixelRatio);
  image.fill(backgroundColor_);
  if (chart_.traces.empty()) { return image; }
  QPainter canvas(&image);
  QPainter *painter = &canvas;
  painter->setRenderHint(QPainter::Antialiasing, true);

  qreal topPad = 12.0;
  if (!chart_.title.isEmpty()) {
    QFont titleFont = painter->font();
    titleFont.setPixelSize(12);
    titleFont.setWeight(QFont::DemiBold);
    painter->setFont(titleFont);
    painter->setPen(textColor_);
    painter->drawText(QRectF(8.0, 4.0, bounds.width() - 16.0, 18.0),
                      Qt::AlignHCenter | Qt::AlignVCenter,
                      QFontMetricsF(titleFont).elidedText(chart_.title, Qt::ElideRight, bounds.width() - 16.0));
    topPad = 26.0;
  }
  if (chart_.showLegend && chart_.traces.size() > 1 && chart_.traces.front().kind != OutputChartTrace::Kind::Pie) {
    topPad += 14.0;
  }

  if (chart_.traces.front().kind == OutputChartTrace::Kind::Pie) {
    paintPie(painter, bounds.adjusted(8.0, topPad, -8.0, -8.0));
    return image;
  }

  const qreal bottomPad = chart_.xAxisTitle.isEmpty() ? 22.0 : 36.0;
  const qreal leftPad = 46.0;
  const QRectF plotRect(leftPad, topPad, std::max<qreal>(1.0, bounds.width() - leftPad - 12.0),
                        std::max<qreal>(1.0, bounds.height() - topPad - bottomPad));
  paintCartesian(painter, plotRect);

  if (!chart_.xAxisTitle.isEmpty()) {
    QFont labelFont = painter->font();
    labelFont.setPixelSize(10);
    painter->setFont(labelFont);
    painter->setPen(textColor_);
    painter->drawText(QRectF(plotRect.left(), bounds.bottom() - 15.0, plotRect.width(), 14.0),
                      Qt::AlignHCenter | Qt::AlignVCenter, chart_.xAxisTitle);
  }
  return image;
}

} // namespace nodetool::outputviews
