#include "ClipAudio.h"
#include "app/EditRegistry.h"
#include <QJsonArray>
#include <QJsonDocument>
#include <QSet>
#include <algorithm>
#include <cmath>
#include <utility>

namespace {
bool sounding(const QString& type) {
    return type == "audio" || type == "video" || type == "midi";
}
}
ClipAudio::~ClipAudio() {
    cancelFade();
}
void ClipAudio::setTimeline(TimelineModel* timeline) {
    if (m_timeline == timeline) {
        return;
    }
    cancelFade();
    if (m_timeline) {
        disconnect(m_timeline, nullptr, this, nullptr);
    }
    m_timeline = timeline;
    m_beforeClip = {};
    m_previewed = false;
    if (timeline) {
        connect(timeline, &TimelineModel::beforeCommand, this, &ClipAudio::cancelFade);
        connect(timeline, &TimelineModel::changed, this, [this](const ChangeSet& changes) {
            if (changes.fullReplacement || !changes.clips.isEmpty() || !changes.tracks.isEmpty()) { emit changed(); }
        });
        connect(timeline, &QObject::destroyed, this, &ClipAudio::changed);
        connect(timeline, &TimelineModel::documentReplaced, this, [this] {
            m_beforeClip = {};
            m_previewed = false;
            emit changed();
        });
    }
    emit changed();
}
void ClipAudio::beginFade(const QString& clipId, const QString& edge) {
    finishFade();
    if (!m_timeline || (edge != "in" && edge != "out")) { return; }
    for (const auto& value : m_timeline->clipsJson()) {
        const auto clip = value.toObject();
        if (clip.value("id").toString() == clipId && sounding(clip.value("mediaType").toString())) {
            m_beforeClip = clip;
            m_fadeField = edge == "in" ? "fadeInMs" : "fadeOutMs";
            m_generation = generation();
            m_previewed = false;
            return;
        }
    }
}
void ClipAudio::previewFade(double value) {
    if (!m_timeline || m_beforeClip.isEmpty() || m_generation != generation() || !std::isfinite(value)) { return; }
    m_fadeValue = value;
    m_previewed = true;
    const auto root = m_timeline->documentSnapshot();
    const auto edited = nt::app::findEdit("setClipFadeGrip")(root, {{"clipId", m_beforeClip.value("id")},
        {"field", m_fadeField}, {"value", value}});
    if (!edited.root) { return; }
    QJsonArray changed;
    for (std::size_t i = 0; i < edited.root->clips.size(); ++i) {
        if (&edited.root->clips[i].get() != &root->clips[i].get()) { changed.append(edited.root->clips[i]->toJson()); }  // json-boundary: TimelineModel::patchClips takes JSON
    }
    m_timeline->patchClips(changed);
}
void ClipAudio::finishFade() {
    const auto before = std::exchange(m_beforeClip, {});
    const bool previewed = std::exchange(m_previewed, false);
    if (!m_timeline || before.isEmpty() || !previewed || m_generation != generation()) { return; }
    auto clips = m_timeline->clipsJson();
    for (qsizetype index = 0; index < clips.size(); ++index) {
        auto clip = clips[index].toObject();
        if (clip.value("id") != before.value("id")) { continue; }
        if (before.contains(m_fadeField)) { clip.insert(m_fadeField, before.value(m_fadeField)); }
        else { clip.remove(m_fadeField); }
        clips[index] = clip;
        m_timeline->replaceClips(clips);
        m_timeline->applyEdit("setClipFadeGrip", {{"clipId", before.value("id")},
            {"field", m_fadeField}, {"value", m_fadeValue}});
        return;
    }
}
void ClipAudio::cancelFade() {
    const auto before = std::exchange(m_beforeClip, {});
    const bool previewed = std::exchange(m_previewed, false);
    if (!m_timeline || before.isEmpty() || !previewed || m_generation != generation()) { return; }
    auto clips = m_timeline->clipsJson();
    for (qsizetype index = 0; index < clips.size(); ++index) {
        auto clip = clips[index].toObject();
        if (clip.value("id") != before.value("id")) { continue; }
        if (before.contains(m_fadeField)) { clip.insert(m_fadeField, before.value(m_fadeField)); }
        else { clip.remove(m_fadeField); }
        clips[index] = clip;
        m_timeline->replaceClips(clips);
        return;
    }
}
void ClipAudio::setSelection(const QStringList& selection) {
    if (selection != m_selection) {
        m_selection = selection;
        emit changed();
    }
}
QVariantMap ClipAudio::clip() const {
    if (!m_timeline || m_selection.size() != 1) {
        return {};
    }
    for (const auto& value : m_timeline->clipsJson()) {
        const auto clip = value.toObject();
        if (clip.value("id").toString() == m_selection[0] && sounding(clip.value("mediaType").toString())) {
            return clip.toVariantMap();
        }
    }
    return {};
}
QVariantList ClipAudio::audible() const {
    QVariantList result;
    if (m_timeline) {
        for (const auto& value : m_timeline->clipsJson()) {
            const auto clip = value.toObject();
            if (m_selection.contains(clip.value("id").toString()) && sounding(clip.value("mediaType").toString())) {
                result.append(clip.toVariantMap());
            }
        }
    }
    return result;
}
