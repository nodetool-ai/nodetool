#include "preview/ClipFieldJson.h"
#include "ReframeController.h"
#include "ReframeEditing.h"
#include "app/EditRegistry.h"
#include "preview/SceneEval.h"
#include <QJsonArray>
#include <QJsonDocument>
#include <utility>
#include <algorithm>

void ReframeController::setModel(TimelineModel* model) {
    if (m_model == model) {
        return;
    }
    finishGesture();
    if (m_model) {
        disconnect(m_model, nullptr, this, nullptr);
    }
    m_model = model;
    if (model) {
        connect(model, &TimelineModel::beforeCommand, this, &ReframeController::cancelGesture);
        connect(model, &TimelineModel::changed, this, [this] { if (!m_writing) { refresh(); } });
        connect(model, &TimelineModel::previewChanged, this, [this] { if (!m_writing && !m_gesture) { refresh(); } });
        connect(model, &TimelineModel::documentReplaced, this, [this] { m_before = {}; m_gesture = false; });
    }
    emit modelChanged();
    refresh();
}
void ReframeController::refresh() {
    ++m_revision;
    emit documentChanged();
    const auto tracks = m_model ? nt::preview::mediaTracksJson(m_model->timeline().document()) : QJsonArray{};  // json-boundary: m_mediaTracks is a QML property of QJsonArray
    if (tracks != m_mediaTracks) {
        m_mediaTracks = tracks;
        emit mediaTracksChanged();
    }
}

bool ReframeController::apply(const QString& action, const QJsonObject& payload) {
    finishGesture();
    return m_model && m_model->applyEdit(action, payload);
}
void ReframeController::beginGesture(const QString& action, const QJsonObject& payload) {
    finishGesture();
    if (!m_model) {
        return;
    }
    m_cancelled = false;
    m_before = m_model->documentObject();  // json-boundary: the reframe gesture edits run on the JSON document
    m_lastPreview = m_model->clipsJson();
    m_payload = payload;
    m_generation = m_model->documentGeneration();
    m_previewRevision = m_model->timeline().revision;
    m_action = action;
    m_gesture = true;
}
bool ReframeController::gestureIntact() const {
    return m_model && m_generation == m_model->documentGeneration() &&
           (m_previewRevision == m_model->timeline().revision || m_lastPreview == m_model->clipsJson());
}
void ReframeController::showClips(const QJsonArray& clips) {
    QJsonArray changed;
    bool sameShape = clips.size() == m_lastPreview.size();
    for (qsizetype i = 0; sameShape && i < clips.size(); ++i) {
        const auto next = clips[i].toObject();
        const auto last = m_lastPreview[i].toObject();
        sameShape = next.value(u"id") == last.value(u"id");
        if (sameShape && next != last) { changed.append(next); }
    }
    m_writing = true;
    if (!sameShape) { m_model->replaceClips(clips); }
    else if (!changed.isEmpty()) { m_model->previewClips(changed); }
    m_writing = false;
}
void ReframeController::preview(const QJsonObject& payload) {
    if (!m_model || !m_gesture || m_before.isEmpty() || m_generation != m_model->documentGeneration()) {
        return;
    }
    if (!gestureIntact()) { m_gesture = false; m_cancelled = true; return; }
    // The clip, crop edge and source time belong to the gesture's start.
    for (const auto& key : {"value", "x", "y", "zoom"}) {
        if (payload.contains(key)) {
            m_payload.insert(key, payload.value(key));
        }
    }
    const auto edit = nt::app::findEdit(m_action);
    if (edit) {
        const auto next = edit(m_before, m_payload).value("clips").toArray();
        showClips(next);
        m_lastPreview = next;
        m_previewRevision = m_model->timeline().revision;
        refresh();
    }
}
void ReframeController::commit(const QString& action, const QJsonObject& payload) {
    if (m_cancelled) { m_cancelled = false; return; }
    if (!m_gesture) {
        apply(action, payload);
        return;
    }
    preview(payload);
    finishGesture();
}
void ReframeController::finishGesture() {
    if (!m_gesture) {
        return;
    }
    m_gesture = false;
    const auto before = std::exchange(m_before, {});
    if (m_model && !before.isEmpty() && gestureIntact()) {
        m_writing = true;
        m_model->commitEdit(m_action, before.value("clips").toArray(), m_lastPreview);
        m_model->settleTransient();
        m_writing = false;
        refresh();
    }
}
void ReframeController::cancelGesture() {
    if (!m_gesture) { return; }
    m_gesture = false;
    m_cancelled = true;
    if (m_model && gestureIntact()) {
        showClips(m_before.value("clips").toArray());
        m_writing = true;
        m_model->settleTransient();
        m_writing = false;
        refresh();
    }
    m_before = {};
    m_lastPreview = {};
}
double ReframeController::sourceMsAt(const QString& clipId, double timeMs) const {
    if (m_model) {
        for (const auto& clip : m_model->timeline().clips) {
            if (QString::fromStdString(clip.id) == clipId) {
                return nt::clipSourceMsAt(clip, timeMs);
            }
        }
    }
    return 0;
}
QJsonValue ReframeController::evaluate(const QJsonObject& request) const { return nt::reframe::evaluate(request); }

bool ReframeController::hasReframe(const QStringList& selection) const {
    if (!m_model || selection.size() != 1) {
        return false;
    }
    const auto& timeline = m_model->timeline();
    const auto id = selection.first().toStdString();
    const auto clip = std::ranges::find(timeline.clips, id, &nt::Clip::id);
    return clip != timeline.clips.end() &&
           nt::preview::fieldPresent(clip->node.get().reframe(), clip->node.get().extras, u"reframe") &&
           (clip->mediaType == nt::MediaType::Video || clip->mediaType == nt::MediaType::Image ||
            clip->node.get().mediaTypeOr() == "overlay");
}

QVariantMap ReframeController::previewState(const QStringList& selection, double timeMs) const {
    if (!m_model || selection.size() != 1) {
        return {};
    }
    const auto& timeline = m_model->timeline();
    const auto id = selection.first().toStdString();
    const auto clip = std::ranges::find(timeline.clips, id, &nt::Clip::id);
    if (clip == timeline.clips.end() ||
        !nt::preview::fieldPresent(clip->node.get().reframe(), clip->node.get().extras, u"reframe") ||
        (clip->mediaType != nt::MediaType::Video && clip->mediaType != nt::MediaType::Image &&
         clip->node.get().mediaTypeOr() != "overlay")) {
        return {};
    }
    const auto plan = nt::buildFramePlan(timeline, timeMs);
    const auto found = std::ranges::find_if(plan.layers, [&](const auto& layer) { return layer.layer.clipId == id; });
    if (found == plan.layers.end()) {
        return {};
    }
        QJsonObject track;
    if (const auto trackId = nt::preview::reframeTrackId(clip->node.get()); !trackId.isEmpty()) {
        track = nt::preview::mediaTrackJson(timeline.document(), trackId);  // json-boundary: reframe functions take a JSON track
    }
    const auto reframe = nt::reframe::renderableReframe(nt::preview::reframeView(clip->node.get()), track).toObject();  // json-boundary: renderableReframe takes a JSON clip
    const auto sampled = nt::reframe::sampleReframeAt(reframe, found->layer.sourceTimeMs, track);
    auto layer = found->layer;
    layer.sourceWidth = reframe.value("sourceWidth").toInt(layer.sourceWidth);
    layer.sourceHeight = reframe.value("sourceHeight").toInt(layer.sourceHeight);
    if (layer.sourceWidth <= 0 || layer.sourceHeight <= 0) {
        return {};
    }
    const auto resolved = nt::reframe::resolveReframeCrop(reframe, layer.sourceTimeMs,
        {{"width", layer.sourceWidth}, {"height", layer.sourceHeight}},
        {{"width", timeline.width}, {"height", timeline.height}}, track);
    const auto crop = resolved.isObject() ? resolved.toObject() : nt::preview::cropJson(clip->node.get());
    const auto rect = nt::reframe::cropRectPx(crop, layer.sourceWidth, layer.sourceHeight);
    layer.sourceRect = {static_cast<float>(rect["x"].toDouble() / layer.sourceWidth),
                        static_cast<float>(rect["y"].toDouble() / layer.sourceHeight),
                        static_cast<float>(rect["width"].toDouble() / layer.sourceWidth),
                        static_cast<float>(rect["height"].toDouble() / layer.sourceHeight)};
    const auto [width, height] = nt::croppedSourceSize(layer.sourceRect, layer.sourceWidth, layer.sourceHeight);
    const auto matrix = nt::layerDrawMatrix(layer, width, height, timeline.width, timeline.height);
    QJsonArray values;
    for (const auto value : matrix) {
        values.append(value);
    }
    return QJsonObject{{"clipId", selection.first()}, {"sourceMs", layer.sourceTimeMs},
        {"x", sampled["x"]}, {"y", sampled["y"]}, {"zoom", sampled["zoom"]},
        {"crop", QJsonObject{{"left", rect["x"].toDouble() / layer.sourceWidth},
                             {"top", rect["y"].toDouble() / layer.sourceHeight},
                             {"right", 1 - (rect["x"].toDouble() + width) / layer.sourceWidth},
                             {"bottom", 1 - (rect["y"].toDouble() + height) / layer.sourceHeight}}},
        {"drawMatrix", values}, {"sourceWidth", layer.sourceWidth}, {"sourceHeight", layer.sourceHeight},
        {"sequenceWidth", timeline.width}, {"sequenceHeight", timeline.height}}.toVariantMap();
}
