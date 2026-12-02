#include "OutputValues.h"

#include <algorithm>
#include <cmath>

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

} // namespace

bool OutputLocator::resolvable() const {
  const auto data = source.value(QStringLiteral("data"));
  return !source.value(QStringLiteral("uri")).toString().isEmpty()
      || !source.value(QStringLiteral("asset_id")).toString().isEmpty()
      || (data.isValid() && !data.isNull() && (data.metaType() != QMetaType::fromType<QString>() || !data.toString().isEmpty()));
}

QString formatChartTick(double value) {
  if (std::abs(value) < 1e-9) { return QStringLiteral("0"); }
  if (std::abs(value) >= 1000000.0) { return QString::number(value / 1000000.0, 'g', 3) + QStringLiteral("M"); }
  if (std::abs(value) >= 10000.0) { return QString::number(value / 1000.0, 'g', 3) + QStringLiteral("k"); }
  return QString::number(value, 'g', 4);
}

OutputChart OutputChart::fromConfig(const QVariantMap &config) {
  OutputChart chart;
  const auto layout = config.value(QStringLiteral("layout")).toMap();
  chart.title = extractLayoutTitle(layout.value(QStringLiteral("title")));
  chart.xAxisTitle = extractLayoutTitle(layout.value(QStringLiteral("xaxis")).toMap().value(QStringLiteral("title")));
  chart.yAxisTitle = extractLayoutTitle(layout.value(QStringLiteral("yaxis")).toMap().value(QStringLiteral("title")));
  chart.stackedBars = layout.value(QStringLiteral("barmode")).toString().toLower() == QLatin1String("stack");
  if (layout.contains(QStringLiteral("showlegend"))) {
    chart.showLegend = layout.value(QStringLiteral("showlegend")).toBool();
  }

  const auto data = config.value(QStringLiteral("data")).toList();
  for (qsizetype i = 0; i < std::min<qsizetype>(data.size(), 16); ++i) {
    const auto raw = data[i].toMap();
    const auto rawType = raw.value(QStringLiteral("type")).toString().toLower();
    const auto type = rawType.isEmpty() ? QStringLiteral("scatter") : rawType;
    OutputChartTrace trace;
    trace.name = raw.value(QStringLiteral("name")).toString();
    trace.mode = raw.value(QStringLiteral("mode")).toString().toLower();
    trace.fillToZero = raw.value(QStringLiteral("fill")).toString().startsWith(QLatin1String("to"));
    trace.horizontal = raw.value(QStringLiteral("orientation")).toString().toLower() == QLatin1String("h");
    trace.color = parseColorHint(raw.value(QStringLiteral("marker")).toMap().value(QStringLiteral("color")));
    if (!trace.color.isValid()) {
      trace.color = parseColorHint(raw.value(QStringLiteral("line")).toMap().value(QStringLiteral("color")));
    }

    if (type == QLatin1String("pie")) {
      trace.kind = OutputChartTrace::Kind::Pie;
      const auto values = raw.value(QStringLiteral("values")).toList();
      const auto labels = raw.value(QStringLiteral("labels")).toList();
      for (qsizetype j = 0; j < std::min<qsizetype>(values.size(), 64); ++j) {
        double val = 0.0;
        if (!toFiniteDouble(values[j], val) || val < 0.0) { continue; }
        trace.ys.push_back(val);
        trace.categories.append(j < labels.size() ? labels[j].toString() : QString::number(j + 1));
      }
      if (!trace.ys.empty()) { chart.traces.push_back(std::move(trace)); }
      continue;
    }

    if (type == QLatin1String("histogram")) {
      trace.kind = OutputChartTrace::Kind::Bar;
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
          trace.categories.append(formatChartTick(edge));
          trace.xs.push_back(double(b));
          trace.ys.push_back(double(counts[size_t(b)]));
        }
        chart.traces.push_back(std::move(trace));
      }
      continue;
    }

    if (type == QLatin1String("bar")) {
      trace.kind = OutputChartTrace::Kind::Bar;
    } else if (type == QLatin1String("scatter") || type == QLatin1String("scattergl") || type == QLatin1String("line")) {
      trace.kind = OutputChartTrace::Kind::Line;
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
    trace.categoricalX = (!allNumericCat && !catSource.isEmpty()) || trace.kind == OutputChartTrace::Kind::Bar;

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
    if (!trace.ys.empty()) { chart.traces.push_back(std::move(trace)); }
  }
  return chart;
}

} // namespace nodetool::node_editor
