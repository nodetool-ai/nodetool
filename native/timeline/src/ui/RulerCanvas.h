#pragma once

// The tick canvas of TimeRuler.tsx: minor and major ticks for the visible
// range, M:SS labels on the major ticks, the in/out range band behind them
// and a guide line per marker (the flags are QML items over it). It repaints only when the zoom, the
// scroll, the size or a colour changes, never on a playhead move (D30);
// `paintCount` lets a test check that.

#include "model/TimelineModel.h"
#include "wiring/RulerProviders.h"
#include <QJsonValue>
#include <QPointer>
#include <QColor>
#include <QFont>
#include <QSet>
#include <QStringList>
#include "ui/SceneLayerItem.h"
#include "markers/MarkerWindowModel.h"
#include <QVariantList>
#include <vector>
#include <QtQmlIntegration/qqmlintegration.h>

// UI thread only.
class RulerCanvas : public SceneLayerItem {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY changed)
    Q_PROPERTY(QString rulerMode READ rulerMode WRITE setRulerMode NOTIFY changed)
    Q_PROPERTY(QString gridDivision READ gridDivision WRITE setGridDivision NOTIFY changed)
    Q_PROPERTY(QVariantList ticks READ ticks NOTIFY changed)
    Q_PROPERTY(double msPerPx READ msPerPx WRITE setMsPerPx NOTIFY changed)
    Q_PROPERTY(double scrollLeftPx READ scrollLeftPx WRITE setScrollLeftPx NOTIFY changed)
    Q_PROPERTY(double fps READ fps WRITE setFps NOTIFY changed)
    Q_PROPERTY(QColor background READ background WRITE setBackground NOTIFY changed)
    Q_PROPERTY(QColor textColor READ textColor WRITE setTextColor NOTIFY changed)
    Q_PROPERTY(QColor tickColor READ tickColor WRITE setTickColor NOTIFY changed)
    Q_PROPERTY(QFont font READ font WRITE setFont NOTIFY changed)
    Q_PROPERTY(QColor markerColor READ markerColor WRITE setMarkerColor NOTIFY changed)
    Q_PROPERTY(QStringList selectedMarkerIds READ selectedMarkerIds WRITE setSelectedMarkerIds NOTIFY changed)
    Q_PROPERTY(QColor selectedBorderColor READ selectedBorderColor WRITE setSelectedBorderColor NOTIFY changed)
    Q_PROPERTY(double selectedBorderWidth READ selectedBorderWidth WRITE setSelectedBorderWidth NOTIFY changed)
    Q_PROPERTY(double flagWidth READ flagWidth WRITE setFlagWidth NOTIFY changed)
    Q_PROPERTY(double flagHeight READ flagHeight WRITE setFlagHeight NOTIFY changed)
    Q_PROPERTY(double flagY READ flagY WRITE setFlagY NOTIFY changed)
    // -1: not set.
    Q_PROPERTY(double rangeInMs READ rangeInMs WRITE setRangeInMs NOTIFY changed)
    Q_PROPERTY(double rangeOutMs READ rangeOutMs WRITE setRangeOutMs NOTIFY changed)
    // Lane grid mode: full-height bar lines only, every eighth bar in the strong color.
    Q_PROPERTY(bool laneGrid MEMBER m_laneGrid NOTIFY laneGridChanged)
    Q_PROPERTY(QColor strongTickColor MEMBER m_strongTick NOTIFY laneGridChanged)
    Q_PROPERTY(int paintCount READ paintCount NOTIFY painted)
    Q_PROPERTY(int labelCount READ labelCount NOTIFY painted)

public:
    explicit RulerCanvas(QQuickItem* parent = nullptr);

    TimelineModel* timeline() const { return m_timeline; }
    void setTimeline(TimelineModel* timeline);
    QString rulerMode() const { return m_rulerMode; }
    void setRulerMode(const QString& mode);
    QString gridDivision() const { return m_gridDivision; }
    void setGridDivision(const QString& division);
    QVariantList ticks() const;
    std::vector<nt::wiring::RulerTick> typedTicks() const;
    double msPerPx() const { return m_msPerPx; }
    void setMsPerPx(double v);
    double scrollLeftPx() const { return m_scrollLeftPx; }
    void setScrollLeftPx(double v);
    double fps() const { return m_fps; }
    void setFps(double v);
    QColor background() const { return m_background; }
    void setBackground(const QColor& c);
    QColor textColor() const { return m_text; }
    void setTextColor(const QColor& c);
    QColor tickColor() const { return m_tick; }
    void setTickColor(const QColor& c);
    QFont font() const { return m_font; }
    void setFont(const QFont& f);
    QColor markerColor() const { return m_marker; }
    void setMarkerColor(const QColor& c);
    QStringList selectedMarkerIds() const { return m_selectedMarkerIds; }
    void setSelectedMarkerIds(const QStringList& ids);
    QColor selectedBorderColor() const { return m_selectedBorderColor; }
    void setSelectedBorderColor(const QColor& c);
    double selectedBorderWidth() const { return m_selectedBorderWidth; }
    void setSelectedBorderWidth(double v);
    double flagWidth() const { return m_flagWidth; }
    void setFlagWidth(double v);
    double flagHeight() const { return m_flagHeight; }
    void setFlagHeight(double v);
    double flagY() const { return m_flagY; }
    void setFlagY(double v);
    double rangeInMs() const { return m_rangeInMs; }
    void setRangeInMs(double v);
    double rangeOutMs() const { return m_rangeOutMs; }
    void setRangeOutMs(double v);
    QVariantList markers() const { return m_timeline ? m_timeline->markers() : QVariantList{}; }
    int paintCount() const { return m_paintCount; }
    int labelCount() const { return m_labelCount; }

    void prepare() override;

signals:
    void laneGridChanged();
    void changed();
    void painted();

private:
    void changedValue();
    void timelineEdited();
    QJsonValue tempoKey() const;

    QPointer<TimelineModel> m_timeline;
    // The document fields the ticks read. An edit that leaves them alone does not repaint.
    QJsonValue m_tempoKey;
    bool m_dropFrameKey = false;
    QString m_rulerMode = QStringLiteral("time");
    QString m_gridDivision = QStringLiteral("beat");
    double m_msPerPx = 10.0;
    double m_scrollLeftPx = 0.0;
    double m_fps = 0.0;
    QColor m_background;
    QColor m_text;
    QColor m_tick;
    QFont m_font;
    QColor m_marker;
    QStringList m_selectedMarkerIds;
    QSet<QString> m_selectedMarkerSet;
    QColor m_selectedBorderColor;
    double m_selectedBorderWidth = 0.0;
    double m_flagWidth = 0.0;
    double m_flagHeight = 0.0;
    double m_flagY = 1.0;
    double m_rangeInMs = -1;
    double m_rangeOutMs = -1;
    bool m_laneGrid = false;
    QColor m_strongTick;
    MarkerWindowModel m_markerModel;
    int m_paintCount = 0;
    int m_labelCount = 0;
};
