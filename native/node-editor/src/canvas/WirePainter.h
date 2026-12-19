#pragma once

#include "CanvasStyle.h"

class QPainter;
class QRect;
class QSGGeometry;

namespace nodetool::canvas {
enum class WireLiveKind : quint8 {
  None = 0,
  Audio = 1,
  Gate = 2,
  Control = 3,
};

// Compact pill metadata rendered at the midpoint of an active live cable.
struct WireLiveBadge {
  QString text;
  QColor accent;
  WireLiveKind kind = WireLiveKind::None;
  float level = 0.0f;
  bool hot = false;
  bool active = true;
  bool operator==(const WireLiveBadge &) const = default;
};

// Value state built on the UI thread and copied into software render nodes
// during scene graph sync. Endpoints and the hit stroke use the painter's local
// coordinates.
struct WirePaintState {
  QPointF out;
  QPointF in;
  QColor sourceColor;
  QColor targetColor;
  double zoom = 1;
  double animationPhase = 0;
  int counter = 0;
  WireLiveKind liveKind = WireLiveKind::None;
  float liveIntensity = 0.0f;
  bool liveHot = false;
  bool visible = true;
  bool control = false;
  bool draft = false;
  bool draftFromOutput = false;
  bool selected = false;
  bool endpointSelected = false;
  bool hovered = false;
  bool bypassed = false;
  bool streaming = false;
  bool flowing = false;
  bool messageSent = false;
  bool connecting = false;
  bool animationActive = false;
  bool operator==(const WirePaintState &) const = default;
};

// Stateless painter reading only its value arguments. Safe to call from
// software QSGRenderNode::render() as well as UI-thread rasterization.
class WirePainter {
public:
  // Zoom LOD floor below which live cable value pills hide cleanly while cable
  // signal glow/brightness stays visible at all zoom levels.
  static constexpr double livePillMinZoom = 0.55;

  static void paint(QPainter *painter, const CanvasTheme &theme, const WirePaintState &state);
  // Overload accepting an optional pre-resolved device-pixel clip rectangle to
  // avoid repeated clip queries when painting many wires in one software batch.
  static void paint(QPainter *painter, const CanvasTheme &theme, const WirePaintState &state, const QRect *deviceClip);
  // Populates a ColoredPoint2D DrawTriangles geometry (UnsignedShortType) in
  // scene coordinates with analytic edge antialiasing of width `feather`
  // (in scene units, typically 1 / (zoom * dpr)).
  static void buildGeometry(QSGGeometry &geometry, const CanvasTheme &theme, const WirePaintState &state,
                            double feather);
  static QPainterPath hitStroke(const WirePaintState &state);
  // The centre line that paint() strokes, empty for a hidden wire.
  static QPainterPath path(const WirePaintState &state);
  // Midpoint along the cable Bezier curve (t = 0.5) for live pill placement.
  static QPointF midpoint(const WirePaintState &state);

  static WireLiveKind classifyLiveWire(bool isAudio, const QString &sourceHandle, const QString &targetHandle);
  static float computeLiveIntensity(WireLiveKind kind, float value, float peak, float rms,
                                    const QString &sourceHandle, const QString &targetHandle);
  static QString formatLiveValue(bool isAudio, float value, float peak, float rms,
                                 const QString &sourceHandle, const QString &targetHandle);
  static QSizeF liveValueBadgeSize(const CanvasTheme &theme, const WireLiveBadge &badge);
  static void paintLiveValueBadge(QPainter *painter, const CanvasTheme &theme, const QRectF &rect,
                                  const WireLiveBadge &badge);
};
} // namespace nodetool::canvas
