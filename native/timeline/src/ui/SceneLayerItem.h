#pragma once
#include <QQuickItem>
#include <QColor>
#include <QFont>
#include <QImage>
#include <QHash>
#include <QtQmlIntegration/qqmlintegration.h>
#include <vector>

// GUI thread prepares immutable drawing commands in polish. Only blocked-GUI
// updatePaintNode publishes them. Scene-graph nodes own all render resources.
class SceneLayerItem : public QQuickItem {
    Q_OBJECT
    QML_ANONYMOUS
public:
    explicit SceneLayerItem(QQuickItem* parent = nullptr);
    Q_INVOKABLE void requestPaint();
protected:
    virtual void prepare() = 0; // GUI thread only, may query models and fonts.
    void updatePolish() override;
    QSGNode* updatePaintNode(QSGNode*, UpdatePaintNodeData*) override;
    void itemChange(ItemChange, const ItemChangeData&) override;
    void geometryChange(const QRectF&, const QRectF&) override;
    void rect(const QRectF&, const QColor&);
    void triangle(QPointF, QPointF, QPointF, const QColor&);
    void line(QPointF, QPointF, const QColor&, double thickness = 1);
    void circle(QPointF, double radius, const QColor&);
    // A rectangle with rounded corners; with topOnly the bottom corners stay square.
    void roundedRect(const QRectF&, double radius, const QColor&, bool topOnly = false);
    void label(const QString&, QPointF, const QFont&, const QColor&, bool vertical = false);
private:
    struct PremulColor {
        uchar pr = 0, pg = 0, pb = 0, pa = 0;
        QRgb rgba = 0;
        static PremulColor from(const QColor& c);
    };
    struct Vertex { float x, y; PremulColor color; };
    struct Label { QString key; QImage image; QRectF rect; bool vertical; };
    std::vector<Vertex> m_vertices;
    std::vector<Label> m_labels;
    QHash<QString, QImage> m_text;
    QFont m_lastFont;
    QString m_lastFontKey;
    QColor m_lastColor;
    QString m_lastColorKey;
    qreal m_dpr = 1;
    bool m_dirty = true;
};
