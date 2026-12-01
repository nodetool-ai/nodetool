#include "FollowPathControls.h"
#include <QJsonArray>
#include <QJsonObject>

void FollowPathControls::updateHasAnyClip() {
    const bool next = m_timeline && m_timeline->root() && !m_timeline->root()->clips.empty();
    if (next != m_hasAnyClip) {
        m_hasAnyClip = next;
        emit hasAnyClipChanged();
    }
}
void FollowPathControls::setTimeline(TimelineModel* timeline) {
    if (m_timeline == timeline) { return; }
    if (m_timeline) { disconnect(m_timeline, nullptr, this, nullptr); }
    m_timeline = timeline;
    if (m_timeline) { connect(m_timeline, &TimelineModel::changed, this, [this](const ChangeSet& changes) {
        updateHasAnyClip();
        if (changes.clipFieldsChanged({"name", "mediaType", "shapeStyle"})) { emit changed(); }
    }); }
    updateHasAnyClip();
    emit changed();
}
QString FollowPathControls::firstClipId() const {
    if (!m_timeline || !m_timeline->root() || m_timeline->root()->clips.empty()) { return {}; }
    return m_timeline->root()->clips.front().get().id;
}
QVariantList FollowPathControls::options() const {
    QVariantList result;
    if (!m_timeline || !m_timeline->root()) { return result; }
    for (const auto& box : m_timeline->root()->clips) {
        const auto& clip = box.get();
        if (clip.mediaTypeOr() != u"shape") { continue; }
        const auto name = clip.nameOr();
        result.append(QVariantMap{{"value", clip.id}, {"label", name.isEmpty() ? clip.id : name}});
    }
    return result;
}
QVariantList FollowPathControls::clipOptions() const {
    QVariantList result;
    if (!m_timeline || !m_timeline->root()) { return result; }
    for (const auto& box : m_timeline->root()->clips) {
        const auto& clip = box.get();
        const auto name = clip.nameOr();
        result.append(QVariantMap{{"value", clip.id}, {"label", name.isEmpty() ? clip.id : name}});
    }
    return result;
}
QVariantMap FollowPathControls::params(const QString& id) const {
    const auto* clip = m_timeline ? m_timeline->findSchemaClip(id) : nullptr;
    if (!clip || clip->mediaTypeOr() != u"shape") { return {}; }
    const QJsonObject style = clip->shapeStyle()
        ? clip->shapeStyle()->get().toJson()
        : clip->extras.value(u"shapeStyle").toObject();
    return shapeParams(style.toVariantMap());
}
QVariantMap FollowPathControls::shapeParams(const QVariantMap& shape) {
    const auto kind = shape.value("kind").toString();
    QString d;
    if (kind == "rect") { d = "M0 0L1 0L1 1L0 1Z"; }
    else if (kind == "ellipse") { d = "M1 0.5 C1 0.7761423749153968 0.7761423749153968 1 0.5 1 C0.2238576250846032 1 0 0.7761423749153968 0 0.5 C0 0.2238576250846032 0.2238576250846032 0 0.5 0 C0.7761423749153968 0 1 0.2238576250846032 1 0.5 Z"; }
    else if (kind == "path") { d = shape.value("d").toString().trimmed(); }
    if (d.isEmpty()) { return {}; }
    return {{"d", d}, {"pathX", shape.value("x", 0.25)}, {"pathY", shape.value("y", 0.25)},
            {"pathWidth", shape.value("width", 0.5)}, {"pathHeight", shape.value("height", 0.5)}};
}
