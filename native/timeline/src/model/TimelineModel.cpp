#include "midi/MultisampleSampler.h"
#include "model/InstrumentParameterLink.h"
#include "audio/automation/Automation.h"
#include "midi/BassSynthPresets.h"
#include "midi/WavetablePresets.h"
#include "midi/modal/ModalPresets.h"
#include "motion/gesture/ClipDelta.h"
#include "model/TimelineModel.h"
#include "audio/automation/AutomationRecorder.h"

#include "model/TimelineJson.h"
#include "app/EditRegistry.h"

#include <utility>
#include <QHash>
#include <QPointer>
#include <QScopedValueRollback>
#include <QJsonDocument>
#include <QUndoCommand>
#include <QUuid>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <exception>
#include <memory>
#include <string_view>
#include <unordered_set>

namespace {

// The media identity of a clip: every field that decides which files a
// loader resolves (the picture, the sound and the asset).
QString mediaKey(const QJsonObject& raw) {
    return raw.value(u"mediaType").toString() + QChar(0x1f) + raw.value(u"mediaPath").toString() + QChar(0x1f) +
           raw.value(u"originalMediaPath").toString() + QChar(0x1f) + raw.value(u"audioPath").toString() +
           QChar(0x1f) + raw.value(u"currentAssetId").toString();
}

// The top-level keys whose values differ between two documents, in one pass.
QSet<QString> differingKeys(const QJsonObject& a, const QJsonObject& b, const QString& ignored = {}) {
    QSet<QString> keys;
    for (auto it = a.begin(); it != a.end(); ++it) {
        if (!ignored.isEmpty() && it.key() == ignored) { continue; }
        if (b.value(it.key()) != it.value()) keys.insert(it.key());
    }
    for (auto it = b.begin(); it != b.end(); ++it) {
        if (!ignored.isEmpty() && it.key() == ignored) { continue; }
        if (!a.contains(it.key())) keys.insert(it.key());
    }
    return keys;
}

void entityChanges(const QJsonArray& before, const QJsonArray& after,
                   QHash<QString, QSet<QString>>& changes, bool& structural) {
    QHash<QString, QJsonObject> previous;
    QStringList oldIds, newIds;
    for (const auto& value : before) {
        const auto object = value.toObject();
        const auto id = object.value("id").toString();
        previous.insert(id, object);
        oldIds.append(id);
    }
    for (const auto& value : after) {
        const auto object = value.toObject();
        const auto id = object.value("id").toString();
        newIds.append(id);
        const auto fields = differingKeys(previous.take(id), object);
        if (!fields.isEmpty()) { changes.insert(id, fields); }
    }
    for (auto it = previous.cbegin(); it != previous.cend(); ++it) {
        changes.insert(it.key(), differingKeys(it.value(), {}));
    }
    structural = oldIds != newIds;
}

bool onlyKey(const QSet<QString>& keys, const QString& key) {
    return keys.size() == 1 && keys.contains(key);
}

// Top-level keys read or validated by nt::parseTimeline other than `clips`.
bool isParsedNonClipKey(const QString& key) {
    return key == u"workingColorSpaceVersion" || key == u"id" || key == u"name" || key == u"fps" ||
           key == u"dropFrame" || key == u"width" || key == u"height" || key == u"durationMs" ||
           key == u"master" || key == u"tracks" || key == u"camera2d";
}

bool touchesParsedNonClip(const QSet<QString>& keys) {
    return std::any_of(keys.cbegin(), keys.cend(), isParsedNonClipKey);
}

bool tracksCoverClips(const std::vector<nt::Track>& tracks, const std::vector<nt::Clip>& clips) {
    if (clips.empty()) { return true; }
    std::unordered_set<std::string_view> trackIds;
    trackIds.reserve(tracks.size());
    for (const auto& track : tracks) { trackIds.insert(track.id); }
    for (const auto& clip : clips) {
        if (!trackIds.contains(clip.trackId)) { return false; }
    }
    return true;
}

// Every field of `t` but the clips, which the caller sets.
nt::Timeline copyWithoutClips(const nt::Timeline& t) {
    nt::Timeline next;
    next.id = t.id;
    next.name = t.name;
    next.fps = t.fps;
    next.dropFrame = t.dropFrame;
    next.width = t.width;
    next.height = t.height;
    next.durationMs = t.durationMs;
    next.masterVolumeDb = t.masterVolumeDb;
    next.tracks = t.tracks;
    next.scene = t.scene;
    next.raw = t.raw;
    next.revision = t.revision;
    next.clipIndex = t.clipIndex;
    next.matteClipId = t.matteClipId;
    next.matteEffectId = t.matteEffectId;
    next.sourcePath = t.sourcePath;
    return next;
}

quint64 nextCommandToken() {
    // native-rules #14: static mutable revision counter
    static std::atomic<quint64> next{1};
    return next.fetch_add(1, std::memory_order_relaxed);
}

qint64 retainedHistoryBytes(const QJsonObject& beforeDocument, const QJsonObject& afterDocument) {
    const auto size = [](const QJsonValue& value) -> qint64 {
        if (value.isUndefined()) { return 0; }
        return QJsonDocument(QJsonArray{value}).toJson(QJsonDocument::Compact).size() - 2;
    };
    qint64 bytes = 0;
    QSet<QString> keys;
    for (auto it = beforeDocument.begin(); it != beforeDocument.end(); ++it) { keys.insert(it.key()); }
    for (auto it = afterDocument.begin(); it != afterDocument.end(); ++it) { keys.insert(it.key()); }
    for (const auto& key : std::as_const(keys)) {
        const auto before = beforeDocument.value(key), after = afterDocument.value(key);
        if (before == after) { continue; }
        if ((key == "clips" || key == "tracks" || key == "markers") && before.isArray() && after.isArray()) {
            QHash<QString, QJsonValue> entities;
            qsizetype index = 0;
            for (const auto& value : before.toArray()) {
                const auto id = value.toObject().value("id").toString(QString::number(index++));
                entities.insert(id, value);
            }
            index = 0;
            for (const auto& value : after.toArray()) {
                const auto id = value.toObject().value("id").toString(QString::number(index++));
                const auto old = entities.contains(id) ? entities.take(id) : QJsonValue(QJsonValue::Undefined);
                if (old != value) { bytes += size(old) + size(value); }
            }
            for (const auto& value : std::as_const(entities)) { bytes += size(value); }
        } else { bytes += size(before) + size(after); }
    }
    return bytes;
}

// One edit of the `markers` array.
class MarkersCommand : public QUndoCommand {
public:
    MarkersCommand(TimelineModel* model, QJsonArray before, QJsonArray after, const QString& text)
        : QUndoCommand(text), m_model(model), m_before(std::move(before)), m_after(std::move(after)) {}
    qint64 retainedEntityBytes() const {
        return retainedHistoryBytes(QJsonObject{{"markers", m_before}}, QJsonObject{{"markers", m_after}});
    }
    void redo() override { m_model->replaceMarkers(m_after); }
    void undo() override { m_model->replaceMarkers(m_before); }
    void rebase(const TimelineModel::HistoryRebase& rebase) {
        m_before = rebase(QJsonObject{{"markers", m_before}}).value("markers").toArray();
        m_after = rebase(QJsonObject{{"markers", m_after}}).value("markers").toArray();
    }

private:
    TimelineModel* m_model;
    QJsonArray m_before;
    QJsonArray m_after;
};

// UI-thread command. Immutable checkpoints are shared with render readers.
class DocumentCommand : public QUndoCommand {
public:
    DocumentCommand(QString name, QJsonObject before, QJsonObject after,
                    std::function<void(const QJsonObject&)> replace, quint64 token,
                    int mergeId = 0, bool continuation = false)
        : QUndoCommand(name), m_before(std::move(before)), m_after(std::move(after)),
          m_replace(std::move(replace)), m_token(token), m_id(mergeId > 0 ? mergeId : -1),
          m_continuation(continuation) {}
    using Snapshot = std::shared_ptr<const nt::Timeline>;
    using SnapshotReplace = std::function<void(const QJsonObject&, const Snapshot&, const Snapshot&, quint64,
                                               const std::vector<nt::app::ClipNoteDelta>&)>;
    DocumentCommand(QString name, Snapshot before, Snapshot after, SnapshotReplace replace, quint64 token,
                    const ChangeSet& changes, quint64 structureEpoch, std::vector<nt::app::ClipNoteDelta> noteDeltas)
        : QUndoCommand(name), m_before(before->raw), m_after(after->raw),
          m_token(token), m_id(-1), m_continuation(false),
          m_notesOnly(notesOnly(changes)),
          m_structureEpoch(structureEpoch),
          m_noteDeltas(std::move(noteDeltas)),
          m_beforeSnapshot(checkpoint(before, changes)), m_afterSnapshot(checkpoint(after, changes)),
          m_replaceSnapshot(std::move(replace)) {}
    qsizetype retainedSnapshotClips() const {
        return (m_beforeSnapshot ? static_cast<qsizetype>(m_beforeSnapshot->clips.size()) : 0)
            + (m_afterSnapshot ? static_cast<qsizetype>(m_afterSnapshot->clips.size()) : 0);
    }
    qint64 retainedEntityBytes() const { return retainedHistoryBytes(m_before, m_after); }
    void redo() override { replace(m_after, m_afterSnapshot, m_beforeSnapshot); }
    void undo() override { replace(m_before, m_beforeSnapshot, m_afterSnapshot); }
    int id() const override { return m_id; }
    bool mergeWith(const QUndoCommand* other) override {
        const auto* next = dynamic_cast<const DocumentCommand*>(other);
        if (!next || !next->m_continuation) { return false; }
        m_after = next->m_after;
        m_afterSnapshot = next->m_afterSnapshot;
        m_structureEpoch = 0;
        m_noteDeltas.clear();
        m_token = next->m_token;
        return true;
    }
    quint64 token() const { return m_token; }
    void settle(const QJsonObject& document) {
        m_after = document;
        m_afterSnapshot.reset();
        m_structureEpoch = 0;
        m_noteDeltas.clear();
    }
    void rebase(const TimelineModel::HistoryRebase& rebase) {
        const auto before = rebase(m_before);
        const auto after = rebase(m_after);
        m_beforeSnapshot = rebaseSnapshot(m_beforeSnapshot, before, m_notesOnly);
        m_afterSnapshot = rebaseSnapshot(m_afterSnapshot, after, m_notesOnly);
        m_before = before;
        m_after = after;
        m_structureEpoch = 0;
        m_noteDeltas.clear();
    }
private:
    static bool notesOnly(const ChangeSet& changes) {
        return !changes.fullReplacement && !changes.clips.isEmpty() && !changes.clipsStructural
            && !changes.tracksStructural && !changes.markersStructural && changes.tracks.isEmpty()
            && changes.markers.isEmpty() && changes.documentFields == QSet<QString>{QStringLiteral("clips")}
            && std::all_of(changes.clips.cbegin(), changes.clips.cend(), [](const auto& fields) {
                return fields.size() == 1 && fields.contains("notes");
            });
    }
    static Snapshot checkpoint(const Snapshot& snapshot, const ChangeSet& changes) {
        if (!notesOnly(changes)) { return snapshot; }
        nt::Timeline compact;
        compact.raw = snapshot->raw;
        for (auto it = changes.clips.cbegin(); it != changes.clips.cend(); ++it) {
            if (const auto* clip = snapshot->findClip(it.key().toStdString())) { compact.clips.push_back(*clip); }
        }
        compact.indexClips();
        return std::make_shared<const nt::Timeline>(std::move(compact));
    }
    static Snapshot rebaseSnapshot(const Snapshot& previous, const QJsonObject& raw, bool compact) {
        if (!previous || previous->raw == raw) { return previous; }
        // Keep the JSON rebaser as the oracle. Decode only changed clips, and
        // reuse typed notes and resolved media for every unchanged entity.
        auto part = raw;
        QJsonArray clips;
        for (const auto& value : raw.value("clips").toArray()) {
            if (!compact || previous->findClip(value.toObject().value("id").toString().toStdString())) {
                clips.append(value);
            }
        }
        QJsonArray changed;
        for (const auto& value : clips) {
            const auto clip = value.toObject();
            const auto* old = previous->findClip(clip.value("id").toString().toStdString());
            if (!old || old->raw != clip) { changed.append(clip); }
        }
        part.insert("clips", changed);
        auto parsed = nt::parseTimeline(part);
        if (!parsed.timeline || parsed.timeline->clips.size() != static_cast<std::size_t>(changed.size())) {
            return {}; // Retain the JSON replay fallback.
        }
        auto next = std::move(*parsed.timeline);
        auto replacements = std::move(next.clips);
        next.clips.clear();
        next.clips.reserve(static_cast<std::size_t>(clips.size()));
        std::size_t replacement = 0;
        for (const auto& value : clips) {
            const auto clip = value.toObject();
            const auto* old = previous->findClip(clip.value("id").toString().toStdString());
            if (old && old->raw == clip) { next.clips.push_back(*old); }
            else {
                auto edited = std::move(replacements[replacement++]);
                if (old && mediaKey(old->raw) == mediaKey(clip)) {
                    edited.mediaPath = old->mediaPath;
                    edited.originalMediaPath = old->originalMediaPath;
                    edited.audioPath = old->audioPath;
                    edited.generatedMattePath = old->generatedMattePath;
                }
                next.clips.push_back(std::move(edited));
            }
        }
        next.raw = raw;
        if (compact) { next.tracks = std::vector<nt::Track>{}; }
        next.sourcePath = previous->sourcePath;
        next.masterMixerOverride = previous->masterMixerOverride;
        next.indexClips();
        return std::make_shared<const nt::Timeline>(std::move(next));
    }
    void replace(const QJsonObject& raw, const Snapshot& snapshot, const Snapshot& opposite) {
        if (m_replaceSnapshot) { m_replaceSnapshot(raw, snapshot, opposite, m_structureEpoch, m_noteDeltas); }
        else { m_replace(raw); }
    }
    QJsonObject m_before;
    QJsonObject m_after;
    std::function<void(const QJsonObject&)> m_replace;
    quint64 m_token;
    int m_id;
    bool m_continuation;
    bool m_notesOnly = false;
    quint64 m_structureEpoch = 0;
    std::vector<nt::app::ClipNoteDelta> m_noteDeltas;
    Snapshot m_beforeSnapshot;
    Snapshot m_afterSnapshot;
    SnapshotReplace m_replaceSnapshot;
};

}  // namespace

TimelineModel::TimelineModel(QObject* parent)
    : TimelineSource(parent),
      m_timeline(std::make_shared<const nt::Timeline>()),
      m_tracks(new TrackListModel(this)),
      m_undo(new QUndoStack(this)) {
    connect(m_undo, &QUndoStack::indexChanged, this, [this] {
        if (!pushingCommand()) { clearMixerOverrides(); }
    });
    connect(this, &TimelineModel::previewChanged, this, &TimelineSource::sourceChanged);
}

void TimelineModel::setEffectMattePreview(const QString& clipId, const QString& effectId) {
    auto nextClip=clipId.toStdString(), nextEffect=effectId.toStdString();
    const auto* clip=m_timeline->findClip(nextClip);
    bool valid=false;
    if (clip) {
        for (const auto& value : clip->raw.value("effects").toArray()) {
            const auto effect=value.toObject();
            valid |= effect.value("id")==effectId && effect.value("type")=="secondaryColor" && effect.value("enabled").toBool();
        }
    }
    if (!valid) { nextClip.clear(); nextEffect.clear(); }
    if (m_timeline->matteClipId==nextClip && m_timeline->matteEffectId==nextEffect) { return; }
    auto next=std::make_shared<nt::Timeline>(*m_timeline);
    next->matteClipId=std::move(nextClip);
    next->matteEffectId=std::move(nextEffect);
    next->revision=nt::nextTimelineRevision();
    m_timeline=std::move(next);
    m_tracks->rebind(m_timeline.get());
    emit effectMatteChanged();
    emit previewChanged();
}

void TimelineModel::setTimeline(nt::Timeline timeline) {
    installTimeline(std::move(timeline), nullptr);
}

void TimelineModel::adoptExternalTimeline(nt::Timeline timeline, const HistoryRebase& rebase) {
    installTimeline(std::move(timeline), &rebase);
}

qint64 TimelineModel::undoRetainedEntityBytes() const {
    qint64 maximum = 0;
    for (int i = 0; i < m_undo->count(); ++i) {
        if (const auto* command = dynamic_cast<const DocumentCommand*>(m_undo->command(i))) {
            maximum = std::max(maximum, command->retainedEntityBytes());
        } else if (const auto* marker = dynamic_cast<const MarkersCommand*>(m_undo->command(i))) {
            maximum = std::max(maximum, marker->retainedEntityBytes());
        }
    }
    return maximum;
}

qsizetype TimelineModel::undoRetainedSnapshotClips() const {
    qsizetype maximum = 0;
    for (int i = 0; i < m_undo->count(); ++i) {
        if (const auto* command = dynamic_cast<const DocumentCommand*>(m_undo->command(i))) {
            maximum = std::max(maximum, command->retainedSnapshotClips());
        }
    }
    return maximum;
}

bool TimelineModel::rebaseHistory(const HistoryRebase& rebase) {
    QList<QUndoCommand*> commands;
    for (int i = 0; i < m_undo->count(); ++i) {
        // QUndoStack exposes commands as const, but owns the mutable command.
        auto* command = const_cast<QUndoCommand*>(m_undo->command(i));
        if (command->childCount() > 0
            || (!dynamic_cast<DocumentCommand*>(command) && !dynamic_cast<MarkersCommand*>(command))) {
            return false;
        }
        commands.append(command);
    }
    for (auto* command : commands) {
        if (auto* document = dynamic_cast<DocumentCommand*>(command)) { document->rebase(rebase); }
        else { static_cast<MarkersCommand*>(command)->rebase(rebase); }
    }
    return true;
}

void TimelineModel::installTimeline(nt::Timeline timeline, const HistoryRebase* rebase) {
    clearMixerOverrides();
    timeline.matteClipId.clear();
    timeline.matteEffectId.clear();
    m_media.clear();
    m_mattes.clear();
    for (const auto& c : timeline.clips) {
        if (!c.generatedMattePath.empty()) m_mattes.insert(c.raw.value("generatedMatte").toObject().value("assetId").toString(), c.generatedMattePath);
        if (!c.mediaPath.empty() || !c.originalMediaPath.empty() || !c.audioPath.empty())
            m_media.insert(mediaKey(c.raw), {c.mediaPath, c.originalMediaPath, c.audioPath});
    }
    timeline.revision = nt::nextTimelineRevision();
    timeline.indexClips();
    m_timeline = std::make_shared<const nt::Timeline>(std::move(timeline));
    ++m_rawStructureEpoch;
    m_validatedClips.clear();
    m_validatedNonClip.reset();
    markAllChanged();
    ++m_generation;
    // The track rows point into the document just freed, so they move to the
    // new one before any signal lets QML read them.
    m_tracks->reset(m_timeline.get());
    emit effectMatteChanged();
    emit documentReplaced();
    // An external change keeps undo when every checkpoint can take its delta
    // (web useTimelineExternalSync rebases the zundo history the same way).
    if (!rebase || !rebaseHistory(*rebase)) { m_undo->clear(); }
    // A new document replaces the clips too: lane models that outlive the
    // reset must drop the old snapshot.
    {
        const Measurement measurement(*this, "signal_fanout");
        notifyChanges();
        emit markersChanged();
        emit sourceChanged();
    }
}

double TimelineModel::contentEndMs() const {
    double end = m_timeline->durationMs;
    for (const auto& c : m_timeline->clips) {
        end = std::max(end, c.endMs());
    }
    return end;
}

QJsonArray TimelineModel::clipsJson() const {
    return m_timeline->raw.value(u"clips").toArray();
}

QByteArray TimelineModel::documentJson() const {
    return m_jsonCache.serialize(m_timeline->raw);
}

bool TimelineModel::replaceClips(const QJsonArray& clips) {
    const Measurement measurement(*this, "clip_diff");
    // Incremental: a clip whose JSON did not change keeps its typed copy, and
    // only the changed clips are parsed. An unchanged clip shares its JSON
    // with the old one, so the comparison is a pointer check.
    const nt::Timeline& old = *m_timeline;
    std::vector<int> reuse(static_cast<size_t>(clips.size()), -1);
    bool sameIds = clips.size() == static_cast<int>(old.clips.size());
    bool same = sameIds;
    for (int i = 0; i < clips.size(); ++i) {
        const QJsonObject c = clips.at(i).toObject();
        // Most clips keep their place: compare at the same index first.
        if (static_cast<size_t>(i) < old.clips.size() && old.clips[static_cast<size_t>(i)].raw == c) {
            reuse[static_cast<size_t>(i)] = i;
            continue;
        }
        const nt::Clip* prev = old.findClip(c.value(u"id").toString().toStdString());
        const int j = prev ? static_cast<int>(prev - old.clips.data()) : -1;
        sameIds = sameIds && j == i;
        if (j >= 0 && prev->raw == c) {
            reuse[static_cast<size_t>(i)] = j;
            same = same && j == i;
        } else {
            same = false;
        }
    }
    if (same) return false;
    return applyClips(clips, reuse, sameIds);
}

bool TimelineModel::patchClips(const QJsonArray& changed) {
    return patch(changed, false);
}

bool TimelineModel::previewClips(const QJsonArray& changed) {
    return patch(changed, true);
}

bool TimelineModel::previewTrackEffects(const QJsonArray& tracks) {
    if (tracks == m_timeline->raw.value("tracks").toArray() || tracks.size() != qsizetype(m_timeline->tracks.size())) {
        return false;
    }
    auto next = *m_timeline;
    for (qsizetype i = 0; i < tracks.size(); ++i) {
        const auto raw = tracks[i].toObject();
        auto before = next.tracks[size_t(i)].raw;
        auto after = raw;
        before.remove("effects"); after.remove("effects");
        if (before != after) { return false; }
        next.tracks[size_t(i)].raw = raw;
    }
    next.raw.insert("tracks", tracks);
    next.revision = nt::nextTimelineRevision();
    m_timeline = std::make_shared<const nt::Timeline>(std::move(next));
    ++m_rawStructureEpoch;
    m_tracks->rebind(m_timeline.get());
    emit previewChanged();
    return true;
}

bool TimelineModel::previewTrackHeight(const QString& trackId, double heightPx) {
    auto next = *m_timeline;
    auto tracks = next.raw.value("tracks").toArray();
    bool found = false;
    for (qsizetype i = 0; i < tracks.size(); ++i) {
        auto track = tracks[i].toObject();
        if (track.value("id").toString() != trackId) { continue; }
        if (track.value("heightPx").toDouble(64) == heightPx) { return false; }
        track.insert("heightPx", heightPx);
        tracks[i] = track;
        found = true;
    }
    if (!found) { return false; }
    for (auto& track : next.tracks) {
        if (QString::fromStdString(track.id) == trackId) { track.raw.insert("heightPx", heightPx); }
    }
    next.raw.insert("tracks", tracks);
    next.revision = nt::nextTimelineRevision();
    // The track rows point into the old snapshot until refresh compares them.
    const auto previous = std::exchange(m_timeline, std::make_shared<const nt::Timeline>(std::move(next)));
    ++m_rawStructureEpoch;
    if (!m_tracks->refresh(m_timeline.get())) { m_tracks->reset(m_timeline.get()); }
    return true;
}

void TimelineModel::settleTransient() {
    if (!m_transient) return;
    Transient pending = std::move(*m_transient);
    m_transient.reset();
    m_changedClipIds = std::move(pending.clipIds);
    m_changedTrackIds = std::move(pending.trackIds);
    if (pending.takesChanged) ++m_takesRevision;
    {
        const Measurement measurement(*this, "signal_fanout");
        notifyChanges();
        emit sourceChanged();
    }
}

void TimelineModel::notifyChanges() {
    ChangeSet changes;
    changes.fullReplacement = !m_notifiedSnapshot || m_notifiedGeneration != m_generation;
    const auto before = m_notifiedSnapshot ? m_notifiedSnapshot->raw : QJsonObject{};
    const auto& after = m_timeline->raw;
    // Clip-only application already recorded the exact IDs. Avoid comparing
    // the whole clip array again before diffing those clips.
    changes.documentFields = differingKeys(before, after, QStringLiteral("clips"));
    const auto collect = [&](const QString& key, auto& entities, bool& structural) {
        if (changes.documentFields.contains(key)) {
            entityChanges(before.value(key).toArray(), after.value(key).toArray(), entities, structural);
        }
    };
    if (!changes.fullReplacement && m_changedClipIds && m_notifiedSnapshot) {
        auto ids = *m_changedClipIds;
        if (m_transient) { ids.unite(m_transient->clipIds); }
        for (const auto& id : ids) {
            const auto* old = m_notifiedSnapshot->findClip(id.toStdString());
            const auto* next = m_timeline->findClip(id.toStdString());
            const auto fields = differingKeys(old ? old->raw : QJsonObject{}, next ? next->raw : QJsonObject{});
            if (!fields.isEmpty()) { changes.clips.insert(id, fields); }
            changes.clipsStructural = changes.clipsStructural || !old || !next;
        }
        if (!changes.clips.isEmpty() || changes.clipsStructural) { changes.documentFields.insert("clips"); }
    } else {
        if (before.value("clips") != after.value("clips")) { changes.documentFields.insert("clips"); }
        collect("clips", changes.clips, changes.clipsStructural);
    }
    collect("tracks", changes.tracks, changes.tracksStructural);
    collect("markers", changes.markers, changes.markersStructural);
    for (auto it = changes.clips.cbegin(); it != changes.clips.cend(); ++it) {
        if (it.value().contains("notes")) {
            changes.noteClipIds.insert(it.key());
            const auto* old = m_notifiedSnapshot ? m_notifiedSnapshot->findClip(it.key().toStdString()) : nullptr;
            const auto* next = m_timeline->findClip(it.key().toStdString());
            changes.recordNoteRanges(it.key(), old ? old->raw.value("notes").toArray() : QJsonArray{},
                next ? next->raw.value("notes").toArray() : QJsonArray{});
        }
    }
    // Resolved media may change without changing the persisted document.
    if (m_changedClipIds) {
        for (const auto& id : *m_changedClipIds) {
            const auto* old = m_notifiedSnapshot ? m_notifiedSnapshot->findClip(id.toStdString()) : nullptr;
            const auto* next = m_timeline->findClip(id.toStdString());
            if (!old || !next) { continue; }
            if (old->mediaPath != next->mediaPath) { changes.clips[id].insert("mediaPath"); }
            if (old->audioPath != next->audioPath) { changes.clips[id].insert("audioPath"); }
            if (old->originalMediaPath != next->originalMediaPath) { changes.clips[id].insert("originalMediaPath"); }
            if (old->generatedMattePath != next->generatedMattePath) { changes.clips[id].insert("generatedMattePath"); }
        }
    }
    const bool sourcePathChangedValue = changes.fullReplacement ||
        (m_notifiedSnapshot && m_notifiedSnapshot->sourcePath != m_timeline->sourcePath);
    const bool clipCountChangedValue = changes.fullReplacement || !m_notifiedSnapshot ||
        m_notifiedSnapshot->clips.size() != m_timeline->clips.size();
    const auto contentEnd = [this](const nt::Timeline& timeline) {
        double end = timeline.durationMs;
        for (const auto& clip : timeline.clips) { ++m_notificationClipVisits; end = std::max(end, clip.endMs()); }
        return end;
    };
    const bool clipEndsChanged = std::any_of(changes.clips.cbegin(), changes.clips.cend(), [](const auto& fields) {
        return fields.contains("startMs") || fields.contains("durationMs");
    });
    const bool recomputeEnd = changes.fullReplacement || changes.clipsStructural || clipEndsChanged ||
        changes.documentFields.contains("durationMs");
    const double nextEnd = recomputeEnd ? contentEnd(*m_timeline) : m_notifiedContentEnd;
    const bool contentEndChangedValue = changes.fullReplacement || nextEnd != m_notifiedContentEnd;
    m_notifiedContentEnd = nextEnd;
    // Publish the baseline and delta before scalar slots can make a nested edit.
    m_notifiedSnapshot = m_timeline;
    m_notifiedGeneration = m_generation;
    emit changed(changes);
    if (changes.fullReplacement || changes.documentFields.contains("id")) { emit timelineIdChanged(); }
    if (changes.fullReplacement || changes.documentFields.contains("projectId")) { emit projectIdChanged(); }
    if (sourcePathChangedValue) { emit sourcePathChanged(); }
    if (changes.fullReplacement || changes.documentFields.contains("name")) { emit nameChanged(); }
    if (changes.fullReplacement || changes.documentFields.contains("fps")) { emit fpsChanged(); }
    if (changes.fullReplacement || changes.documentFields.contains("dropFrame")) { emit dropFrameChanged(); }
    if (changes.fullReplacement || changes.documentFields.contains("durationMs")) { emit durationMsChanged(); }
    if (changes.fullReplacement || changes.documentFields.contains("width")) { emit canvasWidthChanged(); }
    if (changes.fullReplacement || changes.documentFields.contains("height")) { emit canvasHeightChanged(); }
    if (clipCountChangedValue) { emit clipCountChanged(); }
    if (contentEndChangedValue) { emit contentEndMsChanged(); }
    notifyCompatibility(changes);
}

void TimelineModel::notifyCompatibility(const ChangeSet& changes) {
    if (changes.fullReplacement || m_debugCoarseNotifications) {
        emit clipsChanged();
        emit timelineChanged();
    }
}

bool TimelineModel::patch(const QJsonArray& changed, bool transient) {
    const nt::Timeline& old = *m_timeline;
    QJsonArray clips = old.raw.value(u"clips").toArray();
    std::vector<int> reuse(old.clips.size());
    for (size_t i = 0; i < reuse.size(); ++i) reuse[i] = static_cast<int>(i);
    bool any = false;
    for (const auto& value : changed) {
        const QJsonObject c = value.toObject();
        const nt::Clip* prev = old.findClip(c.value(u"id").toString().toStdString());
        if (!prev) return false;
        if (prev->raw == c) continue;
        const auto i = static_cast<size_t>(prev - old.clips.data());
        clips.replace(static_cast<int>(i), c);
        reuse[i] = -1;
        any = true;
    }
    return any && applyClips(clips, reuse, true, transient);
}

bool TimelineModel::applyClips(const QJsonArray& clips, const std::vector<int>& reuse, bool sameIds, bool transient) {
    const Measurement measurement(*this, "snapshot_and_rows");
    const nt::Timeline& old = *m_timeline;
    QJsonObject raw = old.raw;
    raw.insert(QStringLiteral("clips"), clips);
    QJsonArray changed;
    for (size_t i = 0; i < reuse.size(); ++i) {
        if (reuse[i] < 0) changed.append(clips.at(static_cast<int>(i)));
    }
    std::vector<nt::Clip> parsedClips;
    if (!changed.isEmpty()) {
        // The changed clips parse in a document of their own with the
        // sequence's fields and tracks.
        QJsonObject part = raw;
        part.insert(QStringLiteral("clips"), changed);
        bool cached = true;
        for (const auto& value : changed) {
            const auto object = value.toObject();
            const auto it = m_validatedClips.constFind(object.value("id").toString());
            if (it == m_validatedClips.cend() || it->raw != object) { cached = false; break; }
        }
        if (cached) {
            for (const auto& value : changed) {
                parsedClips.push_back(m_validatedClips.value(value.toObject().value("id").toString()));
            }
        } else {
            nt::ParseResult parsed = [&] {
                const Measurement measurement(*this, "parse");
                return nt::parseTimeline(part);
            }();
            if (!parsed.timeline || parsed.timeline->clips.size() != static_cast<size_t>(changed.size())) { return false; }
            parsedClips = std::move(parsed.timeline->clips);
        }
        m_validatedClips.clear();
        m_validatedNonClip.reset();
        // The parse knows neither the load's base folder nor the server's
        // asset cache: take the media the document's load resolved.
        for (auto& c : parsedClips) {
            c.generatedMattePath = m_mattes.value(c.raw.value("generatedMatte").toObject().value("assetId").toString());
            const auto it = m_media.constFind(mediaKey(c.raw));
            if (it != m_media.constEnd()) {
                c.mediaPath = it->picture;
                c.originalMediaPath = it->originalPicture;
                c.audioPath = it->audio;
            }
        }
    }
    auto normalizedClips = clips;
    QSet<QString> changedIds;
    QSet<QString> changedTracks;
    bool takesChanged = !sameIds;
    std::vector<nt::Clip> nextClips;
    nextClips.reserve(reuse.size());
    size_t k = 0;
    for (size_t i = 0; i < reuse.size(); ++i) {
        if (reuse[i] >= 0) {
            nextClips.push_back(old.clips[static_cast<size_t>(reuse[i])]);
            continue;
        }
        nt::Clip& next = parsedClips[k++];
        if (!takesChanged) {
            const nt::Clip* prev = old.findClip(next.id);
            takesChanged = !prev || prev->raw.value(u"versions") != next.raw.value(u"versions");
        }
        changedIds.insert(QString::fromStdString(next.id));
        if (const nt::Clip* prev = old.findClip(next.id)) changedTracks.insert(QString::fromStdString(prev->trackId));
        changedTracks.insert(QString::fromStdString(next.trackId));
        normalizedClips[static_cast<qsizetype>(i)] = next.raw;
        nextClips.push_back(std::move(next));
    }
    // Every other field (the sequence's and the tracks') stays as loaded.
    nt::Timeline full = copyWithoutClips(old);
    raw.insert("clips", normalizedClips);
    full.raw = std::move(raw);
    full.clips = std::move(nextClips);
    full.revision = nt::nextTimelineRevision();
    if (!sameIds) full.indexClips();
    // In-place patches retain clip offsets. Update only the affected lanes.
    const bool incrementalIndex = sameIds && m_trackIndexSource == m_timeline;
    m_timeline = std::make_shared<const nt::Timeline>(std::move(full));
    ++m_rawStructureEpoch;
    if (incrementalIndex) {
        m_indexChangedTracks = changedTracks;
        if (m_transient) { m_indexChangedTracks.unite(m_transient->trackIds); }
        for (size_t i=0; i<reuse.size(); ++i) {
            if (reuse[i]>=0) { continue; }
            const auto& before=m_trackIndexSource->clips[i];
            const auto& after=m_timeline->clips[i];
            if (before.trackId==after.trackId) { continue; }
            auto& source=m_trackClipIndices[QString::fromStdString(before.trackId)];
            std::erase(source,i);
            m_trackClipIndices[QString::fromStdString(after.trackId)].push_back(i);
        }
        for (const auto& track : changedTracks) {
            auto& indices=m_trackClipIndices[track];
            m_trackIndexVisits+=indices.size();
            std::stable_sort(indices.begin(),indices.end(),[this](size_t a,size_t b) {
                return m_timeline->clips[a].startMs<m_timeline->clips[b].startMs;
            });
            auto& ends=m_trackMaxEnds[track];
            ends.clear();
            double end=-std::numeric_limits<double>::infinity();
            for (const auto i : indices) { end=std::max(end,m_timeline->clips[i].endMs()); ends.push_back(end); }
        }
        m_trackIndexSource=m_timeline;
    }

    m_tracks->rebind(m_timeline.get());
    if (transient) {
        if (!m_transient) m_transient.emplace(Transient{});
        m_transient->clipIds.unite(changedIds);
        m_transient->trackIds.unite(changedTracks);
        m_transient->takesChanged = m_transient->takesChanged || takesChanged;
        emit previewChanged();
        return true;
    }
    if (m_transient) {
        // A full change also carries the transient ones before it.
        changedIds.unite(m_transient->clipIds);
        changedTracks.unite(m_transient->trackIds);
        takesChanged = takesChanged || m_transient->takesChanged;
        m_transient.reset();
    }
    m_changedClipIds = sameIds ? std::optional<QSet<QString>>(std::move(changedIds)) : std::nullopt;
    m_changedTrackIds = std::move(changedTracks);
    if (takesChanged) ++m_takesRevision;
    {
        const Measurement measurement(*this, "signal_fanout");
        notifyChanges();
        emit sourceChanged();
    }
    return true;
}

bool TimelineModel::trackTouched(const QString& trackId) const {
    return !m_changedClipIds || m_changedTrackIds.contains(trackId);
}

bool TimelineModel::clipTouched(const QString& clipId) const {
    return !m_changedClipIds || m_changedClipIds->contains(clipId);
}

const nt::Clip* TimelineModel::findClip(const QString& clipId) const {
    return m_timeline->findClip(clipId.toStdString());
}

void TimelineModel::markAllChanged() {
    m_transient.reset();
    m_changedClipIds.reset();
    ++m_takesRevision;
}

void TimelineModel::markClipsChanged(QSet<QString> clipIds, QSet<QString> trackIds) {
    if (m_transient) {
        // The notification also carries the transient changes before it.
        clipIds.unite(m_transient->clipIds);
        trackIds.unite(m_transient->trackIds);
        if (m_transient->takesChanged) ++m_takesRevision;
        m_transient.reset();
    }
    m_changedClipIds = std::move(clipIds);
    m_changedTrackIds = std::move(trackIds);
}

void TimelineModel::pushCommand(std::unique_ptr<QUndoCommand> command) {
    const Measurement measurement(*this, "undo_stack");
    const QScopedValueRollback<bool> pushing(m_pushingCommand, true);
    // QUndoStack takes ownership and destroys discarded commands on the UI thread.
    m_undo->push(command.release());
}

quint64 TimelineModel::commitEdit(const QString& text, const QJsonArray& before, const QJsonArray& after, int mergeId,
                               bool continuation) {
    const QJsonArray savedBefore = before;
    const QJsonArray savedAfter = after;
    if (m_readOnly || savedBefore == savedAfter) return false;
    const Measurement measurement(*this, "commit_edit");
    const auto liveBefore = clipsJson();
    { const Measurement measurement(*this, "before_command_fanout"); emit beforeCommand(); }
    const auto restored = clipsJson();
    // An external command may have been computed against a transient preview.
    // Apply only its observable changes to the restored committed clips.
    const bool rebased = liveBefore != restored;
    const auto commandBefore = rebased ? restored : savedBefore;
    const auto commandAfter = rebased ? nt::motion::rebaseClipDelta(restored, savedBefore, savedAfter) : savedAfter;
    if (rebased && commandBefore == commandAfter) return false;
    auto beforeDocument = m_timeline->raw;
    beforeDocument.insert("clips", commandBefore);
    auto afterDocument = m_timeline->raw;
    afterDocument.insert("clips", commandAfter);
    const auto token = nextCommandToken();
    auto command = std::make_unique<DocumentCommand>(text, std::move(beforeDocument), std::move(afterDocument),
        [this](const QJsonObject& raw) { replaceFromHistory(raw); }, token, mergeId, continuation);
    pushCommand(std::move(command));
    m_validatedClips.clear();
    m_validatedNonClip.reset();
    return token;
}

bool TimelineModel::moveClip(const QString& clipId, double startMs) {
    const nt::Clip* clip = findClip(clipId);
    if (!clip) return false;
    const QJsonArray before = clipsJson();
    // The typed clips keep the raw array's order.
    const auto i = static_cast<int>(clip - m_timeline->clips.data());
    if (i >= before.size() || before.at(i).toObject().value(u"id").toString() != clipId) return false;
    QJsonObject c = clip->raw;
    c.insert(QStringLiteral("startMs"), std::max(0.0, startMs));
    QJsonArray clips = before;
    clips.replace(i, c);
    return commitEdit(QStringLiteral("Move clip"), before, clips);
}

QJsonArray TimelineModel::markersJson() const {
    return m_timeline->raw.value(u"markers").toArray();
}

QVariantList TimelineModel::markers() const {
    const auto json = markersJson();
    crossing("TimelineModel.markers", [&json] { return json; });
    return json.toVariantList();
}

bool TimelineModel::replaceMarkers(const QJsonArray& incoming) {
    const Measurement measurement(*this, "marker_replace");
    const QJsonArray markers = incoming;
    { const Measurement measurement(*this, "before_command_fanout"); emit beforeCommand(); }
    if (markers == markersJson()) return false;
    nt::Timeline next = *m_timeline;
    next.raw.insert(QStringLiteral("markers"), markers);
    next.revision = nt::nextTimelineRevision();
    m_timeline = std::make_shared<const nt::Timeline>(std::move(next));
    ++m_rawStructureEpoch;
    // No clip changed: the clip change state and the takes stay.
    m_tracks->rebind(m_timeline.get());
    {
        const Measurement measurement(*this, "signal_fanout");
        notifyChanges();
        emit markersChanged();
        emit sourceChanged();
    }
    return true;
}

QString TimelineModel::addMarker(double timeMs, const QString& label) {
    if (m_readOnly) return {};
    // makeMarker: a fresh id, the time rounded to whole ms and not negative.
    const QString id = QUuid::createUuid().toString(QUuid::Id128);
    QJsonArray after = markersJson();
    after.append(QJsonObject{{QStringLiteral("id"), id},
                             {QStringLiteral("timeMs"), std::max(0.0, std::round(timeMs))},
                             {QStringLiteral("label"), label}});
    pushCommand(std::make_unique<MarkersCommand>(this, markersJson(), after, QStringLiteral("Add marker")));
    return id;
}

bool TimelineModel::deleteMarker(const QString& markerId) {
    if (m_readOnly) return false;
    QJsonArray after;
    const QJsonArray before = markersJson();
    for (const QJsonValue& m : before) {
        if (m.toObject().value(u"id").toString() != markerId) after.append(m);
    }
    if (after.size() == before.size()) return false;
    pushCommand(std::make_unique<MarkersCommand>(this, before, after, QStringLiteral("Delete marker")));
    return true;
}

void TimelineModel::close() {
    nt::Timeline empty;
    empty.name = m_timeline->name;
    empty.fps = m_timeline->fps;
    empty.width = m_timeline->width;
    empty.height = m_timeline->height;
    setTimeline(std::move(empty));
}

void TimelineModel::setReadOnly(bool readOnly) {
    if (m_readOnly == readOnly) return;
    m_readOnly = readOnly;
    if (readOnly) m_undo->clear();
    emit readOnlyChanged();
}

quint64 TimelineModel::applyEdit(const QString& name, const QJsonObject& payload) {
    return applyEdit(name, payload, nt::app::findEdit(name));
}

quint64 TimelineModel::applyEdit(const QString& name, const QJsonObject& payload,
                                const std::function<QJsonObject(QJsonObject, const QJsonObject&)>& edit) {
    if (m_readOnly || !edit) {
        return false;
    }
    const Measurement measurement(*this, "apply_edit");
    if (const auto* typed = edit.target<nt::app::RegisteredTypedEdit>()) {
        const auto runTyped = [&](const nt::Timeline& snapshot) {
            try { return typed->typed(snapshot, payload); }
            catch (const std::exception& error) {
                qWarning("edit %s failed: %s", qPrintable(name), error.what());
                return nt::app::TypedEditResult{};
            }
        };
        auto before = m_timeline;
        auto result = runTyped(*before);
        if (!result.snapshot) { return 0; }
        const QPointer<TimelineModel> owner(this);
        emit beforeCommand();
        if (!owner || m_readOnly) { return 0; }
        if (m_timeline != before) {
            before = m_timeline;
            result = runTyped(*before);
            if (!result.snapshot) { return 0; }
        }
        const auto token = nextCommandToken();
        const auto after = result.snapshot;
        const auto changes = result.changes;
        const auto structureEpoch = m_rawStructureEpoch;
        const bool notesOnly = !changes.fullReplacement && !changes.clips.isEmpty() && !changes.clipsStructural &&
            !changes.tracksStructural && !changes.markersStructural && changes.tracks.isEmpty() && changes.markers.isEmpty() &&
            changes.documentFields == QSet<QString>{QStringLiteral("clips")} &&
            std::all_of(changes.clips.cbegin(), changes.clips.cend(), [](const auto& fields) {
                return fields.size() == 1 && fields.contains("notes");
            });
        auto command = std::make_unique<DocumentCommand>(name, before, after,
            [owner, changes, notesOnly](const QJsonObject& raw, const DocumentCommand::Snapshot& snapshot,
                                        const DocumentCommand::Snapshot& opposite, quint64 commandEpoch,
                                        const std::vector<nt::app::ClipNoteDelta>& noteDeltas) {
                if (!owner) { return; }
                if (!snapshot) { owner->replaceFromHistory(raw); return; }
                emit owner->beforeCommand();
                if (!owner) { return; }
                const auto previous = owner->m_timeline;
                const bool epochMatches = notesOnly && commandEpoch != 0 && commandEpoch == owner->m_rawStructureEpoch;
                auto next = notesOnly ? *previous : *snapshot;
                auto notification = changes;
                bool verifiedNotesFastPath = false;
                if (notesOnly) {
                    auto clips = next.raw.value("clips").toArray();
                    if (epochMatches && !noteDeltas.empty() && opposite) {
                        bool allMatch = true;
                        bool anyChanged = false;
                        for (const auto& delta : noteDeltas) {
                            const auto key = delta.clipId.toStdString();
                            const auto* current = previous->findClip(key);
                            const auto* target = snapshot->findClip(key);
                            const auto* expectedFrom = opposite->findClip(key);
                            if (!current || !target || !expectedFrom || !current->notes ||
                                current->notes != expectedFrom->notes) {
                                allMatch = false;
                                break;
                            }
                            const auto index = static_cast<std::size_t>(current - previous->clips.data());
                            auto& clip = next.clips[index];
                            if (target->notes != current->notes) {
                                clip.notes = target->notes;
                                clip.raw.insert("notes", target->raw.value("notes"));
                                clips.replace(static_cast<qsizetype>(index), clip.raw);
                                anyChanged = true;
                            }
                        }
                        if (allMatch) {
                            if (!anyChanged) { return; }
                            next.raw.insert("clips", clips);
                            verifiedNotesFastPath = true;
                        } else {
                            next = *previous;
                            clips = next.raw.value("clips").toArray();
                        }
                    }
                    if (!verifiedNotesFastPath) {
                        ++owner->m_noteHistoryScans;
                        notification.noteRanges.clear();
                        // Runtime media paths and live mixer handoffs can change between
                        // checkpoints. A note undo replaces only the cached note arrays.
                        for (auto it = changes.clips.cbegin(); it != changes.clips.cend(); ++it) {
                            const auto* target = snapshot->findClip(it.key().toStdString());
                            const auto* current = previous->findClip(it.key().toStdString());
                            if (!target || !current) { owner->replaceFromHistory(raw, false); return; }
                            notification.recordNoteRanges(it.key(), current->raw.value("notes").toArray(), target->raw.value("notes").toArray());
                            const auto index = static_cast<std::size_t>(current - previous->clips.data());
                            auto& clip = next.clips[index];
                            clip.notes = target->notes;
                            clip.raw.insert("notes", target->raw.value("notes"));
                            clips.replace(static_cast<qsizetype>(index), clip.raw);
                        }
                        next.raw.insert("clips", clips);
                    }
                }
                if (!verifiedNotesFastPath) {
                    const auto project = previous->raw.value("projectId");
                    if (project.isUndefined()) { next.raw.remove("projectId"); }
                    else { next.raw.insert("projectId", project); }
                    auto expected = raw;
                    if (project.isUndefined()) { expected.remove("projectId"); }
                    else { expected.insert("projectId", project); }
                    if (notesOnly && next.raw != expected) {
                        // Settlement can change fields beyond the original note
                        // patch. Replay the complete checkpoint through the codec.
                        owner->replaceFromHistory(raw, false);
                        return;
                    }
                    if (next.raw == previous->raw) { return; }
                }
                if (!notesOnly) { ++owner->m_rawStructureEpoch; }
                next.revision = nt::nextTimelineRevision();
                owner->m_timeline = std::make_shared<const nt::Timeline>(std::move(next));
                if (notesOnly && owner->m_trackIndexSource == previous) {
                    // Note patches keep track membership, clip offsets and prefix ends.
                    owner->m_trackIndexSource = owner->m_timeline;
                    owner->m_indexChangedTracks.clear();
                    for (auto it = changes.clips.cbegin(); it != changes.clips.cend(); ++it) {
                        const auto* clip = owner->findClip(it.key());
                        if (clip) { owner->m_indexChangedTracks.insert(QString::fromStdString(clip->trackId)); }
                    }
                }
                owner->m_changedClipIds = QSet<QString>{};
                owner->m_changedTrackIds = QSet<QString>{};
                for (auto it = changes.clips.cbegin(); it != changes.clips.cend(); ++it) { owner->m_changedClipIds->insert(it.key()); }
                owner->m_tracks->rebind(owner->m_timeline.get());
                const Measurement fanout(*owner, "signal_fanout");
                {
                    const Measurement notify(*owner, "typed_change_notification");
                    if (notesOnly && owner->m_notifiedSnapshot == previous && owner->m_notifiedGeneration == owner->m_generation && !owner->m_transient) {
                        // The registry already computed the exact note ranges. No
                        // scalar document property changes in a note-only patch.
                        owner->m_notifiedSnapshot = owner->m_timeline;
                        emit owner->changed(notification);
                        if (owner) { owner->notifyCompatibility(notification); }
                    } else { owner->notifyChanges(); }
                }
                if (!owner) { return; }
                { const Measurement source(*owner, "source_notification"); emit owner->sourceChanged(); }
            }, token, changes, structureEpoch, std::move(result.noteDeltas));
        pushCommand(std::move(command));
        return token;
    }
    // False when nothing changed or `after` is not a valid document. `before` is the current document.
    m_validatedClips.clear();
    m_validatedNonClip.reset();
    // An edit that cannot apply to this document throws (ClipOps' OpError).
    // That leaves the document as it was instead of ending the process.
    const auto run = [&](const QJsonObject& raw) -> std::optional<QJsonObject> {
        try {
            const Measurement measurement(*this, "edit_function");
            return edit(raw, payload);
        } catch (const std::exception& error) {
            qWarning("edit %s failed: %s", qPrintable(name), error.what());
            return std::nullopt;
        }
    };
    const auto snapshot = m_timeline;
    auto before = snapshot->raw;
    auto after = run(before);
    if (!after || !validateDocument(before, *after)) { return false; }
    { const Measurement measurement(*this, "before_command_fanout"); emit beforeCommand(); }
    if (m_timeline != snapshot && m_timeline->raw != before) {
        before = m_timeline->raw;
        after = run(before);
        if (!after || !validateDocument(before, *after)) { return false; }
    }
    const auto token = nextCommandToken();
    const QPointer<TimelineModel> owner(this);
    const QHash<QString, QString> musicLabels{
        {QStringLiteral("insert_time"), tr("Insert silence")}, {QStringLiteral("delete_time"), tr("Delete section")},
        {QStringLiteral("duplicate_range"), tr("Duplicate section")}, {QStringLiteral("paste_range"), tr("Paste section")},
        {QStringLiteral("music.setAutoCrossfade"), tr("Set automatic crossfade")}, {QStringLiteral("set_clip_params"), tr("Set clip parameters")}, {QStringLiteral("join_clips"), tr("Join clips")}, {QStringLiteral("loop_clip"), tr("Loop clip")}, {QStringLiteral("duplicate_clip"), tr("Repeat clip")},
        {QStringLiteral("move_clip"), tr("Move clip")}, {QStringLiteral("split_clip"), tr("Split clip")},
        {QStringLiteral("trim_clip"), tr("Trim clip")}, {QStringLiteral("add_media_clip"), tr("Add media clip")}};
    auto command = std::make_unique<DocumentCommand>(musicLabels.value(name, name), before, *after,
        [owner](const QJsonObject& raw) { if (owner) owner->replaceFromHistory(raw); }, token);
    pushCommand(std::move(command));
    m_validatedClips.clear();
    m_validatedNonClip.reset();
    return token;
}

bool TimelineModel::validateDocument(const QJsonObject& before, const QJsonObject& after, bool allowNoop) {
    const Measurement measurement(*this, "validation");
    m_validatedClips.clear();
    m_validatedNonClip.reset();
    const auto keys = differingKeys(before, after);
    if (keys.isEmpty()) {
        return allowNoop;
    }
    if (onlyKey(keys, QStringLiteral("clips"))) {
        if (!after.value("clips").isArray()) {
            return false;
        }
        QJsonArray changed;
        for (const auto& value : after.value("clips").toArray()) {
            if (!value.isObject()) {
                return false;
            }
            const auto clip = value.toObject();
            const nt::Clip* existing = m_timeline->findClip(clip.value("id").toString().toStdString());
            if (!existing || existing->raw != clip) {
                changed.append(clip);
            }
        }
        if (!changed.isEmpty()) {
            auto part = after;
            part.insert("clips", changed);
            ++m_clipValidationParses;
            auto parsed = [&] {
                const Measurement parseScope(*this, "parse");
                return nt::parseTimeline(part);
            }();
            if (!parsed.timeline || parsed.timeline->clips.size() != static_cast<size_t>(changed.size())) {
                return false;
            }
            for (auto& clip : parsed.timeline->clips) {
                m_validatedClips.insert(QString::fromStdString(clip.id), std::move(clip));
            }
        }
        return true;
    }
    if (onlyKey(keys, QStringLiteral("markers"))) {
        return after.value("markers").isArray();
    }
    if (!keys.contains(QStringLiteral("clips"))) {
        if (keys.contains(QStringLiteral("markers")) && after.contains(QStringLiteral("markers")) &&
            !after.value(QStringLiteral("markers")).isArray()) {
            return false;
        }
        if (!touchesParsedNonClip(keys)) {
            return true;
        }
        auto part = after;
        part.remove(QStringLiteral("clips"));
        auto parsed = [&] {
            const Measurement parseScope(*this, "parse");
            return nt::parseTimeline(part);
        }();
        if (!parsed.timeline) {
            return false;
        }
        if (keys.contains(QStringLiteral("tracks")) && !tracksCoverClips(parsed.timeline->tracks, m_timeline->clips)) {
            return false;
        }
        m_validatedNonClip = ValidatedNonClip{std::move(part), std::move(*parsed.timeline), m_timeline->revision};
        return true;
    }
    ++m_clipValidationParses;
    const Measurement parseScope(*this, "parse");
    return nt::parseTimeline(after).timeline.has_value();
}

bool TimelineModel::replaceFromHistory(QJsonObject raw, bool notifyBefore) {
    // No edit changes the project. The server can move the timeline to another
    // project while it is open (setProjectId), and undo must not move it back.
    const auto project = m_timeline->raw.value(QStringLiteral("projectId"));
    if (project.isUndefined()) { raw.remove(QStringLiteral("projectId")); }
    else { raw.insert(QStringLiteral("projectId"), project); }
    return replaceDocument(raw, notifyBefore);
}

bool TimelineModel::setProjectId(const QString& projectId) {
    if (projectId.isEmpty() || m_timeline->raw.value(QStringLiteral("projectId")).toString() == projectId) { return false; }
    auto raw = m_timeline->raw;
    raw.insert(QStringLiteral("projectId"), projectId);
    return replaceDocument(raw);
}

bool TimelineModel::replaceDocument(const QJsonObject& incoming, bool notifyBefore) {
    const Measurement measurement(*this, "document_replace");
    const QJsonObject raw = incoming;
    if (notifyBefore) { const Measurement measurement(*this, "before_command_fanout"); emit beforeCommand(); }
    const auto keys = differingKeys(m_timeline->raw, raw);
    if (keys.isEmpty()) {
        return false;
    }
    if (onlyKey(keys, QStringLiteral("clips")) && raw.contains("clips")) {
        return replaceClips(raw.value("clips").toArray());
    }
    if (onlyKey(keys, QStringLiteral("markers")) && raw.contains("markers")) {
        return replaceMarkers(raw.value("markers").toArray());
    }
    const bool clipsSame = !keys.contains(QStringLiteral("clips"));
    const bool tracksChanged = keys.contains(QStringLiteral("tracks"));
    const bool markersChangedValue = keys.contains(QStringLiteral("markers"));
    // Keeps the old snapshot alive: the track rows compare against it.
    const auto previous = m_timeline;
    nt::Timeline next;
    if (clipsSame) {
        if (!touchesParsedNonClip(keys)) {
            m_validatedNonClip.reset();
            next = *previous;
            next.raw = raw;
        } else {
            // Only the sequence's fields or the tracks changed: parse them alone and keep the typed clips.
            auto part = raw;
            part.remove(QStringLiteral("clips"));
            if (m_validatedNonClip && m_validatedNonClip->sourceRevision == previous->revision &&
                m_validatedNonClip->part == part) {
                next = std::move(m_validatedNonClip->timeline);
                m_validatedNonClip.reset();
            } else {
                m_validatedNonClip.reset();
                auto parsed = [&] {
                    const Measurement measurement(*this, "parse");
                    return nt::parseTimeline(part);
                }();
                if (!parsed.timeline) {
                    return false;
                }
                if (tracksChanged && !tracksCoverClips(parsed.timeline->tracks, previous->clips)) {
                    return false;
                }
                next = std::move(*parsed.timeline);
            }
            next.raw = raw;
            next.clips = previous->clips;
            next.clipIndex = previous->clipIndex;
        }
    } else {
        m_validatedNonClip.reset();
        ++m_clipValidationParses;
        auto parsed = [&] {
            const Measurement measurement(*this, "parse");
            return nt::parseTimeline(raw);
        }();
        if (!parsed.timeline) {
            return false;
        }
        next = std::move(*parsed.timeline);
        for (auto& clip : next.clips) {
            clip.generatedMattePath = m_mattes.value(clip.raw.value("generatedMatte").toObject().value("assetId").toString());
            const auto media = m_media.constFind(mediaKey(clip.raw));
            if (media != m_media.constEnd()) {
                clip.mediaPath = media->picture;
                clip.originalMediaPath = media->originalPicture;
                clip.audioPath = media->audio;
            }
        }
    }
    next.matteClipId = previous->matteClipId;
    next.matteEffectId = previous->matteEffectId;
    next.sourcePath = previous->sourcePath;
    next.revision = nt::nextTimelineRevision();
    m_timeline = std::make_shared<const nt::Timeline>(std::move(next));
    if (!onlyKey(keys, QStringLiteral("projectId"))) { ++m_rawStructureEpoch; }
    if (clipsSame) {
        // No clip changed: every lane keeps its rows and rebases.
        markClipsChanged({}, {});
    } else {
        markAllChanged();
    }
    if (!tracksChanged) {
        m_tracks->rebind(m_timeline.get());
    } else if (!m_tracks->refresh(m_timeline.get())) {
        m_tracks->reset(m_timeline.get());
    }
    {
        const Measurement measurement(*this, "signal_fanout");
        notifyChanges();
        if (markersChangedValue) { emit markersChanged(); }
        emit sourceChanged();
    }
    return true;
}

void TimelineModel::registerMedia(const nt::Clip& media) {
    const auto key = mediaKey(media.raw);
    m_media.insert(key, {media.mediaPath, media.originalMediaPath, media.audioPath});
    const QString matteId = media.raw.value("generatedMatte").toObject().value("assetId").toString();
    if (!matteId.isEmpty() && !media.generatedMattePath.empty()) {
        m_mattes.insert(matteId, media.generatedMattePath);
    }
    auto next = *m_timeline;
    QSet<QString> changedIds;
    QSet<QString> changedTracks;
    for (auto& clip : next.clips) {
        bool changed = false;
        if (mediaKey(clip.raw) == key &&
            (clip.mediaPath != media.mediaPath || clip.originalMediaPath != media.originalMediaPath ||
             clip.audioPath != media.audioPath)) {
            clip.mediaPath = media.mediaPath;
            clip.originalMediaPath = media.originalMediaPath;
            clip.audioPath = media.audioPath;
            changed = true;
        }
        if (!matteId.isEmpty() && !media.generatedMattePath.empty() &&
            clip.raw.value("generatedMatte").toObject().value("assetId").toString() == matteId &&
            clip.generatedMattePath != media.generatedMattePath) {
            clip.generatedMattePath = media.generatedMattePath;
            changed = true;
        }
        if (changed) {
            changedIds.insert(QString::fromStdString(clip.id));
            changedTracks.insert(QString::fromStdString(clip.trackId));
        }
    }
    if (changedIds.isEmpty()) { return; }
    next.revision = nt::nextTimelineRevision();
    m_timeline = std::make_shared<const nt::Timeline>(std::move(next));
    // Only the matching clips changed, and no take did.
    markClipsChanged(std::move(changedIds), std::move(changedTracks));
    m_tracks->rebind(m_timeline.get());
    {
        const Measurement measurement(*this, "signal_fanout");
        notifyChanges();
        emit sourceChanged();
    }
}

QSet<QString> TimelineModel::resolvedMediaPaths() const {
    QSet<QString> paths;
    for (const auto& media : m_media) {
        if (!media.picture.empty()) paths.insert(QString::fromStdString(media.picture));
        if (!media.originalPicture.empty()) paths.insert(QString::fromStdString(media.originalPicture));
        if (!media.audio.empty()) paths.insert(QString::fromStdString(media.audio));
    }
    for (const auto& matte : m_mattes) {
        if (!matte.empty()) paths.insert(QString::fromStdString(matte));
    }
    return paths;
}

void TimelineModel::registerMatteMedia(const QString& assetId, const std::string& path) {
    if (assetId.isEmpty()) { return; }
    m_mattes.insert(assetId, path);
    auto next = *m_timeline;
    QSet<QString> changedIds;
    QSet<QString> changedTracks;
    for (auto& clip : next.clips) {
        if (clip.raw.value("generatedMatte").toObject().value("assetId").toString() == assetId &&
            clip.generatedMattePath != path) {
            clip.generatedMattePath = path;
            changedIds.insert(QString::fromStdString(clip.id));
            changedTracks.insert(QString::fromStdString(clip.trackId));
        }
    }
    if (changedIds.isEmpty()) { return; }
    next.revision = nt::nextTimelineRevision();
    m_timeline = std::make_shared<const nt::Timeline>(std::move(next));
    // Only the matching clips changed, and no take did.
    markClipsChanged(std::move(changedIds), std::move(changedTracks));
    m_tracks->rebind(m_timeline.get());
    {
        const Measurement measurement(*this, "signal_fanout");
        notifyChanges();
        emit sourceChanged();
    }
}

bool TimelineModel::settleDocument(const QJsonObject& document) {
    {
        const Measurement measurement(*this, "parse");
        if (!nt::parseTimeline(document).timeline) { return false; }
    }
    const auto before = m_timeline->raw;
    const QJsonObject incoming = document;
    { const Measurement measurement(*this, "before_command_fanout"); emit beforeCommand(); }
    const auto restored = m_timeline->raw;
    const auto after = before == restored ? incoming : nt::motion::rebaseDocumentDelta(restored, before, incoming);
    if (!replaceDocument(after)) { return false; }
    emit commandSettled();
    return true;
}

bool TimelineModel::settleCommand(quint64 token, const QJsonObject& document) {
    if (token == 0) { return false; }
    for (int i = 0; i < m_undo->count(); ++i) {
        const auto* command = dynamic_cast<const DocumentCommand*>(m_undo->command(i));
        if (!command || command->token() != token) { continue; }
        if (i + 1 != m_undo->count()) { return false; }
        {
            const Measurement measurement(*this, "parse");
            if (!nt::parseTimeline(document).timeline) { return false; }
        }
        QJsonObject settled = document;
        const bool current = m_undo->index() == i + 1;
        if (current) {
            const auto before = m_timeline->raw;
            { const Measurement measurement(*this, "before_command_fanout"); emit beforeCommand(); }
            // A listener can put its running edit on the stack, and then this token is stale.
            if (i + 1 != m_undo->count()) { return false; }
            const auto restored = m_timeline->raw;
            if (before != restored) { settled = nt::motion::rebaseDocumentDelta(restored, before, settled); }
        }
        {
            const Measurement measurement(*this, "parse");
            if (!nt::parseTimeline(settled).timeline) { return false; }
        }
        // QUndoStack exposes commands as const, but owns the mutable command.
        const_cast<DocumentCommand*>(command)->settle(settled);
        if (current && replaceDocument(settled)) { emit commandSettled(); }
        return true;
    }
    return false;
}

namespace {
QString deviceKey(const QString& track, const QString& device, const QString& param) {
    return track + QChar(0x1f) + device + QChar(0x1f) + param;
}
QJsonObject deviceValues(QJsonObject object, bool instrument) {
    QJsonObject result;
    const auto collect = [&](const QJsonObject& fields, const QString& prefix) {
        for (auto it=fields.begin();it!=fields.end();++it) {
            if (it.value().isDouble()) { result[prefix+it.key()]=it.value(); }
        }
    };
    if (instrument) {
        if (object["type"]=="sampler") { object=nt::midi::samplerSpecToJson(nt::midi::samplerSpecFromJson(object)); }
        const auto type=object["type"].toString();
        if (type=="bass") { object=nt::midi::bassParamsToJson(nt::midi::bassParamsFromJson(object)); }
        else if (type=="wavetable") { object=nt::midi::wavetableParamsToJson(nt::midi::wavetableParamsFromJson(object)); }
        else if (type=="modal") { object=nt::midi::modalParamsToJson(nt::midi::modalParamsFromJson(object)); }
        for (const auto& entry:nt::automation::instrumentAutomationSpecs(object)) {
            const auto spec=entry.toObject(); result[spec["target"].toObject()["param"].toString()]=spec["value"];
        }
        for (const auto* osc:{"oscA","oscB"}) {
            const auto fields=object[osc].toObject();
            for (auto it=fields.begin();it!=fields.end();++it) {
                if (!it.value().isDouble()) { continue; }
                auto field=it.key(); field[0]=field[0].toUpper(); result[QString::fromLatin1(osc)+field]=it.value();
            }
        }
        for (const auto* env:{"amp","mod"}) {
            const auto fields=object[QString::fromLatin1(env)+"Env"].toObject();
            for (auto it=fields.begin();it!=fields.end();++it) {
                if (!it.value().isDouble()) { continue; }
                auto field=it.key(); field[0]=field[0].toUpper(); result[QString::fromLatin1(env)+field]=it.value();
            }
        }
        if ((object["type"]=="vst" || object["type"]=="drum") && !object.contains("gainDb")) { object["gainDb"]=0.; }
    } else {
        auto type=object["type"].toString();
        if (type=="fable") { type="fable:"+object["kind"].toString(); }
        const auto defaults=nt::automation::trackEffectDefaults(type);
        for (auto it=defaults.begin();it!=defaults.end();++it) {
            if (!object.contains(it.key())) { object[it.key()]=it.value(); }
        }
        auto params=defaults["params"].toObject();
        const auto stored=object["params"].toObject();
        for (auto it=stored.begin();it!=stored.end();++it) { params[it.key()]=it.value(); }
        object["params"]=params;
        collect(object["params"].toObject(),{});
    }
    collect(object,{});
    return result;
}
}
void TimelineModel::setDeviceOverride(const QString& trackId,const QString& deviceId,const QJsonObject& patch,bool hold) {
    if (readOnly() && !patch.isEmpty()) { return; }
    const auto current=snapshot();
    const auto* track=current->findTrack(trackId.toStdString());
    const auto& parameters=trackId.isEmpty() ? current->masterDeviceParameters : track ? track->deviceParameters : current->masterDeviceParameters;
    if (!trackId.isEmpty() && !track) { return; }
    if (track && track->locked && !patch.isEmpty()) { return; }
    const auto device=deviceId.toStdString();
    const auto values=patch.contains("params") ? patch["params"].toObject() : patch;
    for (const auto& parameter:parameters) {
        const auto name=QString::fromStdString(parameter.name);
        if (parameter.deviceId!=device || (!hold && !patch.isEmpty() && !values.contains(name))) { continue; }
        auto& state=*parameter.state;
        const double value=values[name].isDouble() ? values[name].toDouble() : std::numeric_limits<double>::quiet_NaN();
        nt::MixerReturn::Snapshot next;
        if (std::isfinite(value)) {
            next.untilPlan=hold; next.startMs=0; next.values.fill(value);
        }
        state.volumeReturn.publish(next);
    }
    if (const auto revision=m_deviceRevisions.value(trackId)) { revision->fetch_add(1,std::memory_order_release); }
}
bool TimelineModel::sendInstrumentParameter(const QString& trackId,int index,double normalized) {
    if (readOnly() || !std::isfinite(normalized)) { return false; }
    const auto link=m_instrumentLinks.value(trackId);
    return link && link->send(index,static_cast<float>(std::clamp(normalized,0.,1.)));
}
std::shared_ptr<const nt::Timeline> TimelineModel::snapshot() const {
    if (m_mixerSnapshotSource==m_timeline && m_mixerSnapshot) { return m_mixerSnapshot; }
    auto next=std::make_shared<nt::Timeline>(*m_timeline);
    QSet<QString> present;
    QSet<QString> deviceKeys;
    const auto attachDevices=[&](const QString& trackId,const QJsonObject& raw,std::vector<nt::DeviceParameter>& parameters) {
        auto& revision=m_deviceRevisions[trackId];
        // The model and audio plans share this lock-free input revision.
        if (!revision) { revision=std::make_shared<std::atomic<std::uint64_t>>(0); }
        const auto append=[&](const QString& device,const QJsonObject& values) {
            for (auto it=values.begin();it!=values.end();++it) {
                const auto key=deviceKey(trackId,device,it.key()); deviceKeys.insert(key);
                auto& state=m_deviceOverrides[key];
                // Both the model and immutable plans retain the handoff until their last release.
                if (!state) { state=std::make_shared<nt::MixerOverride>(); }
                parameters.push_back({device.toStdString(),it.key().toStdString(),it.value().toDouble(),state,revision,state->volumeReturn.generation()});
            }
        };
        if (raw["instrument"].isObject()) { append("instrument",deviceValues(raw["instrument"].toObject(),true)); }
        for (const auto& value:raw["effects"].toArray()) {
            const auto effect=value.toObject(); append(effect["id"].toString(),deviceValues(effect,false));
        }
    };
    attachDevices({},next->raw["master"].toObject(),next->masterDeviceParameters);
    auto& master=m_masterMixerOverride;
    // The model and immutable audio plans share this atomic handoff.
    if (!master) { master=std::make_shared<nt::MixerOverride>(); }
    next->masterMixerOverride=master;
    for (auto& track:next->tracks) {
        if (track.type!=nt::TrackType::Audio && track.type!=nt::TrackType::Midi) { continue; }
        const auto id=QString::fromStdString(track.id); present.insert(id);
        auto& state=m_mixerOverrides[id];
        // Every published sound track already has its handoff, including before its first gesture.
        if (!state) { state=std::make_shared<nt::MixerOverride>(); }
        track.mixerOverride=state;
        attachDevices(id,track.raw,track.deviceParameters);
        if (track.type==nt::TrackType::Midi) {
            auto& link=m_instrumentLinks[id];
            // The model and every plan built for this track share the editor link.
            if (!link) { link=std::make_shared<nt::InstrumentParameterLink>(); }
            track.instrumentLink=link;
        }
    }
    for (auto i=m_instrumentLinks.begin();i!=m_instrumentLinks.end();) {
        if (present.contains(i.key())) { ++i; } else { i=m_instrumentLinks.erase(i); }
    }
    for (auto i=m_mixerOverrides.begin();i!=m_mixerOverrides.end();) {
        if (present.contains(i.key())) { ++i; continue; }
        i.value()->volumeReturn.publish({}); i.value()->panReturn.publish({});
        i.value()->volumeDb.store(std::numeric_limits<double>::quiet_NaN(),std::memory_order_release);
        i.value()->pan.store(std::numeric_limits<double>::quiet_NaN(),std::memory_order_release);
        i=m_mixerOverrides.erase(i);
    }
    for (auto it=m_deviceOverrides.begin();it!=m_deviceOverrides.end();) {
        if (deviceKeys.contains(it.key())) { ++it; continue; }
        it.value()->volumeReturn.publish({});
        it.value()->volumeDb.store(std::numeric_limits<double>::quiet_NaN(),std::memory_order_release);
        const auto trackId=it.key().section(QChar(0x1f),0,0);
        if (const auto revision=m_deviceRevisions.value(trackId)) { revision->fetch_add(1,std::memory_order_release); }
        it=m_deviceOverrides.erase(it);
    }
    for (auto it=m_deviceRevisions.begin();it!=m_deviceRevisions.end();) {
        if (it.key().isEmpty() || present.contains(it.key())) { ++it; continue; }
        it.value()->fetch_add(1,std::memory_order_release);
        it=m_deviceRevisions.erase(it);
    }
    m_mixerSnapshotSource=m_timeline; m_mixerSnapshot=next;
    return next;
}
void TimelineModel::setMixerOverride(const QString& trackId,const QString& param,std::optional<double> value,bool master) {
    if ((master && param!="volumeDb") || (param!="volumeDb" && param!="pan")) { return; }
    auto state=master ? m_masterMixerOverride : m_mixerOverrides.value(trackId);
    if (!state) {
        if (!value || (!master && !m_timeline->findTrack(trackId.toStdString()))) { return; }
        state=std::make_shared<nt::MixerOverride>();
        if (master) { m_masterMixerOverride=state; } else { m_mixerOverrides.insert(trackId,state); }
    }
    if (!value) { (param=="volumeDb" ? state->volumeReturn : state->panReturn).publish({}); }
    auto& slot=param=="volumeDb" ? state->volumeDb : state->pan;
    const double next=value.value_or(std::numeric_limits<double>::quiet_NaN());
    const double previous=slot.exchange(next,std::memory_order_release);
    if (previous!=next && !(std::isnan(previous) && std::isnan(next))) { emit mixerOverrideChanged(trackId,param); }
}
void TimelineModel::holdMixerOverride(const QString& trackId,const QString& param,double value,bool master) {
    const auto state=master ? m_masterMixerOverride : m_mixerOverrides.value(trackId);
    if (!state || (param!="volumeDb" && param!="pan") || !std::isfinite(value)) { return; }
    nt::MixerReturn::Snapshot hold;
    hold.untilPlan=true;
    hold.values.fill(param=="volumeDb" ? std::pow(10.,value/20.) : value);
    (param=="volumeDb" ? state->volumeReturn : state->panReturn).publish(hold);
    (param=="volumeDb" ? state->volumeDb : state->pan).store(std::numeric_limits<double>::quiet_NaN(),std::memory_order_release);
    emit mixerOverrideChanged(trackId,param);
}
void TimelineModel::releaseMixerOverride(const QString& trackId,const QString& param,double endMs,double value,double after) {
    const auto state=m_mixerOverrides.value(trackId);
    if (!state) { return; }
    nt::MixerReturn::Snapshot ramp; ramp.startMs=endMs;
    for (std::size_t i=0;i<ramp.values.size();++i) {
        const double v=value+(after-value)*static_cast<double>(i)/20.;
        ramp.values[i]=param=="volumeDb" ? std::pow(10.,v/20.) : v;
    }
    (param=="volumeDb" ? state->volumeReturn : state->panReturn).publish(ramp);
    (param=="volumeDb" ? state->volumeDb : state->pan).store(std::numeric_limits<double>::quiet_NaN(),std::memory_order_release);
    emit mixerOverrideChanged(trackId,param);
}

AutomationRecorder* TimelineModel::automationRecorder() {
    if (!m_automationRecorder) {
        m_automationRecorder=std::make_unique<AutomationRecorder>();
        m_automationRecorder->setTimeline(this);
    }
    return m_automationRecorder.get();
}
TimelineModel::~TimelineModel() {
    m_automationRecorder.reset();
    clearMixerOverrides();
}
void TimelineModel::clearMixerOverrides() {
    for (const auto& state:m_deviceOverrides) {
        state->volumeReturn.publish({});
        state->volumeDb.store(std::numeric_limits<double>::quiet_NaN(),std::memory_order_release);
    }
    for (const auto& revision:m_deviceRevisions) { revision->fetch_add(1,std::memory_order_release); }
    m_deviceOverrides.clear();
    m_deviceRevisions.clear();
    if (m_masterMixerOverride) {
        m_masterMixerOverride->volumeReturn.publish({});
        m_masterMixerOverride->volumeDb.store(std::numeric_limits<double>::quiet_NaN(),std::memory_order_release);
        m_masterMixerOverride.reset();
    }
    for (const auto& state : m_mixerOverrides) {
        state->volumeReturn.publish({}); state->panReturn.publish({});
        state->volumeDb.store(std::numeric_limits<double>::quiet_NaN(),std::memory_order_release);
        state->pan.store(std::numeric_limits<double>::quiet_NaN(),std::memory_order_release);
    }
    m_mixerOverrides.clear();
    m_mixerSnapshot.reset(); m_mixerSnapshotSource.reset();
}
std::optional<double> TimelineModel::mixerOverrideValue(const QString& trackId, const QString& param,bool master) const {
    const auto state=master ? m_masterMixerOverride : m_mixerOverrides.value(trackId);
    if (!state) { return {}; }
    const double value=(param=="pan" ? state->pan : state->volumeDb).load(std::memory_order_relaxed);
    return std::isfinite(value) ? std::optional<double>(value) : std::nullopt;
}

const std::vector<size_t>& TimelineModel::trackClipIndices(const QString& trackId) const {
    if (m_trackIndexSource != m_timeline) {
        m_indexChangedTracks.clear();
        auto previousIndices=std::move(m_trackClipIndices);
        m_trackClipIndices.clear();
        auto previousEnds=std::move(m_trackMaxEnds);
        m_trackMaxEnds.clear();
        for (size_t i=0; i<m_timeline->clips.size(); ++i) {
            ++m_trackIndexVisits;
            m_trackClipIndices[QString::fromStdString(m_timeline->clips[i].trackId)].push_back(i);
        }
        QSet<QString> unchangedTracks;
        for (auto it=m_trackClipIndices.begin(); it!=m_trackClipIndices.end(); ++it) {
            auto& indices=it.value();
            const auto previous=previousIndices.constFind(it.key());
            bool same=m_trackIndexSource && previous!=previousIndices.cend() && previous->size()==indices.size();
            if (same) {
                for (const auto i : indices) {
                    if (i>=m_trackIndexSource->clips.size()) { same=false; break; }
                    const auto& a=m_trackIndexSource->clips[i];
                    const auto& b=m_timeline->clips[i];
                    if (a.id!=b.id || a.trackId!=b.trackId || a.startMs!=b.startMs || a.durationMs!=b.durationMs || a.raw!=b.raw || a.mediaPath!=b.mediaPath || a.audioPath!=b.audioPath) { same=false; break; }
                }
            }
            if (same) {
                // Stable clip offsets let untouched tracks retain their sorted index and prefix ends.
                unchangedTracks.insert(it.key());
                indices=*previous;
                m_trackMaxEnds[it.key()]=std::move(previousEnds[it.key()]);
                continue;
            }
            std::stable_sort(indices.begin(),indices.end(),[this](size_t a,size_t b) { return m_timeline->clips[a].startMs<m_timeline->clips[b].startMs; });
            auto& ends=m_trackMaxEnds[it.key()];
            double end=-std::numeric_limits<double>::infinity();
            for (const auto i : indices) { end=std::max(end,m_timeline->clips[i].endMs()); ends.push_back(end); }
        }
        for (auto it=m_trackClipIndices.cbegin(); it!=m_trackClipIndices.cend(); ++it) {
            if (unchangedTracks.contains(it.key())) { continue; }
            const auto previous=previousIndices.constFind(it.key());
            bool changed=!m_trackIndexSource || previous==previousIndices.cend() || previous->size()!=it->size();
            if (!changed) {
                for (size_t p=0; p<it->size(); ++p) {
                    const auto& a=m_trackIndexSource->clips[(*previous)[p]];
                    const auto& b=m_timeline->clips[(*it)[p]];
                    if (a.id!=b.id || a.trackId!=b.trackId || a.startMs!=b.startMs || a.durationMs!=b.durationMs || a.raw!=b.raw || a.mediaPath!=b.mediaPath || a.audioPath!=b.audioPath) { changed=true; break; }
                }
            }
            if (changed) { m_indexChangedTracks.insert(it.key()); }
        }
        for (auto it=previousIndices.cbegin(); it!=previousIndices.cend(); ++it) {
            if (!m_trackClipIndices.contains(it.key())) { m_indexChangedTracks.insert(it.key()); }
        }
        m_trackIndexSource=m_timeline;
    }
    static const std::vector<size_t> empty;
    const auto found=m_trackClipIndices.constFind(trackId);
    return found==m_trackClipIndices.cend() ? empty : found.value();
}

namespace {
QVariantMap effectClip(const nt::Clip& c, const nt::Timeline& timeline) {
    const auto* track=timeline.findTrack(c.trackId);
    return {{"id",QString::fromStdString(c.id)}, {"name",QString::fromStdString(c.name)},
            {"trackId",QString::fromStdString(c.trackId)}, {"mediaType",c.raw.value("mediaType").toString()},
            {"locked",c.raw.value("locked").toBool() || (track && track->locked)}};
}
}
QVariantMap TimelineModel::clipAt(const QString& trackId, double ms) const {
    const auto& indices=trackClipIndices(trackId);
    static const std::vector<double> empty;
    const auto foundEnds=m_trackMaxEnds.constFind(trackId);
    const auto& ends=foundEnds==m_trackMaxEnds.cend() ? empty : foundEnds.value();
    const auto first=std::upper_bound(ends.begin(),ends.end(),ms,[this](double value,double end) { ++m_clipQueryVisits; return value<end; });
    size_t found=m_timeline->clips.size();
    for (size_t pos=static_cast<size_t>(first-ends.begin()); pos<indices.size(); ++pos) {
        ++m_clipQueryVisits;
        const auto i=indices[pos];
        const auto& c=m_timeline->clips[i];
        if (c.startMs>ms) { break; }
        if (ms>=c.startMs && ms<c.endMs()) { found=std::min(found,i); }
    }
    if (found<m_timeline->clips.size()) { return effectClip(m_timeline->clips[found],*m_timeline); }
    return {};
}
QVariantList TimelineModel::effectClips(const QStringList& ids) const {
    std::vector<size_t> selected;
    QSet<QString> seen;
    for (const auto& id : ids) {
        if (seen.contains(id)) { continue; }
        seen.insert(id);
        ++m_effectClipReads;
        if (const auto* c=findClip(id)) { selected.push_back(static_cast<size_t>(c-m_timeline->clips.data())); }
    }
    // Match document order and select each clip once, as the original document filter did.
    std::sort(selected.begin(),selected.end());
    QVariantList result;
    result.reserve(static_cast<qsizetype>(selected.size()));
    for (const auto i : selected) { result.append(effectClip(m_timeline->clips[i],*m_timeline)); }
    return result;
}

bool TimelineModel::trackClipIndexChanged(const QString& trackId) const {
    trackClipIndices(trackId);
    return m_indexChangedTracks.contains(trackId);
}
