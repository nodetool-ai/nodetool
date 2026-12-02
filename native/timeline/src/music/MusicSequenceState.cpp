#include "music/MusicSequenceState.h"

#include "music/MusicDocument.h"
#include "music/MusicPlan.h"
#include "music/MusicRange.h"
#include "model/DocumentFields.h"

#include <QJsonArray>

#include <algorithm>
#include <cmath>

namespace {
// The tempo and music objects of the document. sequenceTempo, tempoKey, isMusicSequence and
// promptHistory read nothing else, so a track or clip edit encodes no clip for them.
QJsonObject tempoAndMusic(const TimelineModel* timeline) {
    if (!timeline) { return {}; }
    const auto& doc = timeline->timeline().document();
    return {{QStringLiteral("tempo"), nt::doc::tempoJson(doc)},  // json-boundary: the music helpers read a JSON sequence
            {QStringLiteral("music"), doc.music() ? QJsonValue((*doc.music())->toJson()) : doc.extras.value(u"music")}};
}
}  // namespace

MusicSequenceState::MusicSequenceState(QObject* parent) : QObject(parent) {}

void MusicSequenceState::setTimeline(TimelineModel* timeline) {
    if (m_timeline == timeline) {
        return;
    }
    if (m_timeline) {
        disconnect(m_timeline, nullptr, this, nullptr);
    }
    m_timeline = timeline;
    if (timeline) {
        connect(timeline, &TimelineModel::changed, this, [this](const ChangeSet& changes) {
            if (changes.clipFieldsChanged({"mediaType"}) || changes.documentFields.contains("tempo") || changes.documentFields.contains("music") ||
                changes.hasTracks()) { refresh(); }
        });
        connect(timeline, &TimelineModel::documentReplaced, this, [this] {
            refresh();
            ++m_openedDocuments;
            emit documentOpened();
        });
    }
    refresh();
    emit timelineChanged();
}

void MusicSequenceState::refresh() {
    const QJsonObject raw = tempoAndMusic(m_timeline);
    bool video = false;
    // isTempoLocked: an audio clip locks the tempo.
    bool locked = false;
    if (m_timeline) {
        for (const auto& track : m_timeline->timeline().document().tracks) {
            video = video || track->typeOr() == u"video";
        }
        locked = std::ranges::any_of(m_timeline->timeline().document().clips, [](const auto& clip) { return clip->mediaTypeOr() == u"audio"; });
    }
    QString tempoText;
    QString tempoChip;
    QString keyText;
    double bpm = 0;
    double beatsPerBar = 0;
    double beatUnit = 0;
    QString timeSignature;
    if (const auto tempo = nt::music::sequenceTempo(raw)) {
        tempoText = QStringLiteral("%1 BPM · %2/%3").arg(tempo->bpm).arg(tempo->beatsPerBar).arg(tempo->beatUnit);
        tempoChip = QStringLiteral("%1 BPM %2/%3").arg(tempo->bpm).arg(tempo->beatsPerBar).arg(tempo->beatUnit);
        bpm = tempo->bpm;
        beatsPerBar = tempo->beatsPerBar;
        beatUnit = tempo->beatUnit;
        timeSignature = QStringLiteral("%1/%2").arg(tempo->beatsPerBar).arg(tempo->beatUnit);
        if (const auto key = nt::music::tempoKey(raw)) {
            keyText = QStringLiteral("%1 %2").arg(QString::fromStdString(key->tonic), QString::fromStdString(key->mode));
            tempoText += QStringLiteral(" · ") + keyText;
        }
    }
    const bool music = nt::music::isMusicSequence(raw);
    const double crossfade = m_timeline && m_timeline->timeline().document().music()
        ? (*m_timeline->timeline().document().music())->autoCrossfadeMsOr(10) : 10.0;
    const auto prompts = nt::music::promptHistory(raw);
    if (crossfade == m_autoCrossfadeMs && music == m_isMusic && video == m_hasVideoTrack && tempoText == m_tempoText && prompts == m_promptHistory &&
        tempoChip == m_tempoChip && keyText == m_keyText && locked == m_tempoLocked && bpm == m_bpm &&
        beatsPerBar == m_beatsPerBar && beatUnit == m_beatUnit && timeSignature == m_timeSignature) {
        return;
    }
    m_tempoChip = tempoChip;
    m_keyText = keyText;
    m_bpm = bpm;
    m_beatsPerBar = beatsPerBar;
    m_beatUnit = beatUnit;
    m_timeSignature = timeSignature;
    m_tempoLocked = locked;
    m_isMusic = music;
    m_autoCrossfadeMs = crossfade;
    m_hasVideoTrack = video;
    m_tempoText = tempoText;
    m_promptHistory = prompts;
    emit changed();
}

QString MusicSequenceState::barLabel(double frame) const {
    const auto tempo = m_timeline ? nt::music::sequenceTempo(tempoAndMusic(m_timeline)) : std::nullopt;
    if (!tempo || !std::isfinite(frame)) {
        return {};
    }
    return nt::music::barPositionLabel(std::llround(frame), *tempo);
}

QString MusicSequenceState::positionLabel(double ms) const {
    const auto tempo = m_timeline ? nt::music::sequenceTempo(tempoAndMusic(m_timeline)) : std::nullopt;
    if (!tempo || !std::isfinite(ms)) {
        return {};
    }
    return nt::music::barBeatTickLabel(nt::music::laneFrame(ms), *tempo);
}

double MusicSequenceState::adjacentBarMs(double ms, int direction) const {
    const auto tempo = m_timeline ? nt::music::sequenceTempo(tempoAndMusic(m_timeline)) : std::nullopt;
    if (!tempo || !std::isfinite(ms) || direction == 0) {
        return ms;
    }
    const auto frame = nt::music::msToFrame(ms);
    // The bar that holds the frame, then step by whole bars from the line of that bar. Lines
    // come from their number each time (MD8), so a bar is never found by adding lengths.
    const double barFrames = static_cast<double>(nt::music::barStartFrame(2, *tempo) - nt::music::barStartFrame(1, *tempo));
    std::int64_t bar = barFrames > 0 ? static_cast<std::int64_t>(std::floor(
                                            static_cast<double>(frame - nt::music::barStartFrame(1, *tempo)) / barFrames)) + 1
                                     : 1;
    // Settle rounding at the edges: bar is the last whose line is at or before the frame.
    while (nt::music::barStartFrame(bar + 1, *tempo) <= frame) ++bar;
    while (bar > 1 && nt::music::barStartFrame(bar, *tempo) > frame) --bar;
    if (nt::music::barStartFrame(bar, *tempo) > frame) {
        // Before bar 1, which starts at the tempo offset.
        return direction < 0 ? 0.0 : nt::music::frameToMs(nt::music::barStartFrame(1, *tempo));
    }
    if (direction < 0) {
        const bool onLine = nt::music::barStartFrame(bar, *tempo) == frame;
        const std::int64_t target = onLine ? bar - 1 : bar;
        return target < 1 ? 0.0 : std::max(0.0, nt::music::frameToMs(nt::music::barStartFrame(target, *tempo)));
    }
    return nt::music::frameToMs(nt::music::barStartFrame(bar + 1, *tempo));
}

double MusicSequenceState::snapMs(double ms, const QString& rulerDivision) const {
    const auto tempo = m_timeline ? nt::music::sequenceTempo(tempoAndMusic(m_timeline)) : std::nullopt;
    if (!tempo || !std::isfinite(ms)) {
        return ms;
    }
    const auto division = nt::music::rangeDivision(rulerDivision.toStdString());
    return nt::music::frameToMs(nt::music::snapFrameToGrid(nt::music::laneFrame(ms), *tempo, division));
}
