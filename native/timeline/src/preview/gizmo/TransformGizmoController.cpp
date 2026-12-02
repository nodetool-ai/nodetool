#include "preview/ClipFieldJson.h"
#include "TransformGizmoController.h"
#include "edit/ClipGestureController.h"
#include "preview/FfmpegSource.h"
#include "preview/SceneEval.h"
#include "scene/ClipScene.h"
#include "ui/MediaVersion.h"

#include <QCoreApplication>
#include <QCursor>
#include <QHoverEvent>
#include <QFocusEvent>
#include <QImageReader>
#include <QKeyEvent>
#include <QMouseEvent>
#include <QPainter>
#include <QPainterPath>
#include <QThreadPool>
#include <algorithm>
#include <array>
#include <cmath>
#include <numbers>

namespace {
const QStringList scaleHandles{"tl", "tr", "br", "bl", "t", "r", "b", "l"};
constexpr double handleSize = 8;
constexpr double rotationRadius = handleSize * 0.7;
constexpr double pivotSize = 8;
QColor primary(double alpha = 1) { return QColor::fromRgbF(0, 120.0 / 255, 1, alpha); }
QPolygonF polygon(const nt::gizmo::Geometry& box) {
    QPolygonF result;
    for (auto p : box.corners) { result.append(p); }
    return result;
}
Qt::CursorShape cursorFor(const QString& target, const nt::gizmo::Geometry& box) {
    if (scaleHandles.contains(target)) {
        auto axis = box.handle(target) - box.center;
        if (target.size() == 2) {
            const auto normalized = [](QPointF vector) {
                const double length = std::hypot(vector.x(), vector.y());
                return length > 0 ? vector / length : QPointF();
            };
            axis = normalized(box.handle(target.contains('r') ? "r" : "l") - box.center) +
                   normalized(box.handle(target.contains('b') ? "b" : "t") - box.center);
        }
        const int direction = (static_cast<int>(std::round(std::atan2(axis.y(), axis.x()) / (std::numbers::pi / 4))) % 4 + 4) % 4;
        constexpr std::array cursors{Qt::SizeHorCursor, Qt::SizeFDiagCursor, Qt::SizeVerCursor, Qt::SizeBDiagCursor};
        return cursors[static_cast<size_t>(direction)];
    }
    if (target == "rotate") { return Qt::OpenHandCursor; }
    return target.isEmpty() ? Qt::ArrowCursor : Qt::SizeAllCursor;
}
}
TransformGizmoController::TransformGizmoController(QQuickItem* parent) : QQuickPaintedItem(parent) {
    setAcceptedMouseButtons(Qt::LeftButton | Qt::RightButton);
    setAcceptHoverEvents(true);
    setAntialiasing(true);
    connect(this, &QQuickItem::widthChanged, this, &TransformGizmoController::refresh);
    connect(this, &QQuickItem::heightChanged, this, &TransformGizmoController::refresh);
    connect(this, &QQuickItem::xChanged, this, &TransformGizmoController::refresh);
    connect(this, &QQuickItem::yChanged, this, &TransformGizmoController::refresh);
    connect(this, &QQuickItem::activeFocusChanged, this, [this]() { update(); });
}
TransformGizmoController::~TransformGizmoController() {
    if (m_timeline) { disconnect(m_timeline, nullptr, this, nullptr); }
    if (m_drag && dragIntact()) {
        m_drag.reset();
        m_timeline->previewClips(QJsonArray{m_startClip});
        m_timeline->settleTransient();
    }
}
void TransformGizmoController::setTimeline(TimelineModel* value) {
    if (m_timeline == value) { return; }
    cancel();
    if (m_timeline) { disconnect(m_timeline, nullptr, this, nullptr); }
    m_timeline = value;
    ++m_probeEpoch;
    m_dimensions.clear();
    m_pathVersions.clear();
    m_probing.clear();
    if (value) {
        connect(value, &TimelineModel::beforeCommand, this, &TransformGizmoController::cancel);
        connect(value, &TimelineModel::changed, this, [this](const ChangeSet& changes) {
            if (!changes.fullReplacement && changes.clips.isEmpty() && changes.tracks.isEmpty() &&
                !changes.documentFields.contains("width") && !changes.documentFields.contains("height")) { return; }
            // Another edit owns the document now. Never restore a stale gesture over it.
            if (m_drag && !m_writing && !dragIntact()) { m_drag.reset(); clearPointerFeedback(); }
            if (!m_writing) {
                m_pathVersions.clear();
                refresh();
            }
        });
        connect(value, &TimelineModel::previewChanged, this, [this]() {
            if (m_writing) { return; }
            if (m_drag && !dragIntact()) { m_drag.reset(); clearPointerFeedback(); }
            if (m_active && !m_drag) { refresh(); }
        });
        connect(value, &TimelineModel::documentReplaced, this, [this]() {
            m_drag.reset();
            clearPointerFeedback();
            ++m_probeEpoch;
            m_dimensions.clear();
            m_pathVersions.clear();
            m_probing.clear();
        });
        connect(value, &QObject::destroyed, this, [this]() { m_drag.reset(); clearPointerFeedback(); refresh(); });
    }
    emit bindingsChanged();
    refresh();
}
void TransformGizmoController::setClock(PlaybackClock* value) {
    if (m_clock == value) { return; }
    cancel();
    if (m_clock) { disconnect(m_clock, nullptr, this, nullptr); }
    m_clock = value;
    if (value && m_active) {
        connect(value, &PlaybackClock::timeChanged, this, &TransformGizmoController::onClockTimeChanged);
    }
    emit bindingsChanged();
    refresh();
}
void TransformGizmoController::setSelection(const QStringList& value) {
    if (m_selection == value) { return; }
    cancel();
    m_selection = value;
    emit bindingsChanged();
    refresh();
}
void TransformGizmoController::setActive(bool value) {
    if (m_active == value) { return; }
    if (!value) { cancel(); }
    m_active = value;
    if (m_clock) {
        disconnect(m_clock, nullptr, this, nullptr);
        if (m_active) {
            connect(m_clock, &PlaybackClock::timeChanged, this, &TransformGizmoController::onClockTimeChanged);
        }
    }
    emit bindingsChanged();
    refresh();
}
void TransformGizmoController::setAlignmentEnabled(bool value) {
    if (m_alignmentEnabled == value) { return; }
    m_alignmentEnabled = value;
    emit optionsChanged();
    if (m_drag) { move(m_lastPointer, m_lastShift, m_lastBypass); }
}
void TransformGizmoController::setGuideColor(const QColor& value) {
    if (m_guideColor == value) { return; }
    m_guideColor = value;
    emit optionsChanged();
    update();
}
void TransformGizmoController::discover() {
    QQuickItem* root = nullptr;
    for (auto* item = parentItem(); item; item = item->parentItem()) {
        if (item->property("timeline").value<TimelineModel*>() && item->property("clock").value<PlaybackClock*>()) {
            root = item;
        }
    }
    if (!root) { return; }
    setTimeline(root->property("timeline").value<TimelineModel*>());
    setClock(root->property("clock").value<PlaybackClock*>());
    for (const auto& connection : m_monitorConnections) { disconnect(connection); }
    m_monitorConnections.clear();
    QList<QQuickItem*> pending{root};
    QPointer<ClipGestureController> gestures;
    bool frameFound = false;
    while (!pending.isEmpty()) {
        auto* item = pending.takeLast();
        // The frame is the whole picture. The compositor covers only the part on screen when zoomed.
        if (item->objectName() == "previewFrame" || (item->objectName() == "previewCompositor" && !frameFound)) {
            frameFound = frameFound || item->objectName() == "previewFrame";
            m_monitor = item;
        }
        if (auto* controller = qobject_cast<ClipGestureController*>(item)) { gestures = controller; }
        pending.append(item->childItems());
    }
    if (gestures) {
        setSelection(gestures->selection());
        m_monitorConnections.append(connect(gestures, &ClipGestureController::selectionChanged, this, [this, gestures]() {
            if (gestures) { setSelection(gestures->selection()); }
        }));
    }
    for (auto* item = m_monitor.data(); item; item = item->parentItem()) {
        m_monitorConnections.append(connect(item, &QQuickItem::xChanged, this, &TransformGizmoController::refresh));
        m_monitorConnections.append(connect(item, &QQuickItem::yChanged, this, &TransformGizmoController::refresh));
        m_monitorConnections.append(connect(item, &QQuickItem::widthChanged, this, &TransformGizmoController::refresh));
        m_monitorConnections.append(connect(item, &QQuickItem::heightChanged, this, &TransformGizmoController::refresh));
    }
    refresh();
}
QString TransformGizmoController::versionFor(const QString& path) {
    const auto it = m_pathVersions.constFind(path);
    if (it != m_pathVersions.cend()) { return *it; }
    const QString version = nt::ui::mediaVersionKey(path);
    m_pathVersions.insert(path, version);
    return version;
}
void TransformGizmoController::probe(const QString& path) {
    const QString version = versionFor(path);
    if (path.isEmpty() || m_dimensions.contains(version) || m_probing.contains(version)) { return; }
    m_probing.insert(version);
    const QPointer<TransformGizmoController> self(this);
    const quint64 epoch = m_probeEpoch;
    QThreadPool::globalInstance()->start([self, path, version, epoch]() {
        // Image headers give dimensions without decoding the picture.
        QImageReader reader(path);
        QSize size = reader.size();
        if (size.isEmpty()) {
            const auto facts = nt::probeMedia(path.toStdString());
            if (facts.opened) { size = {facts.width, facts.height}; }
        }
        QMetaObject::invokeMethod(QCoreApplication::instance(), [self, path, version, epoch, size]() {
            if (!self || self->m_probeEpoch != epoch) { return; }
            self->m_probing.remove(version);
            if (nt::ui::mediaVersionKey(path) != version) { self->m_pathVersions.remove(path); self->refresh(); return; }
            self->m_dimensions.insert(version, size);
            self->refresh();
        });
    });
}
void TransformGizmoController::onClockTimeChanged() {
    if (m_clockStaticValid && m_clock) {
        const double t = m_clock->time();
        const bool inside = t >= m_clockStaticStartMs && t < m_clockStaticEndMs;
        if (inside == m_clockStaticInside) { return; }
    }
    refresh();
}
namespace {
// The timeline with only `clip`: the settings, tracks, scene and document stay.
// Revision 0 keeps the solo evaluation out of the caches keyed by revision.
nt::Timeline soloTimeline(const nt::Timeline& timeline, const nt::Clip& clip) {
    nt::Timeline solo;
    solo.id = timeline.id;
    solo.fps = timeline.fps;
    solo.dropFrame = timeline.dropFrame;
    solo.width = timeline.width;
    solo.height = timeline.height;
    solo.durationMs = timeline.durationMs;
    solo.tracks = timeline.tracks;
    solo.clips = {clip};
    solo.scene = timeline.scene;
    solo.root = timeline.root;
    return solo;
}
}  // namespace

void TransformGizmoController::refresh() {
    m_clockStaticValid = false;
    const bool wasAvailable = m_available;
    const auto previousBox = m_box;
    const auto origin = m_monitor ? m_monitor->mapToItem(this, QPointF()) : QPointF();
    m_available = false;
    const auto frame = m_monitor ? m_monitor->size() : size();
    if (m_active && m_timeline && m_clock && m_selection.size() == 1 && frame.width() > 0 && frame.height() > 0 &&
        m_timeline->canvasWidth() > 0 && m_timeline->canvasHeight() > 0) {
        const auto& timeline = m_timeline->timeline();
        const auto id = m_selection.first().toStdString();
        const auto clip = std::find_if(timeline.clips.begin(), timeline.clips.end(), [&](const auto& c) { return c.id == id; });
        if (clip != timeline.clips.end() && (clip->mediaType == nt::MediaType::Video || clip->mediaType == nt::MediaType::Image)) {
            const double clockMs = m_clock->time();
            // What else the clip's layer depends on. The same facts decide whether its
            // geometry is time-invariant on each side of [startMs, endMs), so scrubbing
            // skips the scene evaluation.
            const auto* cs = clip->scene.get();
            const auto& node = clip->node.get();
            const bool hasCamera = timeline.scene && timeline.scene->camera2d;
            const bool linked = (cs && (!cs->parentId.empty() || cs->matteSource)) ||
                nt::preview::fieldPresent(node.transitionIn(), node.extras, u"transitionIn") ||
                node.extras.contains(u"transitionOut") ||
                nt::preview::fieldPresent(node.reframe(), node.extras, u"reframe") ||
                node.extras.contains(u"links") ||
                nt::preview::fieldPresent(node.trackBinding(), node.extras, u"trackBinding") ||
                node.extras.contains(u"audioLinks") || node.extras.contains(u"beat") || node.extras.contains(u"flex");
            const bool clipStatic = !hasCamera && !linked &&
                (!cs || ((!cs->animations || cs->animations->empty()) && !cs->paramCurves && !cs->repeater &&
                         !cs->temporalEcho && !cs->steppedFps));
            const bool trackHasTransitions = std::any_of(timeline.clips.begin(), timeline.clips.end(), [&](const auto& c) {
                return c.trackId == clip->trackId &&
                       (nt::preview::fieldPresent(c.node.get().transitionIn(), c.node.get().extras, u"transitionIn") ||
                        c.node.get().extras.contains(u"transitionOut"));
            });
            // The whole scene drops video layers over its cap. Alone, a video clip is never
            // dropped, so the solo path needs at most that many video clips at the clock.
            const bool underVideoCap = clip->mediaType != nt::MediaType::Video ||
                std::count_if(timeline.clips.begin(), timeline.clips.end(), [&](const auto& c) {
                    return c.mediaType == nt::MediaType::Video && c.startMs <= clockMs && clockMs < c.endMs();
                }) <= nt::kMaxVideoLayers;
            // A clip with no camera, parent, matte, link or cut gets the same layer when it is
            // evaluated alone. The whole scene costs several ms in a long document.
            const auto layers = !hasCamera && !linked && !trackHasTransitions && underVideoCap
                ? nt::activeLayersAt(soloTimeline(timeline, *clip), clockMs)
                : nt::activeLayersAt(timeline, clockMs);
            const auto layer = std::find_if(layers.begin(), layers.end(), [&](const auto& l) {
                return l.clipId == id && (l.kind == "video" || l.kind == "image");
            });
            if (layer != layers.end()) {
                QSize dimensions(clip->width.value_or(0), clip->height.value_or(0));
                if (dimensions.isEmpty() && !clip->mediaPath.empty()) {
                    const auto path = QString::fromStdString(clip->mediaPath);
                    const auto version = versionFor(path);
                    dimensions = m_dimensions.value(version);
                    probe(path);
                }
                if (!dimensions.isEmpty()) {
                    m_clipId = m_selection.first();
                    m_stored = nt::gizmo::transformOf(nt::preview::transformHolder(clip->node.get()));  // json-boundary: transformOf and the gizmo space take JSON
                    m_display = layer->transform.value_or(nt::ClipTransform{});
                    m_space = {dimensions, {double(timeline.width), double(timeline.height)}, frame,
                               layer->parentMatrix, nt::preview::cropJson(clip->node.get())};  // json-boundary: transformOf and the gizmo space take JSON
                    m_box = nt::gizmo::geometry(m_display, m_space);
                    m_available = true;
                }
            }
            if (clipStatic) {
                if (!trackHasTransitions) {
                    m_clockStaticStartMs = clip->startMs;
                    m_clockStaticEndMs = clip->endMs();
                    m_clockStaticInside = clockMs >= m_clockStaticStartMs && clockMs < m_clockStaticEndMs;
                    m_clockStaticValid = true;
                }
            }
        }
    }
    setActiveFocusOnTab(m_available);
    if (!m_available && hasActiveFocus() && !m_drag) { setFocus(false); }
    const bool changed = m_available != wasAvailable || m_box.corners != previousBox.corners ||
        m_box.center != previousBox.center || m_box.pivot != previousBox.pivot ||
        m_origin != origin || m_frame != frame;
    m_origin = origin;
    m_frame = frame;
    if (changed) {
        update();
        emit geometryChanged();
    }
}
bool TransformGizmoController::begin(const QString& target, QPointF pointer) {
    if (!m_available || !m_timeline || (!scaleHandles.contains(target) && target != "body" && target != "pivot" && target != "rotate")) { return false; }
    end();
    m_before = m_timeline->clipsJson();  // json-boundary: transformOf and the gizmo space take JSON
    m_generation = m_timeline->documentGeneration();
    m_clipIndex = -1;
    m_startClip = {};
    for (int i = 0; i < m_before.size(); ++i) {
        const auto obj = m_before[i].toObject();
        if (obj.value("id") == m_clipId) { m_startClip = obj; m_clipIndex = i; break; }
    }
    m_previewClip = m_startClip;
    m_previewRevision = m_timeline->timeline().revision;
    m_drag = nt::gizmo::Drag{target, m_stored, m_display, m_space, pointer, m_box};
    m_lastPointer = pointer;
    m_lastShift = m_lastBypass = false;
    m_dragCursor = cursorFor(target, m_box);
    m_hover = target;
    setCursor(QCursor(m_dragCursor));
    update();
    return true;
}
bool TransformGizmoController::dragIntact() const {
    return m_timeline && m_generation == m_timeline->documentGeneration() &&
           m_previewRevision == m_timeline->timeline().revision;
}
void TransformGizmoController::write(const nt::ClipTransform& next) {
    if (!dragIntact()) { m_drag.reset(); clearPointerFeedback(); return; }
    const double rel = (m_clock ? m_clock->currentTimeMs() : 0) - m_startClip.value("startMs").toDouble();
    const auto at = rel >= 0 && rel <= m_startClip.value("durationMs").toDouble() ? std::optional<double>(rel) : std::nullopt;
    const auto patch = nt::gizmo::transformPatch(m_startClip, next, at);
    auto clip = m_startClip;
    for (auto it = patch.begin(); it != patch.end(); ++it) { clip.insert(it.key(), it.value()); }
    m_previewClip = clip;
    m_writing = true;
    m_timeline->previewClips(QJsonArray{clip});
    m_writing = false;
    if (!m_timeline) { m_drag.reset(); clearPointerFeedback(); return; }
    m_previewRevision = m_timeline->timeline().revision;
    m_stored = nt::gizmo::transformOf(clip);
    if (m_drag) {
        m_display = m_drag->displayTransform(next);
        const auto previousBox = m_box;
        m_box = nt::gizmo::geometry(m_display, m_space);
        if (m_box.corners != previousBox.corners || m_box.center != previousBox.center || m_box.pivot != previousBox.pivot) {
            emit geometryChanged();
        }
    }
}
void TransformGizmoController::move(QPointF pointer, bool shift, bool bypass) {
    if (!m_drag) { return; }
    m_lastPointer = pointer;
    m_lastShift = shift;
    m_lastBypass = bypass;
    auto next = m_drag->update(pointer, shift);
    m_alignmentGuides.clear();
    if (m_alignmentEnabled && !bypass && m_drag->target == "body") {
        const auto bounds = polygon(m_drag->displayGeometry(next)).boundingRect();
        const auto snap = [](std::array<double, 3> edges, double length) -> std::optional<std::pair<double, double>> {
            double closest = 6;
            std::optional<std::pair<double, double>> result;
            for (const double target : {0.0, length / 2, length}) {
                for (const double edge : edges) {
                    const double delta = target - edge;
                    if (std::abs(delta) < closest) { closest = std::abs(delta); result = {{delta, target}}; }
                }
            }
            return result;
        };
        QPointF correction;
        if (const auto x = snap({bounds.left(), bounds.center().x(), bounds.right()}, m_space.frame.width())) {
            correction.setX(x->first);
            m_alignmentGuides.insert("x", x->second);
        }
        if (const auto y = snap({bounds.top(), bounds.center().y(), bounds.bottom()}, m_space.frame.height())) {
            correction.setY(y->first);
            m_alignmentGuides.insert("y", y->second);
        }
        const auto delta = nt::gizmo::positionDelta(correction, m_space);
        next.position.x += delta.x();
        next.position.y += delta.y();
    }
    write(next);
    if (!m_drag) { return; }
    m_gestureFeedback = tr("X %1 px  Y %2 px  Scale %3%, %4%  Angle %5°")
        .arg(m_display.position.x, 0, 'f', 1).arg(m_display.position.y, 0, 'f', 1)
        .arg(m_display.scale.x * 100, 0, 'f', 1).arg(m_display.scale.y * 100, 0, 'f', 1)
        .arg(m_display.rotation * 180 / std::numbers::pi, 0, 'f', 1);
    if (!m_alignmentGuides.isEmpty()) { m_gestureFeedback += tr(" · Snapped"); }
    emit gestureChanged();
    update();
}
void TransformGizmoController::end() {
    clearPointerFeedback();
    if (!m_drag) { return; }
    m_drag.reset();
    if (dragIntact()) {
        QJsonArray after = m_before;
        if (m_clipIndex >= 0 && m_clipIndex < after.size() &&
            after[m_clipIndex].toObject().value("id") == m_clipId) {
            after[m_clipIndex] = m_previewClip;
        }
        m_writing = true;
        m_timeline->commitEdit(tr("Transform"), m_before, after);
        m_timeline->settleTransient();
        m_writing = false;
        refresh();
    }
}
void TransformGizmoController::cancel() {
    clearPointerFeedback();
    if (!m_drag) { return; }
    m_drag.reset();
    if (dragIntact()) {
        m_writing = true;
        m_timeline->previewClips(QJsonArray{m_startClip});
        m_timeline->settleTransient();
        m_writing = false;
        refresh();
    }
}
void TransformGizmoController::clearPointerFeedback() {
    m_alignmentGuides.clear();
    m_gestureFeedback.clear();
    emit gestureChanged();
    m_hover.clear();
    unsetCursor();
    setKeepMouseGrab(false);
    update();
}
void TransformGizmoController::action(const QString& name) {
    if (!m_available || !m_timeline) { return; }
    auto next = m_stored;
    if (name == "reset") { next = {}; }
    else if (name == "rotate180") { next.rotation += std::numbers::pi; }
    else if (name == "rotate90CW") { next.rotation += std::numbers::pi / 2; }
    else if (name == "rotate90CCW") { next.rotation -= std::numbers::pi / 2; }
    else if (name == "flipHorizontal") { next.scale.x = -next.scale.x; }
    else if (name == "flipVertical") { next.scale.y = -next.scale.y; }
    else { return; }
    if (begin("body", m_box.center)) { write(next); end(); }
}
bool TransformGizmoController::handleKey(int key, int modifiers) {
    if (key == Qt::Key_Escape && m_drag) {
        cancel();
        ungrabMouse();
        return true;
    }
    if (!m_available) { return false; }
    if (key == Qt::Key_Period) { action("reset"); return true; }
    const double step = (modifiers & Qt::ShiftModifier) != 0 ? 10 : 1;
    auto next = m_stored;
    switch (key) {
    case Qt::Key_Left: next.position.x -= step; break;
    case Qt::Key_Right: next.position.x += step; break;
    case Qt::Key_Up: next.position.y -= step; break;
    case Qt::Key_Down: next.position.y += step; break;
    default: return false;
    }
    if (begin("body", m_box.center)) { write(next); end(); }
    return true;
}
QString TransformGizmoController::targetAt(QPointF point) const {
    if (!m_available) { return {}; }
    if (QLineF(point, m_box.pivot).length() <= pivotSize + 2) { return "pivot"; }
    for (auto it = scaleHandles.crbegin(); it != scaleHandles.crend(); ++it) {
        if (QRectF(m_box.handle(*it) - QPointF(handleSize / 2, handleSize / 2), QSizeF(handleSize, handleSize)).contains(point)) { return *it; }
    }
    if (QLineF(point, m_box.handle("rotate")).length() <= rotationRadius) { return "rotate"; }
    return polygon(m_box).containsPoint(point, Qt::OddEvenFill) ? QStringLiteral("body") : QString();
}
bool TransformGizmoController::contains(const QPointF& point) const {
    // The item covers only the on-screen preview: a box that reaches past it leaves the
    // transport and tracks their clicks.
    if (!QRectF(QPointF(), size()).contains(point)) { return false; }
    const auto local = point - m_origin;
    if (m_monitor && !QRectF(QPointF(), m_frame).contains(local)) { return false; }
    return !targetAt(local).isEmpty();
}
void TransformGizmoController::paint(QPainter* painter) {
    if (!m_available) { return; }
    painter->setRenderHint(QPainter::Antialiasing);
    painter->translate(m_origin);
    painter->setPen(QPen(m_guideColor, 1));
    if (m_alignmentGuides.contains("x")) {
        const double x = m_alignmentGuides.value("x").toDouble();
        painter->drawLine(QPointF(x, 0), QPointF(x, m_space.frame.height()));
    }
    if (m_alignmentGuides.contains("y")) {
        const double y = m_alignmentGuides.value("y").toDouble();
        painter->drawLine(QPointF(0, y), QPointF(m_space.frame.width(), y));
    }
    QPen boxPen(primary(0.8), 1);
    boxPen.setDashPattern({4, 4});
    painter->setPen(boxPen);
    painter->setBrush(Qt::NoBrush);
    painter->drawPolygon(polygon(m_box));
    painter->setPen(QPen(primary(0.6), 1));
    painter->drawLine(m_box.handle("t"), m_box.handle("rotate"));
    painter->setPen(QPen(primary(), 1));
    painter->setBrush(Qt::white);
    painter->drawEllipse(m_box.handle("rotate"), rotationRadius, rotationRadius);
    for (const auto& target : scaleHandles) {
        const bool hovered = target == m_hover;
        painter->setPen(QPen(primary(), hovered ? 2 : 1));
        painter->setBrush(hovered ? primary(0.15) : QColor(Qt::white));
        painter->drawRect(QRectF(m_box.handle(target) - QPointF(handleSize / 2, handleSize / 2), QSizeF(handleSize, handleSize)));
    }
    painter->setPen(QPen(primary(), 1));
    painter->setBrush(Qt::white);
    painter->drawLine(m_box.pivot - QPointF(pivotSize, 0), m_box.pivot + QPointF(pivotSize, 0));
    painter->drawLine(m_box.pivot - QPointF(0, pivotSize), m_box.pivot + QPointF(0, pivotSize));
    painter->drawEllipse(m_box.pivot, 3, 3);
    if (hasActiveFocus() && m_focusVisible) {
        painter->setBrush(Qt::NoBrush);
        painter->setPen(QPen(primary(), 2));
        painter->drawRect(QRectF(QPointF(1, 1), m_space.frame - QSizeF(2, 2)));
    }
}
void TransformGizmoController::mousePressEvent(QMouseEvent* event) {
    const auto point = event->position() - m_origin;
    const auto target = targetAt(point);
    if (target.isEmpty()) { event->ignore(); return; }
    if (event->button() == Qt::RightButton) {
        emit contextMenuRequested(event->position());
        event->accept();
        return;
    }
    if (begin(target, point)) {
        m_focusVisible = false;
        forceActiveFocus(Qt::MouseFocusReason);
        setKeepMouseGrab(true);
        event->accept();
    } else { event->ignore(); }
}
void TransformGizmoController::mouseMoveEvent(QMouseEvent* event) {
    move(event->position() - m_origin, event->modifiers().testFlag(Qt::ShiftModifier), event->modifiers().testFlag(Qt::AltModifier));
    event->accept();
}
void TransformGizmoController::mouseReleaseEvent(QMouseEvent* event) { end(); event->accept(); }
void TransformGizmoController::mouseUngrabEvent() { cancel(); }
void TransformGizmoController::hoverMoveEvent(QHoverEvent* event) {
    if (m_drag) { setCursor(QCursor(m_dragCursor)); return; }
    const auto nextHover = targetAt(event->position() - m_origin);
    if (nextHover == m_hover) { return; }
    m_hover = nextHover;
    setCursor(QCursor(cursorFor(m_hover, m_box)));
    update();
}
void TransformGizmoController::hoverLeaveEvent(QHoverEvent*) { if (!m_drag) { clearPointerFeedback(); } }
void TransformGizmoController::keyPressEvent(QKeyEvent* event) {
    if (m_drag && event->key() == Qt::Key_Alt) {
        move(m_lastPointer, m_lastShift, true);
        event->accept();
        return;
    }
    if (handleKey(event->key(), event->modifiers().toInt())) { m_focusVisible = true; update(); event->accept(); }
    else { event->ignore(); }
}
void TransformGizmoController::keyReleaseEvent(QKeyEvent* event) {
    if (m_drag && event->key() == Qt::Key_Alt) {
        move(m_lastPointer, m_lastShift, false);
        event->accept();
    } else { event->ignore(); }
}
void TransformGizmoController::focusInEvent(QFocusEvent* event) {
    m_focusVisible = event->reason() == Qt::TabFocusReason || event->reason() == Qt::BacktabFocusReason ||
                     event->reason() == Qt::ShortcutFocusReason;
    QQuickPaintedItem::focusInEvent(event);
    update();
}
