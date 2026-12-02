#pragma once

#include <QColor>
#include <QList>
#include <QMetaType>
#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariantMap>
#include <vector>

namespace nodetool::node_editor {

// Value types for rich run outputs. RunOutputModel fills them on the UI thread,
// and QML takes them as typed properties. Each is a plain value with no shared state.

// A media reference. QML passes it to MediaResolver without reading it, so
// inline bytes are not converted to JavaScript values.
struct OutputLocator {
  Q_GADGET
  Q_PROPERTY(bool resolvable READ resolvable)
public:
  QVariantMap source;
  bool resolvable() const;
  bool operator==(const OutputLocator &) const = default;
};

struct OutputModel3D {
  Q_GADGET
  Q_PROPERTY(QString filename MEMBER filename)
  Q_PROPERTY(QString format MEMBER format)
  Q_PROPERTY(nodetool::node_editor::OutputLocator locator MEMBER locator)
public:
  QString filename;
  QString format;
  OutputLocator locator;
  bool operator==(const OutputModel3D &) const = default;
};

struct OutputDocument {
  Q_GADGET
  Q_PROPERTY(QString title MEMBER title)
  Q_PROPERTY(bool hasInlineText MEMBER hasInlineText)
  Q_PROPERTY(QString inlineText MEMBER inlineText)
  Q_PROPERTY(bool isPdf MEMBER isPdf)
  Q_PROPERTY(bool isBinary MEMBER isBinary)
  Q_PROPERTY(QString externalUrl MEMBER externalUrl)
  Q_PROPERTY(QString subtitle MEMBER subtitle)
  Q_PROPERTY(nodetool::node_editor::OutputLocator locator MEMBER locator)
public:
  QString title;
  bool hasInlineText = false;
  QString inlineText;
  bool isPdf = false;
  bool isBinary = false;
  QString externalUrl;
  QString subtitle;
  OutputLocator locator;
  bool operator==(const OutputDocument &) const = default;
};

struct OutputSketch {
  Q_GADGET
  Q_PROPERTY(QString name MEMBER name)
  Q_PROPERTY(int width MEMBER width)
  Q_PROPERTY(int height MEMBER height)
  Q_PROPERTY(QString previewUri MEMBER previewUri)
  Q_PROPERTY(QString meta MEMBER meta)
  Q_PROPERTY(QString summary MEMBER summary)
public:
  QString name;
  int width = 0;
  int height = 0;
  int layerCount = 0;
  int visibleLayerCount = 0;
  QString previewUri;
  QString meta;
  QString summary;
  bool operator==(const OutputSketch &) const = default;
};

struct OutputTimelineClip {
  Q_GADGET
  Q_PROPERTY(double startMs MEMBER startMs)
  Q_PROPERTY(double durationMs MEMBER durationMs)
public:
  double startMs = 0;
  double durationMs = 0;
  bool operator==(const OutputTimelineClip &) const = default;
};

struct OutputTimelineTrack {
  Q_GADGET
  Q_PROPERTY(QString name MEMBER name)
  Q_PROPERTY(QString kind MEMBER kind)
  Q_PROPERTY(QList<nodetool::node_editor::OutputTimelineClip> clips MEMBER clips)
public:
  QString name;
  QString kind;
  QList<OutputTimelineClip> clips;
  bool operator==(const OutputTimelineTrack &) const = default;
};

struct OutputTimeline {
  Q_GADGET
  Q_PROPERTY(QString name MEMBER name)
  Q_PROPERTY(double durationMs MEMBER durationMs)
  Q_PROPERTY(QList<nodetool::node_editor::OutputTimelineTrack> tracks MEMBER tracks)
  Q_PROPERTY(QString meta MEMBER meta)
  Q_PROPERTY(QString stats MEMBER stats)
  Q_PROPERTY(QString summary MEMBER summary)
public:
  QString name;
  double durationMs = 0;
  QList<OutputTimelineTrack> tracks;
  QString meta;
  QString stats;
  QString summary;
  bool operator==(const OutputTimeline &) const = default;
};

struct OutputChartTrace {
  enum class Kind { Line, Bar, Pie };
  Kind kind = Kind::Line;
  QString name;
  QString mode;
  bool fillToZero = false;
  bool horizontal = false;
  QColor color;
  QStringList categories;
  std::vector<double> xs;
  std::vector<double> ys;
  bool categoricalX = false;
  bool operator==(const OutputChartTrace &) const = default;
};

// A plotly_config reduced to the traces that ChartView draws.
struct OutputChart {
  Q_GADGET
  Q_PROPERTY(QString title MEMBER title)
public:
  QString title;
  QString xAxisTitle;
  QString yAxisTitle;
  bool stackedBars = false;
  bool showLegend = true;
  std::vector<OutputChartTrace> traces;
  static OutputChart fromConfig(const QVariantMap &config);
  bool operator==(const OutputChart &) const = default;
};

QString formatChartTick(double value);

} // namespace nodetool::node_editor
