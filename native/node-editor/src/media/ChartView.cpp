#include "ChartView.h"

#include <QFontMetricsF>
#include <QPainter>
#include <QPainterPath>
#include <QtMath>
#include <algorithm>
#include <cmath>
#include <limits>

namespace nodetool::node_editor {
namespace {

bool toFiniteDouble(const QVariant &v, double &out) {
  if (!v.isValid() || v.isNull()) { return false; }
  bool ok = false;
  const double d = v.toDouble(&ok);
  if (!ok || !std::isfinite(d)) { return false; }
  out = d;
  return true;
}

QString extractLayoutTitle(const QVariant &raw) {
  if (raw.metaType() == QMetaType::fromType<QString>()) { return raw.toString().trimmed(); }
  return raw.toMap().value(QStringLiteral("text")).toString().trimmed();
}

QColor parseColorHint(const QVariant &raw) {
  if (raw.metaType() == QMetaType::fromType<QString>()) {
    const QColor c(raw.toString());
    if (c.isValid()) { return c; }
  }
  return {};
}

QString formatTick(double value) {
  if (std::abs(value) < 1e-9) { return QStringLiteral("0"); }
  if (std::abs(value) >= 1000000.0) { return QString::number(value / 1000000.0, 'g', 3) + QStringLiteral("M"); }
  if (std::abs(value) >= 10000.0) { return QString::number(value / 1000.0, 'g', 3) + QStringLiteral("k"); }
  return QString::number(value, 'g', 4);
}

} // namespace

ChartView::ChartView(QQuickItem *parent) : QQuickPaintedItem(parent) {
  setAntialiasing(true);
  connect(this, &QQuickItem::widthChanged, this, [this] { update(); });
  connect(this, &QQuickItem::heightChanged, this, [this] { update(); });
}

void ChartView::setConfig(const QVariantMap &config) {
  if (config_ == config) { return; }
  config_ = config;
  rebuild();
  emit configChanged();
  update();
}

void ChartView::setBackgroundColor(const QColor &color) {
  if (backgroundColor_ == color) { return; }
  backgroundColor_ = color;
  emit styleChanged();
  update();
}

void ChartView::setGridColor(const QColor &color) {
  if (gridColor_ == color) { return; }
  gridColor_ = color;
  emit styleChanged();
  update();
}

void ChartView::setAxisColor(const QColor &color) {
  if (axisColor_ == color) { return; }
  axisColor_ = color;
  emit styleChanged();
  update();
}

void ChartView::setTextColor(const QColor &color) {
  if (textColor_ == color) { return; }
  textColor_ = color;
  emit styleChanged();
  update();
}

void ChartView::setPaletteColors(const QVariantList &colors) {
  if (paletteColors_ == colors) { return; }
  paletteColors_ = colors;
  emit styleChanged();
  update();
}

QColor ChartView::seriesColor(size_t index, const QColor &explicitColor) const {
  if (explicitColor.isValid()) { return explicitColor; }
  if (!paletteColors_.isEmpty()) {
    const QColor c = paletteColors_[qsizetype(index % size_t(paletteColors_.size()))].value<QColor>();
    if (c.isValid()) { return c; }
  }
  static const QList<QColor> defaults{
      QColor(116, 158, 255), QColor(86, 204, 157), QColor(245, 166, 35),
      QColor(235, 107, 134), QColor(168, 130, 255), QColor(79, 195, 247)};
  return defaults[qsizetype(index % size_t(defaults.size()))];
}

void ChartView::rebuild() {
  traces_.clear();
  title_.clear();
  xAxisTitle_.clear();
  yAxisTitle_.clear();
  stackedBars_ = false;
  showLegend_ = true;

  const auto layout = config_.value(QStringLiteral("layout")).toMap();
  title_ = extractLayoutTitle(layout.value(QStringLiteral("title")));
  xAxisTitle_ = extractLayoutTitle(layout.value(QStringLiteral("xaxis")).toMap().value(QStringLiteral("title")));
  yAxisTitle_ = extractLayoutTitle(layout.value(QStringLiteral("yaxis")).toMap().value(QStringLiteral("title")));
  stackedBars_ = layout.value(QStringLiteral("barmode")).toString().toLower() == QLatin1String("stack");
  if (layout.contains(QStringLiteral("showlegend"))) {
    showLegend_ = layout.value(QStringLiteral("showlegend")).toBool();
  }

  const auto data = config_.value(QStringLiteral("data")).toList();
  for (qsizetype i = 0; i < std::min<qsizetype>(data.size(), 16); ++i) {
    const auto raw = data[i].toMap();
    const auto rawType = raw.value(QStringLiteral("type")).toString().toLower();
    const auto type = rawType.isEmpty() ? QStringLiteral("scatter") : rawType;
    Trace trace;
    trace.name = raw.value(QStringLiteral("name")).toString();
    trace.mode = raw.value(QStringLiteral("mode")).toString().toLower();
    trace.fillToZero = raw.value(QStringLiteral("fill")).toString().startsWith(QLatin1String("to"));
    trace.horizontal = raw.value(QStringLiteral("orientation")).toString().toLower() == QLatin1String("h");
    trace.color = parseColorHint(raw.value(QStringLiteral("marker")).toMap().value(QStringLiteral("color")));
    if (!trace.color.isValid()) {
      trace.color = parseColorHint(raw.value(QStringLiteral("line")).toMap().value(QStringLiteral("color")));
    }

    if (type == QLatin1String("pie")) {
      trace.kind = TraceKind::Pie;
      const auto values = raw.value(QStringLiteral("values")).toList();
      const auto labels = raw.value(QStringLiteral("labels")).toList();
      for (qsizetype j = 0; j < std::min<qsizetype>(values.size(), 64); ++j) {
        double val = 0.0;
        if (!toFiniteDouble(values[j], val) || val < 0.0) { continue; }
        trace.ys.push_back(val);
        trace.categories.append(j < labels.size() ? labels[j].toString() : QString::number(j + 1));
      }
      if (!trace.ys.empty()) { traces_.push_back(std::move(trace)); }
      continue;
    }

    if (type == QLatin1String("histogram")) {
      trace.kind = TraceKind::Bar;
      std::vector<double> samples;
      const auto xs = raw.value(QStringLiteral("x")).toList();
      const auto source = xs.isEmpty() ? raw.value(QStringLiteral("y")).toList() : xs;
      for (qsizetype j = 0; j < std::min<qsizetype>(source.size(), 4096); ++j) {
        double v = 0.0;
        if (toFiniteDouble(source[j], v)) { samples.push_back(v); }
      }
      if (!samples.empty()) {
        const auto [minIt, maxIt] = std::minmax_element(samples.begin(), samples.end());
        const double minV = *minIt;
        const double maxV = *maxIt;
        const int bins = std::clamp(int(std::ceil(std::sqrt(double(samples.size())))), 4, 20);
        std::vector<int> counts(size_t(bins), 0);
        const double span = maxV - minV;
        for (const double v : samples) {
          const int b = span > 1e-12 ? std::clamp(int(std::floor((v - minV) / span * bins)), 0, bins - 1) : 0;
          ++counts[size_t(b)];
        }
        trace.categoricalX = true;
        for (int b = 0; b < bins; ++b) {
          const double edge = minV + (span * b) / bins;
          trace.categories.append(formatTick(edge));
          trace.xs.push_back(double(b));
          trace.ys.push_back(double(counts[size_t(b)]));
        }
        traces_.push_back(std::move(trace));
      }
      continue;
    }

    if (type == QLatin1String("bar")) {
      trace.kind = TraceKind::Bar;
    } else if (type == QLatin1String("scatter") || type == QLatin1String("scattergl") || type == QLatin1String("line")) {
      trace.kind = TraceKind::Line;
      if (trace.mode.isEmpty()) { trace.mode = QStringLiteral("lines+markers"); }
    } else {
      continue;
    }

    const auto xList = raw.value(QStringLiteral("x")).toList();
    const auto yList = raw.value(QStringLiteral("y")).toList();
    const auto &catSource = trace.horizontal ? yList : xList;
    const auto &valSource = trace.horizontal ? xList : yList;
    if (valSource.isEmpty()) { continue; }

    bool allNumericCat = !catSource.isEmpty();
    for (qsizetype j = 0; j < std::min<qsizetype>(catSource.size(), 1000) && allNumericCat; ++j) {
      double dummy = 0.0;
      if (!toFiniteDouble(catSource[j], dummy)) { allNumericCat = false; }
    }
    trace.categoricalX = (!allNumericCat && !catSource.isEmpty()) || trace.kind == TraceKind::Bar;

    const qsizetype count = std::min<qsizetype>(valSource.size(), 1000);
    for (qsizetype j = 0; j < count; ++j) {
      double yv = 0.0;
      if (!toFiniteDouble(valSource[j], yv)) { continue; }
      double xv = double(j);
      if (j < catSource.size()) {
        if (trace.categoricalX) {
          trace.categories.append(catSource[j].toString());
        } else {
          toFiniteDouble(catSource[j], xv);
        }
      } else if (trace.categoricalX) {
        trace.categories.append(QString::number(j + 1));
      }
      trace.xs.push_back(xv);
      trace.ys.push_back(yv);
    }
    if (!trace.ys.empty()) { traces_.push_back(std::move(trace)); }
  }
}

void ChartView::paintPie(QPainter *painter, const QRectF &plotRect) const {
  const auto &trace = traces_.front();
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

  if (legendRight && showLegend_) {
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
  for (const auto &t : traces_) {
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

  if (stackedBars_) {
    QHash<int, double> posSums;
    QHash<int, double> negSums;
    for (const auto &t : traces_) {
      if (t.kind == TraceKind::Bar) {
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

  for (const auto &t : traces_) {
    if (t.kind == TraceKind::Bar) { hasBar = true; }
    for (const double x : t.xs) {
      minX = std::min(minX, x);
      maxX = std::max(maxX, x);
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
  if (minX >= maxX) {
    minX -= 1.0;
    maxX += 1.0;
  }
  if (minY >= maxY) {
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
                      Qt::AlignRight | Qt::AlignVCenter, formatTick(val));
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
                        Qt::AlignHCenter | Qt::AlignTop, formatTick(val));
    }
  }

  // Draw bar traces first, then line/scatter traces.
  int barTraceCount = 0;
  for (const auto &t : traces_) {
    if (t.kind == TraceKind::Bar) { ++barTraceCount; }
  }
  int barOrdinal = 0;
  QHash<int, double> stackPos;
  QHash<int, double> stackNeg;

  painter->save();
  painter->setClipRect(plotRect.adjusted(-2.0, -2.0, 2.0, 2.0));

  for (size_t idx = 0; idx < traces_.size(); ++idx) {
    const auto &t = traces_[idx];
    const QColor color = seriesColor(idx, t.color);

    if (t.kind == TraceKind::Bar) {
      const qreal groupWidth = anyCategorical && !allCategories.isEmpty()
                                   ? (plotRect.width() / qreal(allCategories.size())) * 0.72
                                   : std::max<qreal>(6.0, plotRect.width() / qreal(std::max<size_t>(t.ys.size(), 1)) * 0.68);
      const qreal barWidth = stackedBars_ ? groupWidth : groupWidth / qreal(std::max(1, barTraceCount));
      for (size_t j = 0; j < t.ys.size(); ++j) {
        const double xKey = anyCategorical && j < size_t(t.categories.size())
                                ? double(allCategories.indexOf(t.categories[qsizetype(j)]))
                                : t.xs[j];
        const qreal center = mapX(xKey);
        const qreal left = stackedBars_ ? center - barWidth / 2.0
                                        : center - groupWidth / 2.0 + barWidth * qreal(barOrdinal);
        double baseVal = 0.0;
        if (stackedBars_) {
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
                              : t.xs[j];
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
  if (showLegend_ && traces_.size() > 1) {
    qreal lx = plotRect.right();
    for (size_t idx = traces_.size(); idx-- > 0;) {
      const QString label = traces_[idx].name.isEmpty() ? QStringLiteral("Series %1").arg(idx + 1) : traces_[idx].name;
      const qreal labelW = std::min<qreal>(90.0, QFontMetricsF(tickFont).horizontalAdvance(label) + 18.0);
      if (lx - labelW < plotRect.left()) { break; }
      lx -= labelW;
      painter->fillRect(QRectF(lx, plotRect.top() - 14.0, 8.0, 8.0), seriesColor(idx, traces_[idx].color));
      painter->setPen(textColor_);
      painter->drawText(QRectF(lx + 11.0, plotRect.top() - 16.0, labelW - 14.0, 13.0),
                        Qt::AlignLeft | Qt::AlignVCenter,
                        QFontMetricsF(tickFont).elidedText(label, Qt::ElideRight, labelW - 14.0));
    }
  }
}

void ChartView::paint(QPainter *painter) {
  const QRectF bounds = boundingRect();
  if (bounds.width() <= 1.0 || bounds.height() <= 1.0) { return; }
  painter->setRenderHint(QPainter::Antialiasing, true);
  painter->fillRect(bounds, backgroundColor_);
  if (traces_.empty()) { return; }

  qreal topPad = 12.0;
  if (!title_.isEmpty()) {
    QFont titleFont = painter->font();
    titleFont.setPixelSize(12);
    titleFont.setWeight(QFont::DemiBold);
    painter->setFont(titleFont);
    painter->setPen(textColor_);
    painter->drawText(QRectF(8.0, 4.0, bounds.width() - 16.0, 18.0),
                      Qt::AlignHCenter | Qt::AlignVCenter,
                      QFontMetricsF(titleFont).elidedText(title_, Qt::ElideRight, bounds.width() - 16.0));
    topPad = 26.0;
  }
  if (showLegend_ && traces_.size() > 1 && traces_.front().kind != TraceKind::Pie) {
    topPad += 14.0;
  }

  if (traces_.front().kind == TraceKind::Pie) {
    paintPie(painter, bounds.adjusted(8.0, topPad, -8.0, -8.0));
    return;
  }

  const qreal bottomPad = xAxisTitle_.isEmpty() ? 22.0 : 36.0;
  const qreal leftPad = 46.0;
  const QRectF plotRect(leftPad, topPad, std::max<qreal>(1.0, bounds.width() - leftPad - 12.0),
                        std::max<qreal>(1.0, bounds.height() - topPad - bottomPad));
  paintCartesian(painter, plotRect);

  if (!xAxisTitle_.isEmpty()) {
    QFont labelFont = painter->font();
    labelFont.setPixelSize(10);
    painter->setFont(labelFont);
    painter->setPen(textColor_);
    painter->drawText(QRectF(plotRect.left(), bounds.bottom() - 15.0, plotRect.width(), 14.0),
                      Qt::AlignHCenter | Qt::AlignVCenter, xAxisTitle_);
  }
}

} // namespace nodetool::node_editor
