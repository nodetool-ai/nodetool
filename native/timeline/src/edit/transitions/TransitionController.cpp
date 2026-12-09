#include "TransitionController.h"
#include "app/EditRegistry.h"
#include "scene/Animation.h"
#include "wiring/SourceDurations.h"
#include <QJsonDocument>

TransitionController::~TransitionController() {
    cancelGesture();
}

void TransitionController::setModel(TimelineModel* model) {
    if (m_model == model) { return; }
    cancelGesture();
    if (m_model) { disconnect(m_model, nullptr, this, nullptr); }
    m_before = {};
    m_lastPreview = {};
    m_model = model;
    m_gesture = false;
    m_cancelled = false;
    m_cancellingCommand = false;
    if (model) {
        connect(model, &TimelineModel::beforeCommand, this, [this] {
            if (m_gesture) {
                cancelGesture();
                m_cancelled = true;
                m_cancellingCommand = true;
            } else if (m_cancellingCommand) {
                m_cancellingCommand = false;
            } else {
                m_cancelled = false;
            }
        });
        connect(model, &TimelineModel::changed, this, [this](const ChangeSet& changes) {
            m_cancellingCommand = false;
            if (changes.fullReplacement || !changes.clips.isEmpty() || !changes.tracks.isEmpty() || changes.documentFields.contains("mediaTracks") || changes.documentFields.contains("tempo") || changes.documentFields.contains("fps") || changes.documentFields.contains("width") || changes.documentFields.contains("height")) { emit documentChanged(); }
        });
        connect(model, &TimelineModel::documentReplaced, this, [this] {
            m_cancelled = m_gesture;
            m_gesture = false;
            m_cancellingCommand = false;
            m_before = {};
            m_lastPreview = {};
        });
    }
    emit modelChanged(); emit documentChanged();
}

QJsonObject TransitionController::withSourceCaps(QJsonObject payload) const {
    QJsonObject caps;
    if (m_model) {
        for (const auto& clip : m_model->timeline().clips) {
            if (clip.mediaType != nt::MediaType::Video && clip.mediaType != nt::MediaType::Audio) { continue; }
            const auto& path = clip.mediaType == nt::MediaType::Audio && !clip.audioPath.empty() ? clip.audioPath : clip.mediaPath;
            if (path.empty()) { continue; }
            if (const auto duration = nt::wiring::knownSourceDuration(QString::fromStdString(path))) {
                caps.insert(QString::fromStdString(clip.id), *duration);
            }
        }
    }
    payload.insert("sourceCaps", caps);
    return payload;
}
bool TransitionController::apply(const QString& action, const QJsonObject& payload) {
    m_cancelled = false;
    m_cancellingCommand = false;
    return m_model && m_model->applyEdit(action, withSourceCaps(payload));
}
void TransitionController::beginGesture(const QString& action, const QJsonObject& payload) {
    cancelGesture();
    if (!m_model) { return; }
    m_cancelled = false;
    m_cancellingCommand = false;
    m_before = m_model->documentObject();  // json-boundary: JSON-only API or QML payload
    m_lastPreview = m_model->clipsJson();
    m_generation = m_model->documentGeneration(); m_action = action; m_payload = withSourceCaps(payload); m_gesture = true;
}
void TransitionController::preview(const QJsonObject& payload) {
    if (!m_gesture || !m_model || m_before.isEmpty() || m_generation != m_model->documentGeneration()) { return; }
    if (m_lastPreview != m_model->clipsJson()) { m_gesture = false; m_cancelled = true; m_before = {}; m_lastPreview = {}; return; }
    // Keep the gesture attached to the clip selected on press, and read the source
    // lengths again: a probe can finish after the press.
    auto merged = withSourceCaps(m_payload);
    for (const auto& key : {QString("durationMs"), QString("patch")}) {
        if (payload.contains(key)) { merged.insert(key, payload.value(key)); }
    }
    const auto edit = nt::app::findEdit(m_action);
    if (edit) { m_lastPreview = edit(m_before, merged).value("clips").toArray(); m_model->replaceClips(m_lastPreview); }
}
void TransitionController::commit(const QString& action, const QJsonObject& payload) {
    if (m_cancelled) {
        m_cancelled = false;
        m_cancellingCommand = false;
        if (action == m_action) { return; }
    }
    if (!m_gesture) { apply(action, payload); return; }
    if (m_model && !m_before.isEmpty() && m_generation == m_model->documentGeneration()) {
        preview(payload);
        if (!m_gesture) { return; }
        m_gesture = false;
        m_model->commitEdit(m_action, m_before.value("clips").toArray(), m_model->clipsJson());
    }
    m_gesture = false; m_before = {}; m_lastPreview = {};
}
void TransitionController::cancelGesture() {
    m_cancelled = false;
    m_cancellingCommand = false;
    if (!m_gesture) { return; }
    m_gesture = false;
    if (m_model && m_generation == m_model->documentGeneration() && m_lastPreview == m_model->clipsJson()) {
        m_model->replaceClips(m_before.value("clips").toArray());
    }
    m_before = {};
    m_lastPreview = {};
}
bool TransitionController::easingReadable(const QString& value) const {
    return nt::scene::isKnownEasing(value.toStdString());
}
