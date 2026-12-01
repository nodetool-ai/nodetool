#include "SceneLayerItem.h"
#include <QQuickWindow>
#include <QSGGeometryNode>
#include <QSGVertexColorMaterial>
#include <QSGImageNode>
#include <QSGTexture>
#include <QSGRendererInterface>
#include <QSGTransformNode>
#include <QPainter>
#include <QFontMetricsF>
#include <QThread>
#include <algorithm>
#include <array>
#include <cmath>
#include <memory>
#include <unordered_map>

namespace {
constexpr double kPi = 3.14159265358979323846;

struct UnitPoint { double c, s; };

const std::array<UnitPoint, 21>& circleUnitTable() {
    static const auto table = [] {
        std::array<UnitPoint, 21> t{};
        for (int i = 0; i <= 20; ++i) {
            const double a = i * kPi / 10.0;
            t[static_cast<std::size_t>(i)] = {std::cos(a), std::sin(a)};
        }
        return t;
    }();
    return table;
}

const std::array<UnitPoint, 7>& quarterUnitTable() {
    static const auto table = [] {
        std::array<UnitPoint, 7> t{};
        for (int i = 0; i <= 6; ++i) {
            const double a = i * (kPi / 2.0) / 6.0;
            t[static_cast<std::size_t>(i)] = {std::cos(a), std::sin(a)};
        }
        return t;
    }();
    return table;
}

// Render thread only. Children borrow textures and die before the RAII owners.
struct LayerNode : QSGNode {
    LayerNode() = default;
    LayerNode(const LayerNode&) = delete;
    LayerNode& operator=(const LayerNode&) = delete;
    LayerNode(LayerNode&&) = delete;
    LayerNode& operator=(LayerNode&&) = delete;
    std::unordered_map<QString, std::unique_ptr<QSGTexture>> textureCache;
    qreal cachedDpr = 0;
    std::vector<std::unique_ptr<QSGTexture>> transientTextures;
    void clearChildren() {
        while (firstChild()) {
            auto child = std::unique_ptr<QSGNode>(firstChild());
            removeChildNode(child.get());
        }
    }
    ~LayerNode() override { clearChildren(); }
};
}

SceneLayerItem::PremulColor SceneLayerItem::PremulColor::from(const QColor& c) {
    const double a = c.alphaF();
    return {
        static_cast<uchar>(std::lround(c.red() * a)),
        static_cast<uchar>(std::lround(c.green() * a)),
        static_cast<uchar>(std::lround(c.blue() * a)),
        static_cast<uchar>(c.alpha()),
        c.rgba(),
    };
}

SceneLayerItem::SceneLayerItem(QQuickItem* parent) : QQuickItem(parent) { setFlag(ItemHasContents); setClip(true); }
void SceneLayerItem::itemChange(ItemChange change,const ItemChangeData& data) {
    QQuickItem::itemChange(change,data);
    if (change==ItemDevicePixelRatioHasChanged || change==ItemSceneChange) { requestPaint(); }
}
void SceneLayerItem::requestPaint() { polish(); update(); }
void SceneLayerItem::geometryChange(const QRectF& next, const QRectF& old) {
    QQuickItem::geometryChange(next, old);
    if (next.size() != old.size()) { requestPaint(); }
}
void SceneLayerItem::rect(const QRectF& r, const QColor& color) {
    if (r.width() <= 0 || r.height() <= 0 || !color.alpha()) { return; }
    const auto pm = PremulColor::from(color);
    const float x0 = float(r.left()), y0 = float(r.top());
    const float x1 = float(r.right()), y1 = float(r.bottom());
    m_vertices.push_back({x0, y0, pm});
    m_vertices.push_back({x1, y0, pm});
    m_vertices.push_back({x0, y1, pm});
    m_vertices.push_back({x1, y0, pm});
    m_vertices.push_back({x1, y1, pm});
    m_vertices.push_back({x0, y1, pm});
}
void SceneLayerItem::triangle(QPointF a, QPointF b, QPointF c, const QColor& color) {
    if (!color.alpha()) { return; }
    const auto pm = PremulColor::from(color);
    m_vertices.push_back({float(a.x()), float(a.y()), pm});
    m_vertices.push_back({float(b.x()), float(b.y()), pm});
    m_vertices.push_back({float(c.x()), float(c.y()), pm});
}
void SceneLayerItem::line(QPointF a, QPointF b, const QColor& color, double thickness) {
    if (!color.alpha()) { return; }
    const auto d = b-a;
    const double length = std::hypot(d.x(),d.y());
    if (length <= 0) { return; }
    const auto pm = PremulColor::from(color);
    const QPointF n(-d.y()*thickness/(2*length),d.x()*thickness/(2*length));
    for (const auto& p : {a+n,b+n,a-n,b+n,b-n,a-n}) { m_vertices.push_back({float(p.x()),float(p.y()),pm}); }
}
void SceneLayerItem::circle(QPointF center, double radius, const QColor& color) {
    if (radius <= 0 || !color.alpha()) { return; }
    const auto pm = PremulColor::from(color);
    const auto& t = circleUnitTable();
    const float cx = float(center.x()), cy = float(center.y());
    for (int i = 0; i < 20; ++i) {
        const auto& u0 = t[static_cast<std::size_t>(i)];
        const auto& u1 = t[static_cast<std::size_t>(i + 1)];
        m_vertices.push_back({cx, cy, pm});
        m_vertices.push_back({float(center.x() + u0.c * radius), float(center.y() + u0.s * radius), pm});
        m_vertices.push_back({float(center.x() + u1.c * radius), float(center.y() + u1.s * radius), pm});
    }
}
void SceneLayerItem::roundedRect(const QRectF& r, double radius, const QColor& color, bool topOnly) {
    if (r.width() <= 0 || r.height() <= 0 || !color.alpha()) { return; }
    radius = std::min({radius, r.width() / 2, topOnly ? r.height() : r.height() / 2});
    if (radius <= 0) { rect(r, color); return; }
    const double bottomRadius = topOnly ? 0 : radius;
    // The middle column, then the left and right columns between the corners.
    rect({r.left() + radius, r.top(), r.width() - 2 * radius, r.height()}, color);
    rect({r.left(), r.top() + radius, radius, r.height() - radius - bottomRadius}, color);
    rect({r.right() - radius, r.top() + radius, radius, r.height() - radius - bottomRadius}, color);
    const auto pm = PremulColor::from(color);
    const auto& q = quarterUnitTable();
    const auto corner = [&](QPointF center, double sx, double sy) {
        const float cx = float(center.x()), cy = float(center.y());
        for (int i = 0; i < 6; ++i) {
            const auto& u0 = q[static_cast<std::size_t>(i)];
            const auto& u1 = q[static_cast<std::size_t>(i + 1)];
            m_vertices.push_back({cx, cy, pm});
            m_vertices.push_back({float(center.x() + sx * u0.c * radius), float(center.y() + sy * u0.s * radius), pm});
            m_vertices.push_back({float(center.x() + sx * u1.c * radius), float(center.y() + sy * u1.s * radius), pm});
        }
    };
    corner({r.left() + radius, r.top() + radius}, -1.0, -1.0);
    corner({r.right() - radius, r.top() + radius}, 1.0, -1.0);
    if (!topOnly) {
        corner({r.right() - radius, r.bottom() - radius}, 1.0, 1.0);
        corner({r.left() + radius, r.bottom() - radius}, -1.0, 1.0);
    }
}
void SceneLayerItem::label(const QString& value, QPointF origin, const QFont& font, const QColor& color, bool vertical) {
    if (value.isEmpty()) { return; }
    if (m_lastFontKey.isEmpty() || font != m_lastFont) {
        m_lastFont = font;
        m_lastFontKey = font.toString();
    }
    if (m_lastColorKey.isEmpty() || color != m_lastColor) {
        m_lastColor = color;
        m_lastColorKey = color.name(QColor::HexArgb);
    }
    QString key;
    key.reserve(m_lastFontKey.size() + value.size() + m_lastColorKey.size() + 2);
    key.append(m_lastFontKey);
    key.append(QChar(0));
    key.append(value);
    key.append(QChar(0));
    key.append(m_lastColorKey);
    auto it=m_text.constFind(key);
    if (it==m_text.cend()) {
        const QFontMetricsF fm(font);
        QImage image(QSize(int(std::ceil(fm.horizontalAdvance(value)))+2,int(std::ceil(fm.height()))+2)*m_dpr,QImage::Format_ARGB32_Premultiplied);
        image.setDevicePixelRatio(m_dpr); image.fill(Qt::transparent);
        { QPainter painter(&image); painter.setFont(font); painter.setPen(color); painter.drawText(QPointF(0,1+fm.ascent()),value); }
        it=m_text.insert(key,image);
    }
    m_labels.push_back({std::move(key),*it,QRectF(origin,it->deviceIndependentSize()),vertical});
}
void SceneLayerItem::updatePolish() {
    Q_ASSERT(QThread::currentThread()==thread());
    const qreal dpr=window()?window()->effectiveDevicePixelRatio():1;
    if (dpr!=m_dpr) { m_dpr=dpr; m_text.clear(); }
    // Bound label cache even when the ruler visits a long sequence.
    if (m_text.size()>1024) { m_text.clear(); }
    m_vertices.clear(); m_labels.clear(); prepare(); m_dirty=true;
}
QSGNode* SceneLayerItem::updatePaintNode(QSGNode* old, UpdatePaintNodeData*) {
    std::unique_ptr<LayerNode> node(static_cast<LayerNode*>(old));
    if (!window() || width()<=0 || height()<=0) { return nullptr; }
    if (node && !m_dirty) { return node.release(); }
    const bool isSoftware = window()->rendererInterface()->graphicsApi()==QSGRendererInterface::Software;
    // Software renderer caches renderables per root node; return a fresh root node there.
    if (isSoftware || !node) { node=std::make_unique<LayerNode>(); }
    else {
        // Destroy all child image/geometry nodes before mutating texture ownership.
        node->clearChildren();
        node->transientTextures.clear();
        if (node->cachedDpr != m_dpr || node->textureCache.size() > 512) {
            node->textureCache.clear();
            node->cachedDpr = m_dpr;
        }
    }
    const auto attachTexture=[&](QSGTexture* texture,const QRectF& rect,bool vertical) {
        auto child=std::unique_ptr<QSGImageNode>(window()->createImageNode());
        if (!texture || !child) { return; }
        child->setTexture(texture);
        child->setRect(vertical?QRectF(QPointF(),rect.size()):rect);
        if (vertical) {
            auto transform=std::make_unique<QSGTransformNode>(); QMatrix4x4 matrix;
            matrix.translate(float(rect.x()),float(rect.y())); matrix.rotate(-90,0,0,1); transform->setMatrix(matrix);
            transform->appendChildNode(child.release()); node->appendChildNode(transform.release());
        } else { node->appendChildNode(child.release()); }
    };
    if (isSoftware) {
        // Qt's software renderer does not render custom geometry. As in
        // NoteLayerItem, the render thread owns this bounded fallback image.
        QImage image(QSize(int(std::ceil(width())),int(std::ceil(height())))*m_dpr,QImage::Format_ARGB32_Premultiplied);
        image.setDevicePixelRatio(m_dpr); image.fill(Qt::transparent);
        { QPainter painter(&image); painter.setPen(Qt::NoPen);
          for (std::size_t i=0;i+2<m_vertices.size();i+=3) {
              const auto& a=m_vertices[i]; const auto& b=m_vertices[i+1]; const auto& c=m_vertices[i+2];
              const QPointF points[]={{a.x,a.y},{b.x,b.y},{c.x,c.y}};
              painter.setBrush(QColor::fromRgba(a.color.rgba)); painter.drawPolygon(points,3);
          }
        }
        auto texture=std::unique_ptr<QSGTexture>(window()->createTextureFromImage(image));
        if (texture) {
            attachTexture(texture.get(),QRectF(QPointF(),image.deviceIndependentSize()),false);
            node->transientTextures.push_back(std::move(texture));
        }
    } else if (!m_vertices.empty()) {
        auto child=std::make_unique<QSGGeometryNode>();
        auto geometry=std::make_unique<QSGGeometry>(QSGGeometry::defaultAttributes_ColoredPoint2D(),int(m_vertices.size()));
        geometry->setDrawingMode(QSGGeometry::DrawTriangles);
        auto* data=geometry->vertexDataAsColoredPoint2D();
        for (std::size_t i=0;i<m_vertices.size();++i) {
            const auto& v=m_vertices[i];
            data[i].set(v.x,v.y,v.color.pr,v.color.pg,v.color.pb,v.color.pa);
        }
        child->setGeometry(geometry.release()); child->setFlag(QSGNode::OwnsGeometry);
        child->setMaterial(std::make_unique<QSGVertexColorMaterial>().release()); child->setFlag(QSGNode::OwnsMaterial);
        node->appendChildNode(child.release());
    }
    const auto flags = isSoftware ? QQuickWindow::CreateTextureOptions{} : QQuickWindow::CreateTextureOptions(QQuickWindow::TextureCanUseAtlas);
    for (const auto& text:m_labels) {
        auto it = node->textureCache.find(text.key);
        if (it == node->textureCache.end()) {
            auto tex = std::unique_ptr<QSGTexture>(window()->createTextureFromImage(text.image, flags));
            if (!tex) { continue; }
            it = node->textureCache.emplace(text.key, std::move(tex)).first;
        }
        attachTexture(it->second.get(), text.rect, text.vertical);
    }
    m_dirty=false;
    return node.release();
}
