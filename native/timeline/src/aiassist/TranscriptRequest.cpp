#include "aiassist/TranscriptRequest.h"
#include "aiassist/AssistDocument.h"
#include "aiassist/JsonBoundary.h"
#include "aiassist/StoryEdits.h"
#include "app/EditRegistry.h"
#include "edit/EditActions.h"
#include "server/GenerationTarget.h"
#include "server/ServerSource.h"
#include <QJsonDocument>
#include <QJsonArray>
#include <QSaveFile>
#include <QFile>
#include <QDir>
#include <QUuid>
#include <cmath>
#include <QCryptographicHash>
namespace {
const bool registered = nt::app::registerEdit("assist.applyTranscription", nt::aiassist::typed::applyTranscription);
}
TranscriptRequest::TranscriptRequest(QObject* parent) : QObject(parent), m_transport(this) {
    connect(&m_transport, &nt::ai::GenerationTransport::readyChanged, this, &TranscriptRequest::changed);
    connect(&m_transport, &nt::ai::GenerationTransport::response, this, &TranscriptRequest::receive);
    connect(&m_transport, &nt::ai::GenerationTransport::error, this, [this](const QString& error) { m_error = error; emit changed(); });
    connect(&m_transport, &nt::ai::GenerationTransport::disconnected, this, [this]() {
        if (m_busy) { m_error = "Transcription disconnected. Start a new request to retry."; m_busy = false; emit changed(); }
    });
}
void TranscriptRequest::setTimeline(TimelineModel* model) {
    if (m_timeline == model) { return; }
    m_recoveryFile.clear();
    cancel();
    if (m_timeline) { disconnect(m_timeline, nullptr, this, nullptr); }
    m_timeline = model;
    if (model) { connect(model, &TimelineModel::documentReplaced, this, [this]() { m_recoveryFile.clear(); cancel(); }); }
    emit changed();
}
bool TranscriptRequest::open() {
    const auto target = nt::server::generationTarget(m_timeline ? m_timeline->timeline().document().idOr() : QString());
    if (!target || !m_timeline) { m_error = "Open a project timeline to transcribe media."; emit changed(); return false; }
    if (!target->expectedInstance.isEmpty()) { m_error = "Transcription requires a connection that supports server identity verification."; emit changed(); return false; }
    if (const auto refusal = nt::server::localGenerationRefusal(*target); !refusal.isEmpty()) { m_error = refusal; emit changed(); return false; }
    m_transport.configure(*target);
    m_transport.open();
    m_recoveryFile = QDir(target->backupDir).filePath("transcript-" + QString::fromLatin1(QCryptographicHash::hash(m_timeline->timeline().document().idOr().toUtf8(), QCryptographicHash::Sha256).toHex()) + ".json");
    QFile recovery(m_recoveryFile);
    if (recovery.open(QIODevice::ReadOnly)) {
        const auto saved = QJsonDocument::fromJson(recovery.readAll()).object();
        if (saved.value("observed").toObject() == m_timeline->documentObject() /* json-boundary: compared with the recovery file */) {
            m_observed = saved.value("observed").toObject(); m_candidate = saved.value("candidate").toObject();
            m_clipId = saved.value("clipId").toString(); m_generation = m_timeline->documentGeneration();
        }
    }
    emit changed(); return true;
}
bool TranscriptRequest::submit(const QString& clipId, const QString& provider, const QString& model) {
    if (!m_timeline || !ready() || m_busy || provider.isEmpty() || model.isEmpty()) { return false; }
    const auto doc = m_timeline->documentObject();  // json-boundary: m_observed and the recovery file store the JSON document
    QStringList ids;
    for (const auto& box : m_timeline->timeline().document().clips) { ids.append(box.get().idOr()); }
    const auto resolved = nt::aiassist::resolveId(clipId, ids);
    if (!resolved) { return false; }
    const auto* found = m_timeline->timeline().findClip(resolved->toStdString());
    if (!found) { return false; }
    const auto& clip = found->node.get();
    const auto type = clip.mediaTypeOr();
    if ((type != "audio" && type != "video") || clip.currentAssetIdOr().isEmpty()) { return false; }
    if (clip.timeRemap() || clip.extras.value("reverse").toBool()) { m_error = "Transcribe before applying reverse or time remapping."; emit changed(); return false; }
    nt::edit::EditDoc editable;
    for (const auto& row : m_timeline->timeline().clips) { editable.clips.push_back(m_timeline->clipObject(row)); }  // json-boundary: EditDoc takes JSON clips
    for (const auto& box : m_timeline->timeline().document().tracks) { const auto& track = box.get(); editable.tracks.push_back({track.idOr(), track.typeOr(), track.lockedOr()}); }
    if (nt::edit::lockedUserTargetIds(editable).contains(*resolved)) { m_error = "Unlock the clip before transcribing."; emit changed(); return false; }
    m_observed = doc; m_generation = m_timeline->documentGeneration(); m_clipId = *resolved;
    if (!m_recoveryFile.isEmpty()) { QFile::remove(m_recoveryFile); }
    m_requestId = QUuid::createUuid().toString(QUuid::Id128); m_busy = true; m_candidate = {}; m_error.clear();
    if (!m_transport.send("transcribe_audio", {{"provider", provider}, {"model", model}, {"asset_id", clip.currentAssetIdOr()}}, m_requestId)) { m_busy = false; m_error = "Could not send transcription request."; }
    emit changed(); return m_busy;
}
void TranscriptRequest::receive(const QJsonObject& frame) {
    if (!m_busy || frame.value("request_id").toString() != m_requestId) { return; }
    m_busy = false;
    if (frame.value("error").isObject()) { m_error = frame.value("error").toObject().value("message").toString(); }
    else {
        m_candidate = frame.value("result").toObject();
        if (!m_candidate.value("words").isArray()) { m_candidate = {}; m_error = "Transcription returned no word timings."; emit changed(); return; }
        for (const auto& value : m_observed.value("clips").toArray()) {
            const auto clip = value.toObject();
            if (clip.value("id").toString() != m_clipId) { continue; }
            const double offset = clip.value("inPointMs").toDouble();
            const double speed = clip.value("speedMultiplier").toDouble(1);
            const double duration = clip.value("durationMs").toDouble();
            if (!std::isfinite(speed) || speed <= 0) { m_candidate = {}; m_error = "Invalid clip speed."; break; }
            QJsonArray local;
            for (const auto& entry : m_candidate.value("words").toArray()) {
                auto word = entry.toObject();
                const double start = (word.value("startMs").toDouble() - offset) / speed;
                const double end = (word.value("endMs").toDouble() - offset) / speed;
                if (end <= 0 || (duration > 0 && start >= duration)) { continue; }
                word.insert("startMs", std::max(0.0, start));
                word.insert("endMs", duration > 0 ? std::min(duration, end) : end);
                local.append(word);
            }
            m_candidate.insert("words", local);
            break;
        }
        persist();
    }
    emit changed();
}
QJsonObject TranscriptRequest::applyCaption(QJsonObject document, const QJsonObject& payload) { return nt::aiassist::typed::viaTyped(document, nt::aiassist::typed::applyTranscription, payload); }
bool TranscriptRequest::apply() {
    if (!m_timeline || m_generation != m_timeline->documentGeneration() || !nt::aiassist::acceptsResult(m_observed, m_timeline->documentObject() /* json-boundary: acceptsResult takes JSON */)) { m_error = "The timeline changed. Transcribe the current clip again."; emit changed(); return false; }
    auto payload = m_candidate; payload.insert("clipId", m_clipId);
    if (m_candidate.isEmpty()) { return false; }
    if (m_timeline->documentServiceActive()) {
        payload = {{"clipId", m_clipId}, {"words", m_candidate.value(u"words")}};
        for (const auto& value : m_observed.value(u"clips").toArray()) {
            if (value.toObject().value(u"id") == m_clipId) { payload.insert("expectedClip", value); break; }
        }
        if (!payload.contains(u"expectedClip")) { return false; }
        const auto before = m_timeline->root();
        const auto after = nt::aiassist::typed::applyTranscription(before, payload).root;
        if (!after) { return false; }
        const QString request = m_requestId;
        const auto candidate = m_candidate;
        const QPointer<TranscriptRequest> owner(this);
        return m_timeline->applyServiceGesture(
            QJsonArray{QJsonObject{{"name", "assist.applyTranscription"}, {"payload", payload}}},
            tr("Apply transcription"), before, after, [owner, request, candidate] {
                if (!owner || owner->m_requestId != request || owner->m_candidate != candidate) { return; }
                owner->m_candidate = {};
                QFile::remove(owner->m_recoveryFile);
                emit owner->changed();
            }) != 0;
    }
    if (!m_timeline->applyEdit("assist.applyTranscription", payload)) { return false; }
    m_candidate = {}; QFile::remove(m_recoveryFile); emit changed(); return true;
}
void TranscriptRequest::cancel() { if (!m_recoveryFile.isEmpty()) { QFile::remove(m_recoveryFile); } m_busy = false; m_candidate = {}; m_requestId.clear(); m_transport.close(); emit changed(); }
void TranscriptRequest::persist() {
    if (m_recoveryFile.isEmpty()) { return; }
    QSaveFile file(m_recoveryFile);
    if (!file.open(QIODevice::WriteOnly)) { m_error = file.errorString(); return; }
    const auto bytes = QJsonDocument(QJsonObject{{"observed", m_observed}, {"candidate", m_candidate}, {"clipId", m_clipId}}).toJson();
    if (file.write(bytes) != bytes.size() || !file.commit()) { m_error = file.errorString(); }
}
