#include "midi/MultisampleSampler.h"
#include "audio/NodeJson.h"
#include "model/InstrumentParameterLink.h"
#include "audio/automation/Automation.h"
#include "midi/BassSynthPresets.h"
#include "midi/WavetablePresets.h"
#include "midi/modal/ModalPresets.h"
#include "motion/gesture/ClipDelta.h"
#include "model/DocumentDiff.h"
#include "model/DocumentEdit.h"
#include "model/TimelineModel.h"
#include "documentservice/ApplyDelta.h"
#include "../../../document-client/documentservice/DocumentServiceClient.h"
#include "model/DocumentFields.h"
#include "audio/automation/AutomationRecorder.h"

#include "model/TimelineJson.h"
#include "qt-json/DocumentJson.h"
#include "app/EditRegistry.h"

#include <utility>
#include <QHash>
#include <QPointer>
#include <QScopedValueRollback>
#include <QUndoCommand>
#include <QUuid>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <exception>
#include <limits>
#include <memory>
#include <string_view>

namespace {

using namespace nt::schema;

// A gesture's source, destination and ripple lanes are its dependencies.
QSet<QString> gestureTracks(const nt::schema::Root& before, const nt::schema::Root& after) {
    QHash<QString, const nt::schema::TimelineClip*> oldClips;
    for (const auto& clip : before->clips) { oldClips.insert(clip->id, &clip.get()); }
    QSet<QString> tracks;
    for (const auto& clip : after->clips) {
        const auto* old = oldClips.take(clip->id);
        if (old == &clip.get()) { continue; }
        if (old) { tracks.insert(old->trackIdOr()); }
        tracks.insert(clip->trackIdOr());
    }
    for (const auto* clip : oldClips) { tracks.insert(clip->trackIdOr()); }
    return tracks;
}

bool sameGestureTracks(const nt::schema::Root& before, const nt::schema::Root& current,
                       const QSet<QString>& ids) {
    if (before == current) { return true; }
    if (!current || before->fpsOr() != current->fpsOr() ||
        nt::doc::tempoBpm(*before) != nt::doc::tempoBpm(*current) ||
        nt::doc::tempoOffsetMs(*before) != nt::doc::tempoOffsetMs(*current)) { return false; }
    const auto clips = [&](const auto& root) {
        QList<const nt::schema::TimelineClip*> result;
        for (const auto& clip : root->clips) {
            if (ids.contains(clip->trackIdOr())) { result.append(&clip.get()); }
        }
        return result;
    };
    const auto tracks = [&](const auto& root) {
        QList<const nt::schema::TimelineTrack*> result;
        for (const auto& track : root->tracks) {
            if (ids.contains(track->idOr())) { result.append(&track.get()); }
        }
        return result;
    };
    return clips(before) == clips(current) && tracks(before) == tracks(current);
}

quint64 nextCommandToken() {
    // native-rules #14: static mutable revision counter
    static std::atomic<quint64> next{1};
    return next.fetch_add(1, std::memory_order_relaxed);
}

// Estimates the unshared persistent tree bytes retained by one DocumentCommand (D4, D7).
qint64 retainedTreeBytes(const Root& before, const Root& after) {
    if (!before || !after || before == after) { return 0; }
    nt::app::DiffStats stats{};
    const ChangeSet changes = nt::app::diff(before, after, &stats);
    qint64 bytes = static_cast<qint64>(sizeof(Document));
    // A cold part that the step copied is a new node too (D26). An absent part
    // reads the shared empty value, so it has the old address and adds nothing.
    if (&before->cold() != &after->cold()) { bytes += static_cast<qint64>(sizeof(TimelineSequenceResponseCold)); }
    bytes += static_cast<qint64>(changes.clips.size()) * static_cast<qint64>(sizeof(TimelineClip));
    if (!changes.clips.isEmpty()) {
        QHash<QString, const TimelineClipCold*> wasCold;
        for (const auto& row : before->clips) {
            if (changes.clips.contains(row.get().id)) { wasCold.insert(row.get().id, &row.get().cold()); }
        }
        for (const auto& row : after->clips) {
            const TimelineClip& clip = row.get();
            if (changes.clips.contains(clip.id) && &clip.cold() != wasCold.value(clip.id, &TimelineClipCold::empty())) {
                bytes += static_cast<qint64>(sizeof(TimelineClipCold));
            }
        }
    }
    bytes += static_cast<qint64>(changes.tracks.size()) * static_cast<qint64>(sizeof(TimelineTrack));
    bytes += static_cast<qint64>(changes.markers.size()) * static_cast<qint64>(sizeof(TimelineMarker));
    qint64 changedNotes = 0;
    for (auto it = changes.noteRanges.cbegin(); it != changes.noteRanges.cend(); ++it) {
        for (const auto& [first, last] : it.value()) {
            changedNotes += std::max<qint64>(1, static_cast<qint64>(last - first + 1));
        }
    }
    if (changedNotes > 0) {
        // Round up to the immer leaf size (2 notes/leaf at BL=1).
        constexpr qint64 kLeaf = qint64{1} << List<MidiNote>::bits_leaf;
        const qint64 leaves = (changedNotes + kLeaf - 1) / kLeaf;
        bytes += leaves * kLeaf * static_cast<qint64>(sizeof(MidiNote));
    }
    bytes += static_cast<qint64>(stats.innerNodeBytes);
    return bytes;
}

TimelineTrackType toSchemaTrackType(nt::TrackType type) {
    switch (type) {
    case nt::TrackType::Video: return TimelineTrackType::Video;
    case nt::TrackType::Audio: return TimelineTrackType::Audio;
    case nt::TrackType::Overlay: return TimelineTrackType::Overlay;
    case nt::TrackType::Subtitle: return TimelineTrackType::Subtitle;
    case nt::TrackType::Midi: return TimelineTrackType::Midi;
    case nt::TrackType::Chord: return TimelineTrackType::Chord;
    }
    return TimelineTrackType::Video;
}

TimelineClipMediaType toSchemaMediaType(nt::MediaType type) {
    switch (type) {
    case nt::MediaType::Image: return TimelineClipMediaType::Image;
    case nt::MediaType::Video: return TimelineClipMediaType::Video;
    case nt::MediaType::Audio: return TimelineClipMediaType::Audio;
    case nt::MediaType::Overlay: return TimelineClipMediaType::Overlay;
    case nt::MediaType::Text: return TimelineClipMediaType::Text;
    case nt::MediaType::Shape: return TimelineClipMediaType::Shape;
    case nt::MediaType::Model3d: return TimelineClipMediaType::Model3d;
    case nt::MediaType::Group: return TimelineClipMediaType::Group;
    case nt::MediaType::Adjustment: return TimelineClipMediaType::Adjustment;
    case nt::MediaType::Midi: return TimelineClipMediaType::Midi;
    }
    return TimelineClipMediaType::Video;
}

bool hasNode(const nt::Track& t) { return &t.node.get() != &nt::emptyTrackNode().get(); }
bool hasNode(const nt::Clip& c) { return &c.node.get() != &nt::emptyClipNode().get(); }

TimelineTrack trackFromInMemory(const nt::Track& t) {
    if (hasNode(t)) { return t.node.get(); }
    TimelineTrack row;
    row.omittedFields_.set();
    row = row.withId(QString::fromStdString(t.id))
             .withName(QString::fromStdString(t.name))
             .withType(toSchemaTrackType(t.type))
             .withIndex(t.index)
             .withVisible(t.visible)
             .withLocked(t.locked);
    if (t.muted) { row.muted = true; }
    if (t.solo) { row.solo = true; }
    if (t.volumeDb != 0.0) { row.volumeDb = t.volumeDb; }
    if (t.pan != 0.0) { row.pan = t.pan; }
    return row;
}

// The typed clip with the runtime fields that a caller may have changed in
// place: start, duration and media type.
TimelineClip withRuntimeFields(TimelineClip row, const nt::Clip& c) {
    // An omitted or wrongly typed number reads as 0, as `toDouble()` reads it.
    if (row.startMs != c.startMs) { row = row.withStartMs(c.startMs); row.extras.remove(u"startMs"); }
    if (row.durationMs != c.durationMs) { row = row.withDurationMs(c.durationMs); row.extras.remove(u"durationMs"); }
    const auto type = toSchemaMediaType(c.mediaType);
    const bool present = row.has(TimelineClip::Field::MediaType) || row.extras.contains(u"mediaType");
    const QString current = row.has(TimelineClip::Field::MediaType) ? toJsonString(row.mediaType)
                                                        : row.extras.value(u"mediaType").toString();
    if (present && current != toJsonString(type)) {
        row = row.withMediaType(type);
        row.extras.remove(u"mediaType");
    }
    return row;
}

TimelineClip clipFromInMemory(const nt::Clip& c) {
    if (hasNode(c)) {
        TimelineClip row = withRuntimeFields(c.node.get(), c);
        if (!row.has(TimelineClip::Field::SourceType) || row.extras.contains(QStringLiteral("sourceType"))) {
            row.extras.remove(QStringLiteral("sourceType"));
            row = row.withSourceType(row.workflowId().has_value()
                ? TimelineClipSourceType::Generated : TimelineClipSourceType::Imported);
        }
        if (!row.has(TimelineClip::Field::Status) || row.extras.contains(QStringLiteral("status"))) {
            row.extras.remove(QStringLiteral("status"));
            const bool isGenerated = row.sourceType == TimelineClipSourceType::Imported ||
                (row.has(TimelineClip::Field::MediaType) && row.mediaType == TimelineClipMediaType::Midi) ||
                row.currentAssetId().has_value();
            row = row.withStatus(isGenerated ? TimelineClipStatus::Generated : TimelineClipStatus::Draft);
        }
        if (!row.has(TimelineClip::Field::Versions) || row.extras.contains(QStringLiteral("versions"))) {
            row.extras.remove(QStringLiteral("versions"));
            row = row.withVersions({});
        }
        return row;
    }

    TimelineClip row;
    row.omittedFields_.set();
    row = row.withId(QString::fromStdString(c.id))
             .withTrackId(QString::fromStdString(c.trackId))
             .withName(QString::fromStdString(c.name))
             .withStartMs(c.startMs)
             .withDurationMs(c.durationMs)
             .withMediaType(toSchemaMediaType(c.mediaType))
             .withSourceType(TimelineClipSourceType::Imported)
             .withLocked(false)
             .withVersions({});
    if (!c.status.empty()) {
        if (const auto st = fromJsonString_TimelineClipStatus(QString::fromStdString(c.status))) {
            row = row.withStatus(*st);
        } else {
            row = row.withStatus(TimelineClipStatus::Generated);
        }
    } else {
        row = row.withStatus(TimelineClipStatus::Generated);
    }
    if (c.inPointMs != 0.0) { row.inPointMs = c.inPointMs; }
    const auto fadeInShape = c.fadeInShape.empty() ? std::nullopt : fromJsonString_ClipFadeShapeEnum(QString::fromStdString(c.fadeInShape));
    const auto fadeOutShape = c.fadeOutShape.empty() ? std::nullopt : fromJsonString_ClipFadeShapeEnum(QString::fromStdString(c.fadeOutShape));
    // One cold-part write for all cold fields, and none for a clip without them (D26).
    if (c.width || c.height || c.hidden || c.muted || fadeInShape || fadeOutShape || c.speedMultiplier != 1.0 || c.speedBaked
        || !c.linkId.empty()) {
        row.editCold([&](auto& cold) {
            if (c.width) { cold.width = static_cast<double>(*c.width); }
            if (c.height) { cold.height = static_cast<double>(*c.height); }
            if (c.hidden) { cold.hidden = true; }
            if (c.muted) { cold.muted = true; }
            if (fadeInShape) { cold.fadeInShape = *fadeInShape; }
            if (fadeOutShape) { cold.fadeOutShape = *fadeOutShape; }
            if (c.speedMultiplier != 1.0) { cold.speedMultiplier = c.speedMultiplier; }
            if (c.speedBaked) { cold.speedBaked = true; }
            if (!c.linkId.empty()) { cold.linkId = QString::fromStdString(c.linkId); }
        });
    }
    if (c.opacity != 1.0) { row.opacity = c.opacity; }
    if (c.hasFadeInMs || c.fadeInMs != 0.0) { row.fadeInMs = c.fadeInMs; }
    if (c.hasFadeOutMs || c.fadeOutMs != 0.0) { row.fadeOutMs = c.fadeOutMs; }
    if (c.volumeDb != 0.0) { row.volumeDb = c.volumeDb; }
    if (c.transform) {
        ClipTransform xf;
        xf.omittedFields_.set();
        ClipTransformPosition pos;
        pos.omittedFields_.set();
        pos = pos.withX(c.transform->position.x).withY(c.transform->position.y);
        ClipTransformScale sc;
        sc.omittedFields_.set();
        sc = sc.withX(c.transform->scale.x).withY(c.transform->scale.y);
        ClipTransformAnchor anc;
        anc.omittedFields_.set();
        anc = anc.withX(c.transform->anchor.x).withY(c.transform->anchor.y);
        xf = xf.withPosition(std::move(pos))
               .withScale(std::move(sc))
               .withRotation(c.transform->rotation)
               .withAnchor(std::move(anc));
        xf.rotationX = c.transform->rotationX;
        xf.rotationY = c.transform->rotationY;
        xf.perspective = c.transform->perspective;
        xf.depthPx = c.transform->depthPx;
        row.transform = Box<ClipTransform>(std::move(xf));
    }
    if (c.transitionIn) {
        QJsonObject tr{
            {QStringLiteral("type"), QString::fromStdString(c.transitionIn->type)},
            {QStringLiteral("durationMs"), c.transitionIn->durationMs},
        };
        if (!c.transitionIn->easing.empty()) {
            tr.insert(QStringLiteral("easing"), QString::fromStdString(c.transitionIn->easing));
        }
        row.editCold([&](auto& cold) { cold.transitionIn = Box<ClipTransition>(fromJson_ClipTransition(tr)); });
    }
    if (c.timeRemap) {
        std::vector<ClipTimeRemapKeyframesItem> kfs;
        kfs.reserve(c.timeRemap->keyframes.size());
        for (const auto& kf : c.timeRemap->keyframes) {
            ClipTimeRemapKeyframesItem item;
            item.omittedFields_.set();
            item = item.withT(kf.t).withSourceMs(kf.sourceMs);
            if (!kf.easing.empty()) { item.easing = QString::fromStdString(kf.easing); }
            kfs.push_back(std::move(item));
        }
        ClipTimeRemap remap;
        remap.omittedFields_.set();
        remap = remap.withKeyframes(List<ClipTimeRemapKeyframesItem>(kfs.begin(), kfs.end()));
        row.editCold([&](auto& cold) { cold.timeRemap = Box<ClipTimeRemap>(std::move(remap)); });
    }
    if (!c.mediaPath.empty()) {
        row.extras.insert(QStringLiteral("mediaPath"), QString::fromStdString(c.mediaPath));
    }
    if (!c.originalMediaPath.empty()) {
        row.extras.insert(QStringLiteral("originalMediaPath"), QString::fromStdString(c.originalMediaPath));
    }
    if (!c.audioPath.empty()) {
        row.extras.insert(QStringLiteral("audioPath"), QString::fromStdString(c.audioPath));
    }
    return row;
}

Root rootFromInMemoryTimeline(const nt::Timeline& tl) {
    Document doc;
    doc.omittedFields_.set();
    if (!tl.id.empty()) { doc = doc.withId(QString::fromStdString(tl.id)); }
    if (!tl.name.empty()) { doc = doc.withName(QString::fromStdString(tl.name)); }
    std::vector<Box<TimelineTrack>> tracks;
    tracks.reserve(tl.tracks.size());
    for (const auto& t : tl.tracks) {
        tracks.emplace_back(trackFromInMemory(t));
    }
    std::vector<Box<TimelineClip>> clips;
    clips.reserve(tl.clips.size());
    for (const auto& c : tl.clips) {
        clips.emplace_back(clipFromInMemory(c));
    }
    doc = doc.withFps(tl.fps > 0.0 ? tl.fps : 30.0)
             .withWidth(tl.width > 0 ? tl.width : 1920)
             .withHeight(tl.height > 0 ? tl.height : 1080)
             .withDurationMs(tl.durationMs)
             .withTracks(Rows<TimelineTrack>(tracks.begin(), tracks.end()))
             .withClips(Rows<TimelineClip>(clips.begin(), clips.end()))
             .withMarkers({});
    if (tl.dropFrame) { doc.editCold([&](auto& cold) { cold.dropFrame = true; }); }
    if (tl.masterVolumeDb != 0.0) {
        TimelineMasterChannel master;
        master.omittedFields_.set();
        master = master.withVolumeDb(tl.masterVolumeDb);
        doc.master = Box<TimelineMasterChannel>(std::move(master));
    }
    return std::make_shared<const Document>(std::move(doc));
}

// D4, D6, D10: QUndoCommand storing two immutable Root pointers.
// Undo and redo simply swap the root; no JSON and no replay function are held.
// Rebases the roots of a whole undo history onto a new server document (Astra F1).
// Adjacent commands share an endpoint root, so each distinct root is rebased once.
// A clip that the rebase adds to every endpoint is parsed per endpoint, so equal clip
// rows are then shared: the history keeps one copy of the clip, not one per endpoint.
// Lives for one rebaseHistory call. UI thread only.
class HistoryRebaser {
public:
    explicit HistoryRebaser(const TimelineModel::HistoryRebase& rebase) : m_rebase(rebase) {}

    Root rebase(const Root& root) {
        if (!root) { return root; }
        if (const auto done = m_done.constFind(root.get()); done != m_done.cend()) { return done->second; }
        const QJsonObject raw = root->toJson();  // json-boundary: the history rebase function takes JSON
        Root rebased = shareClipRows(nt::app::parseAndReconcileFromRaw(root, raw, m_rebase(raw)));
        m_done.insert(root.get(), {root, rebased});
        return rebased;
    }

private:
    Root shareClipRows(const Root& root) {
        auto clips = root->clips;
        bool replaced = false;
        for (std::size_t i = 0; i < clips.size(); ++i) {
            const auto box = clips[i];
            auto& seen = m_clips[box->id];
            const auto same = std::find_if(seen.cbegin(), seen.cend(),
                [&box](const auto& known) { return &known.get() == &box.get(); });
            if (same != seen.cend()) { continue; }
            const auto equal = std::find(seen.cbegin(), seen.cend(), box);
            if (equal == seen.cend()) { seen.append(box); continue; }
            clips = std::move(clips).set(i, *equal);
            replaced = true;
        }
        if (!replaced) { return root; }
        auto next = std::make_shared<nt::schema::Document>(*root);
        next->clips = std::move(clips);
        return next;
    }

    const TimelineModel::HistoryRebase& m_rebase;
    // Keeps each input root alive, so its address stays a unique key during the rebase.
    QHash<const nt::schema::Document*, std::pair<Root, Root>> m_done;
    QHash<QString, QList<nt::schema::Box<nt::schema::TimelineClip>>> m_clips;
};

class DocumentCommand : public QUndoCommand {
public:
    DocumentCommand(QString name, Root before, Root after,
                    std::function<void(const Root&)> install, quint64 token,
                    int mergeId = 0, bool continuation = false)
        : QUndoCommand(std::move(name)),
          m_before(std::move(before)),
          m_after(std::move(after)),
          m_install(std::move(install)),
          m_token(token),
          m_id(mergeId > 0 ? mergeId : -1),
          m_continuation(continuation) {}

    qsizetype retainedSnapshotClips() const { return 0; }
    qint64 retainedEntityBytes() const { return retainedTreeBytes(m_before, m_after); }
    const Root& beforeRoot() const { return m_before; }
    const Root& afterRoot() const { return m_after; }

    void redo() override { m_install(m_after); }
    void undo() override { m_install(m_before); }
    int id() const override { return m_id; }

    bool mergeWith(const QUndoCommand* other) override {
        const auto* next = dynamic_cast<const DocumentCommand*>(other);
        if (!next || !next->m_continuation) { return false; }
        m_after = next->m_after;
        m_token = next->m_token;
        return true;
    }

    quint64 token() const { return m_token; }

    void settle(Root settled) {
        m_after = std::move(settled);
    }

    void rebase(HistoryRebaser& rebaser) {
        m_before = rebaser.rebase(m_before);
        m_after = rebaser.rebase(m_after);
    }

private:
    Root m_before;
    Root m_after;
    std::function<void(const Root&)> m_install;
    quint64 m_token;
    int m_id;
    bool m_continuation;
};

}  // namespace

TimelineModel::TimelineModel(QObject* parent)
    : TimelineSource(parent),
      m_root(rootFromInMemoryTimeline(nt::Timeline{})),
      m_timeline(std::make_shared<const nt::Timeline>()),
      m_tracks(new TrackListModel(this)),
      m_undo(new QUndoStack(this)) {
    m_docIndex.update(m_root);
    connect(m_undo, &QUndoStack::indexChanged, this, [this] {
        if (!pushingCommand()) { clearMixerOverrides(); noteExternalEdit(); }
    });
    connect(m_undo, &QUndoStack::canUndoChanged, this, &TimelineModel::historyChanged);
    connect(m_undo, &QUndoStack::canRedoChanged, this, &TimelineModel::historyChanged);
    connect(m_undo, &QUndoStack::undoTextChanged, this, &TimelineModel::historyChanged);
    connect(m_undo, &QUndoStack::redoTextChanged, this, &TimelineModel::historyChanged);
    connect(this, &TimelineModel::previewChanged, this, &TimelineSource::sourceChanged);
    // A source change outside a pushed command is an external edit. notifyChanges and the
    // preview path count it before their receivers run, and this covers a direct emit.
    connect(this, &TimelineSource::sourceChanged, this, [this] {
        if (!m_pushingCommand) { noteExternalEdit(); }
    });
}

ChangeKeyNotifier* TimelineModel::clipNotifier(const QString& clipId) {
    auto& notifier = m_clipNotifiers[clipId];
    if (!notifier) { notifier = new ChangeKeyNotifier(this); }  // NOLINT(cppcoreguidelines-owning-memory): parented to this model
    return notifier;
}

ChangeKeyNotifier* TimelineModel::trackNotifier(const QString& trackId) {
    auto& notifier = m_trackNotifiers[trackId];
    if (!notifier) { notifier = new ChangeKeyNotifier(this); }  // NOLINT(cppcoreguidelines-owning-memory): parented to this model
    return notifier;
}

ChangeKeyNotifier* TimelineModel::trackListNotifier() {
    if (!m_trackListNotifier) { m_trackListNotifier = new ChangeKeyNotifier(this); }  // NOLINT(cppcoreguidelines-owning-memory): parented to this model
    return m_trackListNotifier;
}

ChangeKeyNotifier* TimelineModel::clipFieldNotifier(const QStringList& fields) {
    auto sorted = fields;
    sorted.sort();
    sorted.removeDuplicates();
    auto& entry = m_clipFieldNotifiers[sorted.join(QLatin1Char(','))];
    if (!entry.notifier) {
        entry.fields = QSet<QString>(sorted.cbegin(), sorted.cend());
        entry.notifier = new ChangeKeyNotifier(this);  // NOLINT(cppcoreguidelines-owning-memory): parented to this model
    }
    return entry.notifier;
}

ChangeKeyNotifier* TimelineModel::documentFieldNotifier(const QString& field) {
    auto& notifier = m_documentFieldNotifiers[field];
    if (!notifier) { notifier = new ChangeKeyNotifier(this); }  // NOLINT(cppcoreguidelines-owning-memory): parented to this model
    return notifier;
}

void TimelineModel::noteExternalEdit() {
    ++m_externalEditGeneration;
    emit externalEdit();
}

void TimelineModel::notifyKeys(const ChangeSet& changes, bool transient) {
    // A receiver can trigger a nested edit, so emit through guarded pointers.
    const auto deliver = [this, &changes, transient](const QPointer<ChangeKeyNotifier>& notifier) {
        if (!notifier) { return; }
        const int receivers = notifier->receiverCount(transient);
        if (receivers == 0) { return; }
        m_keyedListenerCalls += receivers;
        if (transient) { emit notifier->previewed(changes); } else { emit notifier->changed(changes); }
    };
    QList<QPointer<ChangeKeyNotifier>> targets;
    if (!m_clipFieldNotifiers.isEmpty()) {
        const bool all = changes.fullReplacement || changes.clipsStructural;
        QSet<QString> fields;
        if (!all) { for (const auto& clipFields : changes.clips) { fields.unite(clipFields); } }
        for (const auto& entry : std::as_const(m_clipFieldNotifiers)) {
            if (all || entry.fields.intersects(fields)) { targets.append(entry.notifier); }
        }
    }
    for (auto it = m_documentFieldNotifiers.cbegin(); it != m_documentFieldNotifiers.cend(); ++it) {
        if (changes.fullReplacement || changes.documentFields.contains(it.key())) { targets.append(it.value()); }
    }
    if (changes.fullReplacement) {
        for (auto* notifier : std::as_const(m_clipNotifiers)) { targets.append(notifier); }
        for (auto* notifier : std::as_const(m_trackNotifiers)) { targets.append(notifier); }
    } else {
        for (auto it = changes.clips.cbegin(); it != changes.clips.cend(); ++it) {
            if (auto* notifier = m_clipNotifiers.value(it.key())) { targets.append(notifier); }
        }
        for (auto it = changes.tracks.cbegin(); it != changes.tracks.cend(); ++it) {
            if (auto* notifier = m_trackNotifiers.value(it.key())) { targets.append(notifier); }
        }
    }
    if (m_trackListNotifier && (changes.fullReplacement || changes.tracksStructural || !changes.tracks.isEmpty() ||
                                changes.documentFields.contains(QStringLiteral("master")))) {
        targets.append(m_trackListNotifier);
    }
    for (const auto& notifier : std::as_const(targets)) { deliver(notifier); }
}

void TimelineModel::setEffectMattePreview(const QString& clipId, const QString& effectId) {
    auto nextClip = clipId.toStdString(), nextEffect = effectId.toStdString();
    const auto* clip = findSchemaClip(clipId);
    bool valid = false;
    if (clip && clip->effects) {
        for (const auto& eff : *clip->effects) {
            if (const auto* known = std::get_if<ClipEffectOption0>(&eff)) {
                if (const auto* sec = std::get_if<ClipSecondaryColorEffect>(known)) {
                    if (sec->id == effectId && sec->enabled) { valid = true; break; }
                }
            }
        }
    }
    if (!valid) { nextClip.clear(); nextEffect.clear(); }
    if (m_timeline->matteClipId == nextClip && m_timeline->matteEffectId == nextEffect) { return; }
    auto next = std::make_shared<nt::Timeline>(*m_timeline);
    next->matteClipId = std::move(nextClip);
    next->matteEffectId = std::move(nextEffect);
    next->revision = nt::nextTimelineRevision();
    m_timeline = std::move(next);
    m_tracks->rebind(m_timeline.get());
    emit effectMatteChanged();
    emit previewChanged();
}

bool TimelineModel::openDocumentService(quint16 port, const QString& token) {
    if (m_documentService || m_hasDocument || m_undo->count() != 0 ||
        port == 0 || token.isEmpty() || token.size() > 128) { return false; }
    using Client = nt::documentservice::DocumentServiceClient;
    const QPointer<TimelineModel> lifetime(this);
    m_documentService = std::make_unique<Client>(port, token, [lifetime](Client::Frame frame, const QJsonObject& body) {
        return lifetime && lifetime->installServiceDocument(body, frame == Client::Frame::Snapshot);
    }, Client::EditPolicy::Ordered);
    m_jsonView.clear();
    m_jsonCache.clear();
    m_clipInspectorMaps.clear();
    connect(m_documentService.get(), &nt::documentservice::DocumentServiceClient::stateChanged,
            this, &TimelineModel::documentServiceChanged);
    connect(m_documentService.get(), &nt::documentservice::DocumentServiceClient::stateChanged,
            this, &TimelineModel::readOnlyChanged);
    connect(m_documentService.get(), &nt::documentservice::DocumentServiceClient::stateChanged,
            this, &TimelineModel::historyChanged);
    return m_documentService->reconnect();
}

bool TimelineModel::reconnectDocumentService() {
    return m_documentService && m_documentService->reconnect();
}

void TimelineModel::discardDocumentServiceEdits() {
    if (m_documentService) { m_documentService->discardRetainedEdits(); }
}
bool TimelineModel::documentServiceEditsRetained() const {
    return m_documentService && m_documentService->editsRetained();
}

bool TimelineModel::documentServiceActive() const { return m_documentService != nullptr; }
bool TimelineModel::documentServiceReady() const { return m_documentService && m_documentService->ready(); }
bool TimelineModel::documentServicePending() const { return m_documentService && m_documentService->pending(); }
QString TimelineModel::documentServiceError() const {
    return m_documentService ? m_documentService->error() : QString{};
}
bool TimelineModel::documentServiceAutomationRetryAvailable() const {
    return m_documentService && m_documentService->automationRetryAvailable();
}

bool TimelineModel::commitAutomationPass(const QJsonObject& payload) {
    if (m_readOnly) { return false; }
    if (!m_documentService) { return applyEdit(QStringLiteral("writeTrackAutomationPass"), payload) != 0; }
    m_documentService->recordAutomation(payload);
    return true;
}

qint64 TimelineModel::documentServiceRevision() const {
    return m_documentService ? m_documentService->revision() : -1;
}

bool TimelineModel::canUndo() const {
    if (!m_documentService) { return m_undo->canUndo(); }
    return !readOnly() && !documentServicePending() && m_documentService->canUndo();
}

bool TimelineModel::canRedo() const {
    if (!m_documentService) { return m_undo->canRedo(); }
    return !readOnly() && !documentServicePending() && m_documentService->canRedo();
}

QString TimelineModel::undoText() const { return m_documentService ? m_documentService->undoText() : m_undo->undoText(); }
QString TimelineModel::redoText() const { return m_documentService ? m_documentService->redoText() : m_undo->redoText(); }

bool TimelineModel::undo() {
    if (!canUndo()) { return false; }
    if (m_documentService) { return m_documentService->undo(); }
    m_undo->undo();
    return true;
}

bool TimelineModel::redo() {
    if (!canRedo()) { return false; }
    if (m_documentService) { return m_documentService->redo(); }
    m_undo->redo();
    return true;
}

bool TimelineModel::installServiceDocument(const QJsonObject& frame, bool snapshot) {
    const bool opening = !m_hasDocument;
    Root next;
    try {
        if (snapshot) {
            if (!frame.value(u"clips").isArray() || !frame.value(u"tracks").isArray()) { return false; }
            auto decoded = nt::app::parseAndNormalizeDocument(frame); // json-boundary: service snapshot
            if (!nt::documentservice::validIds(decoded) || !nt::app::validate(decoded).isEmpty()) { return false; }
            auto fresh = std::make_shared<const Document>(std::move(decoded));
            next = opening ? std::move(fresh) : nt::app::reconcile(m_root, fresh);
        } else if (!opening) {
            next = nt::documentservice::applyDocumentDelta(m_root, frame);
        }
    } catch (const std::exception&) {
        return false;
    }
    if (!next) { return false; }
    if (!opening && next == m_root) { return true; }

    const QPointer<TimelineModel> lifetime(this);
    emit beforeCommand();
    if (!lifetime) { return false; }
    // Marker and clip deltas leave the track and master mixer settings intact.
    if (snapshot || next->tracks.identity() != m_root->tracks.identity() || next->master != m_root->master) {
        clearMixerOverrides();
    }
    if (opening) {
        m_hasDocument = true;
        ++m_generation;
    }
    installRoot(next, opening);
    if (lifetime && opening) { emit documentReplaced(); }
    return !lifetime.isNull();
}

void TimelineModel::setTimeline(nt::Timeline timeline) {
    if (m_documentService) { return; }
    installTimeline(std::move(timeline), nullptr);
}

void TimelineModel::setMediaPlayhead(double timeMs) {
    m_mediaPlayhead = timeMs;
    if (m_mediaBinding) { m_mediaBinding->setPlayhead(timeMs); }
}

void TimelineModel::adoptExternalTimeline(nt::Timeline timeline, const HistoryRebase& rebase) {
    if (m_documentService) { return; }
    installTimeline(std::move(timeline), &rebase);
}

const nt::schema::TimelineClip* TimelineModel::findSchemaClip(const QString& clipId) const {
    return m_docIndex.findClip(clipId);
}

const nt::schema::TimelineTrack* TimelineModel::findSchemaTrack(const QString& trackId) const {
    return m_docIndex.findTrack(trackId);
}

qint64 TimelineModel::undoRetainedEntityBytes() const {
    qint64 maximum = 0;
    for (int i = 0; i < m_undo->count(); ++i) {
        if (const auto* command = dynamic_cast<const DocumentCommand*>(m_undo->command(i))) {
            maximum = std::max(maximum, command->retainedEntityBytes());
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

qint64 TimelineModel::undoHistoryClipBytes() const {
    QSet<const void*> rows, notes;
    qint64 bytes = 0;
    for (int i = 0; i < m_undo->count(); ++i) {
        const auto* command = dynamic_cast<const DocumentCommand*>(m_undo->command(i));
        if (!command) { continue; }
        for (const auto* root : {&command->beforeRoot(), &command->afterRoot()}) {
            if (!*root) { continue; }
            for (const auto& box : (*root)->clips) {
                if (rows.contains(&box.get())) { continue; }
                rows.insert(&box.get());
                bytes += static_cast<qint64>(sizeof(nt::schema::TimelineClip));
                if (box->notes && !box->notes->empty() && !notes.contains(&box->notes->front())) {
                    notes.insert(&box->notes->front());
                    bytes += static_cast<qint64>(box->notes->size() * sizeof(nt::schema::MidiNote));
                }
            }
        }
    }
    return bytes;
}

bool TimelineModel::rebaseHistory(const HistoryRebase& rebase) {
    QList<DocumentCommand*> commands;
    for (int i = 0; i < m_undo->count(); ++i) {
        // QUndoStack exposes commands as const, but owns the mutable command (D10).
        auto* command = const_cast<QUndoCommand*>(m_undo->command(i));
        auto* docCmd = dynamic_cast<DocumentCommand*>(command);
        if (command->childCount() > 0 || !docCmd) {
            return false;
        }
        commands.append(docCmd);
    }
    HistoryRebaser rebaser(rebase);
    for (auto* docCmd : commands) {
        docCmd->rebase(rebaser);
    }
    return true;
}

void TimelineModel::installTimeline(nt::Timeline timeline, const HistoryRebase* rebase) {
    const QPointer<TimelineModel> lifetime(this);
    m_mediaBinding.reset();
    const auto pendingMedia = std::exchange(timeline.pendingMedia, {});
    m_hasDocument = !m_closing;
    clearMixerOverrides();
    timeline.matteClipId.clear();
    timeline.matteEffectId.clear();

    // Build authoritative schema::Root (R1 + D16) from the typed root that
    // parseTimeline or a projection gave the timeline. A caller can have
    // changed the runtime start, duration or media type of a clip, or put a
    // new node in a row: sync those into the root before the projection.
    Root nextRoot;
    if (timeline.root) {
        Document doc = *timeline.root;
        if (timeline.clips.size() == doc.clips.size()) {
            for (std::size_t i = 0; i < timeline.clips.size(); ++i) {
                const auto& c = timeline.clips[i];
                const auto& source = hasNode(c) ? c.node : doc.clips[i];
                TimelineClip row = withRuntimeFields(source.get(), c);
                if (!(row == source.get())) {
                    doc.clips = doc.clips.set(i, Box<TimelineClip>(std::move(row)));
                } else if (&source.get() != &doc.clips[i].get()) {
                    doc.clips = doc.clips.set(i, source);
                }
            }
        }
        nextRoot = std::make_shared<const Document>(nt::app::normalizeDocument(std::move(doc)));
    } else {
        nextRoot = rootFromInMemoryTimeline(timeline);
    }

    // Populate runtime media maps keyed independently by primary mediaKey(clip)
    // and matteMediaKey(matteId) (D13).
    m_media.clear();
    m_mattes.clear();
    for (std::size_t i = 0; i < timeline.clips.size(); ++i) {
        const auto& c = timeline.clips[i];
        const TimelineClip* sc =
            (i < nextRoot->clips.size() && nextRoot->clips[i].get().id.toStdString() == c.id)
                ? &nextRoot->clips[i].get()
                : (hasNode(c) ? &c.node.get() : nullptr);
        const QString matteId = sc ? nt::doc::generatedMatteAssetId(*sc) : QString();
        const bool hasPrimaryState =
            !c.mediaPath.empty() || !c.originalMediaPath.empty() || !c.audioPath.empty() ||
            c.media.picture || c.media.audio || c.media.original ||
            c.pictureLoadState != nt::MediaLoadState::Unresolved ||
            c.audioLoadState != nt::MediaLoadState::Unresolved ||
            c.pictureRequestGeneration != 0 ||
            c.audioRequestGeneration != 0;
        if (hasPrimaryState) {
            const QString key = sc ? nt::app::mediaKey(*sc) : QString();
            nt::app::ResolvedMediaPaths primary;
            primary.picture = c.mediaPath;
            primary.originalPicture = c.originalMediaPath;
            primary.audio = c.audioPath;
            primary.leases.picture = c.media.picture;
            primary.leases.original = c.media.original;
            primary.leases.audio = c.media.audio;
            primary.pictureLoadState = c.pictureLoadState;
            primary.audioLoadState = c.audioLoadState;
            primary.pictureLoadError = c.pictureLoadError;
            primary.audioLoadError = c.audioLoadError;
            primary.pictureRequestGeneration = c.pictureRequestGeneration;
            primary.audioRequestGeneration = c.audioRequestGeneration;
            m_media.insert(key, std::move(primary));
        }
        const bool hasMatteState =
            !c.generatedMattePath.empty() || c.media.matte ||
            c.matteLoadState != nt::MediaLoadState::Unresolved ||
            c.matteRequestGeneration != 0;
        if (!matteId.isEmpty() && hasMatteState) {
            if (!c.generatedMattePath.empty()) {
                m_mattes.insert(matteId, c.generatedMattePath);
            }
            nt::app::ResolvedMediaPaths matte;
            matte.matte = c.generatedMattePath;
            matte.leases.matte = c.media.matte;
            matte.matteLoadState = c.matteLoadState;
            matte.matteLoadError = c.matteLoadError;
            matte.matteRequestGeneration = c.matteRequestGeneration;
            m_media.insert(nt::app::matteMediaKey(matteId), std::move(matte));
        }
    }

    m_root = std::move(nextRoot);
    // The projector takes immutable shared snapshots. A null previous root
    // carries only source metadata forward, without copying the projected rows.
    const auto prevTimeline = m_timeline;
    m_timeline = nt::app::projectTimeline(m_root, nullptr, nullptr,
        std::make_shared<const nt::Timeline>(std::move(timeline)), m_media, m_mattes);
    // The JSON caches hold the previous root (Astra F4). Release it with the document.
    m_jsonView.clear();
    m_jsonCache.clear();
    m_clipInspectorMaps.clear();
    m_docIndex.clear();
    m_docIndex.update(m_root);
    m_runtimeClipChanges.clear();
    m_runtimeChangedTracks.clear();
    m_hasTransient = false;
    ++m_takesRevision;
    ++m_generation;

    m_tracks->reset(m_timeline.get());
    emit effectMatteChanged();
    emit documentReplaced();
    if (!rebase || !rebaseHistory(*rebase)) { m_undo->clear(); }
    {
        const Measurement measurement(*this, "signal_fanout");
        notifyChanges(true);
        emit markersChanged();
        emit sourceChanged();
    }
    if (!lifetime) { return; }
    if (pendingMedia) {
        const QPointer<TimelineModel> self(this);
        m_mediaBinding = pendingMedia->bind(*this, [self](const nt::Clip& media) {
            if (self) { self->registerMedia(media); }
        }, m_mediaPlayhead);
    }
}

bool TimelineModel::installRoot(const Root& nextRoot, bool fullReplacement, bool transient) {
    if (!nextRoot) { return false; }
    if (!fullReplacement && nextRoot == m_root) { return false; }

    const Root prevRoot = m_root;
    const auto prevTimeline = m_timeline;
    const ChangeSet stepChanges = fullReplacement ? ChangeSet{} : nt::app::diff(prevRoot, nextRoot);
    if (!fullReplacement && stepChanges.documentFields.isEmpty() && stepChanges.clips.isEmpty() &&
        stepChanges.tracks.isEmpty() && stepChanges.markers.isEmpty() &&
        !stepChanges.clipsStructural && !stepChanges.tracksStructural && !stepChanges.markersStructural) {
        return false;
    }

    const Measurement projectionScope(*this, "snapshot_and_rows");
    auto nextTimeline = nt::app::projectTimeline(
        nextRoot, fullReplacement ? nullptr : &stepChanges, prevRoot, prevTimeline, m_media, m_mattes);

    m_root = nextRoot;
    m_timeline = std::move(nextTimeline);
    m_docIndex.update(m_root, fullReplacement ? nullptr : &stepChanges);

    if (fullReplacement) {
        m_tracks->reset(m_timeline.get());
    } else if (stepChanges.tracksStructural || !stepChanges.tracks.isEmpty()) {
        if (!m_tracks->refresh(m_timeline.get(), stepChanges)) {
            m_tracks->reset(m_timeline.get());
        }
    } else {
        m_tracks->rebind(m_timeline.get());
    }

    if (transient) {
        m_hasTransient = true;
        if (!m_pushingCommand) { noteExternalEdit(); }
        if (fullReplacement) {
            ChangeSet full;
            full.fullReplacement = true;
            notifyKeys(full, true);
        } else {
            notifyKeys(stepChanges, true);
        }
        emit previewChanged();
        return true;
    }

    m_hasTransient = false;
    {
        const Measurement measurement(*this, "signal_fanout");
        notifyChanges(fullReplacement);
        if (fullReplacement || m_lastChangeSet.documentFields.contains(QStringLiteral("markers"))) {
            emit markersChanged();
        }
        emit sourceChanged();
    }
    return true;
}

bool TimelineModel::installFromHistory(const Root& targetRoot, bool notifyBefore) {
    if (!targetRoot) { return false; }
    if (notifyBefore) {
        const Measurement measurement(*this, "before_command_fanout");
        emit beforeCommand();
    }
    // D4: undo and redo keep the current `projectId`.
    Root effective = targetRoot;
    if (m_root) {
        const bool curOmitted = !m_root->has(Document::Field::ProjectId);
        const bool tgtOmitted = !targetRoot->has(Document::Field::ProjectId);
        if (curOmitted != tgtOmitted || (!curOmitted && m_root->projectId() != targetRoot->projectId())) {
            Document copy = *targetRoot;
            if (curOmitted) {
                copy.editCold([&](auto& cold) { cold.projectId.clear(); });
                copy.setOmitted(Document::Field::ProjectId);
            } else {
                copy = copy.withProjectId(m_root->projectId());
            }
            effective = std::make_shared<const Document>(std::move(copy));
        }
    }
    return installRoot(effective, false, false);
}

void TimelineModel::notifyChanges(bool forceFullReplacement) {
    const bool isFull = forceFullReplacement || !m_notifiedRoot || m_notifiedGeneration != m_generation;
    ChangeSet changes = isFull ? ChangeSet{} : nt::app::diff(m_notifiedRoot, m_root);
    changes.fullReplacement = isFull;

    // D19: union runtime media path invalidations into ChangeSet.
    if (!m_runtimeClipChanges.isEmpty()) {
        for (auto it = m_runtimeClipChanges.cbegin(); it != m_runtimeClipChanges.cend(); ++it) {
            changes.clips[it.key()].unite(it.value());
        }
        m_runtimeClipChanges.clear();
    }

    if (changes.fullReplacement || changes.clipsStructural ||
        changes.clipFieldsChanged({QStringLiteral("versions")})) {
        ++m_takesRevision;
    }

    // Track which clips/lanes were touched by the last ChangeSet.
    // A marker-only edit leaves the prior clip change state intact (F12).
    const bool markerOnly = !changes.fullReplacement && !changes.clipsStructural &&
        !changes.tracksStructural && changes.clips.isEmpty() && changes.tracks.isEmpty() &&
        changes.documentFields == QSet<QString>{QStringLiteral("markers")};
    if (!markerOnly) {
        if (changes.fullReplacement || changes.clipsStructural) {
            m_allClipsTouched = true;
            m_lastTouchedClips.clear();
            m_lastTouchedTracks.clear();
        } else {
            m_allClipsTouched = false;
            m_lastTouchedClips.clear();
            m_lastTouchedTracks.clear();
            for (auto it = changes.clips.cbegin(); it != changes.clips.cend(); ++it) {
                m_lastTouchedClips.insert(it.key());
                if (const auto* prevClip = m_notifiedRoot ? nt::app::findClip(m_notifiedRoot, it.key()) : nullptr) {
                    m_lastTouchedTracks.insert(prevClip->trackId);
                }
                if (const auto* curClip = m_docIndex.findClip(it.key())) {
                    m_lastTouchedTracks.insert(curClip->trackId);
                }
            }
        }
    }

    const bool sourcePathChangedValue = changes.fullReplacement ||
        (m_notifiedSnapshot && m_notifiedSnapshot->sourcePath != m_timeline->sourcePath);
    const bool clipCountChangedValue = changes.fullReplacement || !m_notifiedRoot ||
        m_notifiedRoot->clips.size() != m_root->clips.size();

    const auto contentEnd = [this](const Document& doc) {
        double end = !doc.has(Document::Field::DurationMs) ? 0.0 : doc.durationMs();
        for (std::size_t i = 0; i < doc.clips.size(); ++i) {
            ++m_notificationClipVisits;
            const auto& c = doc.clips[i].get();
            end = std::max(end, c.startMs + c.durationMs);
        }
        return end;
    };
    const bool clipEndsChanged = std::any_of(changes.clips.cbegin(), changes.clips.cend(), [](const auto& fields) {
        return fields.contains(QStringLiteral("startMs")) || fields.contains(QStringLiteral("durationMs"));
    });
    const bool recomputeEnd = changes.fullReplacement || changes.clipsStructural || clipEndsChanged ||
        changes.documentFields.contains(QStringLiteral("durationMs"));
    const double nextEnd = recomputeEnd ? contentEnd(*m_root) : m_notifiedContentEnd;
    const bool contentEndChangedValue = changes.fullReplacement || nextEnd != m_notifiedContentEnd;
    m_notifiedContentEnd = nextEnd;

    // Publish baseline and ChangeSet before scalar slots can trigger nested edits.
    m_lastChangeSet = changes;
    m_notifiedRoot = m_root;
    m_notifiedSnapshot = m_timeline;
    m_notifiedGeneration = m_generation;

    // An edit that the editor did not push invalidates gesture tokens before any receiver runs.
    if (!m_pushingCommand) { noteExternalEdit(); }
    emit changed(changes);
    notifyKeys(changes, false);
    m_runtimeChangedTracks.clear();

    if (changes.fullReplacement || changes.documentFields.contains(QStringLiteral("id"))) { emit timelineIdChanged(); }
    if (changes.fullReplacement || changes.documentFields.contains(QStringLiteral("projectId"))) { emit projectIdChanged(); }
    if (sourcePathChangedValue) { emit sourcePathChanged(); }
    if (changes.fullReplacement || changes.documentFields.contains(QStringLiteral("name"))) { emit nameChanged(); }
    if (changes.fullReplacement || changes.documentFields.contains(QStringLiteral("fps"))) { emit fpsChanged(); }
    if (changes.fullReplacement || changes.documentFields.contains(QStringLiteral("dropFrame"))) { emit dropFrameChanged(); }
    if (changes.fullReplacement || changes.documentFields.contains(QStringLiteral("durationMs"))) { emit durationMsChanged(); }
    if (changes.fullReplacement || changes.documentFields.contains(QStringLiteral("width"))) { emit canvasWidthChanged(); }
    if (changes.fullReplacement || changes.documentFields.contains(QStringLiteral("height"))) { emit canvasHeightChanged(); }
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

double TimelineModel::contentEndMs() const {
    double end = m_timeline->durationMs;
    if (!m_root) { return end; }
    for (std::size_t i = 0; i < m_root->clips.size(); ++i) {
        const auto& c = m_root->clips[i].get();
        end = std::max(end, c.startMs + c.durationMs);
    }
    return end;
}

QJsonArray TimelineModel::clipsJson() const {
    if (!m_documentService) { return m_jsonView.clips(m_root); }
    QJsonArray rows;
    if (m_root) {
        for (const auto& clip : m_root->clips) { rows.append(clip->toJson()); } // json-boundary: requested clip list
    }
    return rows;
}

namespace {
QJsonObject inspectorFields(const TimelineClip& clip) {
    using Field = nt::schema::TimelineClip::Field;
    auto header = clip;
    header.notes.reset();
    header.controllers.reset();
    if (!header.versions().empty()) { header.editCold([&](auto& cold) { cold.versions = {}; }); }
    header.setOmitted(Field::Versions);
    auto fields = header.toJson();  // json-boundary: the inspector properties are JSON
    fields.remove(u"notes");
    fields.remove(u"controllers");
    fields.remove(u"versions");
    return fields;
}
} // namespace

TimelineModel::ClipInspectorEntry* TimelineModel::clipInspectorEntry(const QString& clipId) const {
    const auto* clip = findClip(clipId);
    if (!clip) { return nullptr; }
    if (const auto cached = m_clipInspectorMaps.find(clipId);
        cached != m_clipInspectorMaps.end() && &cached->node.get() == &clip->node.get()) {
        return &*cached;
    }
    return &*m_clipInspectorMaps.insert(clipId, {clip->node, inspectorFields(clip->node.get()), std::nullopt});
}

QJsonObject TimelineModel::clipInspectorObject(const QString& clipId) const {
    if (m_documentService) {
        const auto* clip = findSchemaClip(clipId);
        return clip ? inspectorFields(*clip) : QJsonObject{};
    }
    const auto* entry = clipInspectorEntry(clipId);
    return entry ? entry->object : QJsonObject{};
}

QVariantMap TimelineModel::clipInspectorMap(const QString& clipId) const {
    if (m_documentService) {
        const auto fields = clipInspectorObject(clipId);
        crossing("ClipInspector.clip", [&fields] { return fields; });
        return fields.toVariantMap();
    }
    auto* entry = clipInspectorEntry(clipId);
    if (!entry) { return {}; }
    if (!entry->map) {
        const auto& fields = entry->object;
        crossing("ClipInspector.clip", [&fields] { return fields; });
        entry->map = fields.toVariantMap();
    }
    return *entry->map;
}

QJsonArray TimelineModel::tracksJson() const {
    if (m_root && !m_root->has(nt::schema::Document::Field::Tracks)) { return m_root->extras.value(u"tracks").toArray(); }
    if (!m_documentService) { return m_jsonView.tracks(m_root); }
    QJsonArray rows;
    if (m_root) {
        for (const auto& track : m_root->tracks) { rows.append(track->toJson()); } // json-boundary: requested track list
    }
    return rows;
}

QJsonObject TimelineModel::documentObject() const {
    if (m_documentService) { return m_root ? m_root->toJson() : QJsonObject{}; } // json-boundary: requested document
    return m_jsonView.document(m_root);
}

QJsonObject TimelineModel::clipObject(const nt::Clip& clip) const {
    if (m_documentService) { return clip.node->toJson(); } // json-boundary: requested clip
    return m_jsonView.clip(clip.node);
}

QJsonObject TimelineModel::trackObject(const nt::Track& track) const {
    if (m_documentService) { return track.node->toJson(); } // json-boundary: requested track
    return m_jsonView.track(track.node);
}

QByteArray TimelineModel::documentJson() const {
    const auto source = m_documentService ? m_documentService->snapshotJson() : m_timeline->sourceJson;
    if (!source.isEmpty()) {
        return nt::qtjson::exactJson(documentObject(), source);  // json-boundary: export the edited document in writer order
    }
    return m_jsonCache.serialize(m_root);
}

bool TimelineModel::replaceClips(const QJsonArray& clips) {
    if (m_documentService) { return false; }
    const Measurement measurement(*this, "clip_diff");
    QJsonObject nextRaw = documentObject();
    nextRaw.insert(QStringLiteral("clips"), clips);
    const Root nextRoot = nt::app::parseAndReconcileFromRaw(m_root, documentObject(), nextRaw);
    if (nextRoot == m_root) { return false; }
    const ChangeSet pending = nt::app::diff(m_root, nextRoot);
    if (!nt::app::validate(*nextRoot, &pending).isEmpty()) { return false; }
    return installRoot(nextRoot, false, false);
}

bool TimelineModel::patchClips(const QJsonArray& changed) {
    return patch(changed, false);
}

bool TimelineModel::previewClips(const QJsonArray& changed) {
    return patch(changed, true);
}

bool TimelineModel::replaceRoot(const Root& nextRoot, bool transient) {
    if (m_documentService) { return false; }
    if (!nextRoot || nextRoot == m_root) { return false; }
    const ChangeSet pending = nt::app::diff(m_root, nextRoot);
    if (!nt::app::validate(*nextRoot, &pending).isEmpty()) { return false; }
    return installRoot(nextRoot, false, transient);
}

bool TimelineModel::patch(const QJsonArray& changed, bool transient) {
    if (m_documentService) { return false; }
    if (!m_root || changed.isEmpty()) { return false; }
    Document next = *m_root;
    bool any = false;
    for (const auto& value : changed) {
        const QJsonObject cObj = value.toObject();
        const QString id = cObj.value(u"id").toString();
        const auto idx = m_docIndex.clipIndexOf(id);
        if (!idx || *idx >= next.clips.size()) { return false; }
        const nt::Clip* prevClip = m_timeline->findClip(id.toStdString());
        if (prevClip && clipObject(*prevClip) == cObj) { continue; }

        TimelineClip parsed = TimelineClip::fromJson(cObj);
        if (!parsed.has(TimelineClip::Field::SourceType) || parsed.extras.contains(QStringLiteral("sourceType"))) {
            parsed.extras.remove(QStringLiteral("sourceType"));
            parsed = parsed.withSourceType(parsed.workflowId().has_value()
                ? TimelineClipSourceType::Generated : TimelineClipSourceType::Imported);
        }
        if (!parsed.has(TimelineClip::Field::Status) || parsed.extras.contains(QStringLiteral("status"))) {
            parsed.extras.remove(QStringLiteral("status"));
            const bool isGen = parsed.sourceType == TimelineClipSourceType::Imported ||
                (parsed.has(TimelineClip::Field::MediaType) && parsed.mediaType == TimelineClipMediaType::Midi) ||
                parsed.currentAssetId().has_value();
            parsed = parsed.withStatus(isGen ? TimelineClipStatus::Generated : TimelineClipStatus::Draft);
        }
        if (!parsed.has(TimelineClip::Field::Versions) || parsed.extras.contains(QStringLiteral("versions"))) {
            parsed.extras.remove(QStringLiteral("versions"));
            parsed = parsed.withVersions({});
        }
        const auto& oldClip = next.clips[*idx].get();
        if (parsed == oldClip) { continue; }
        // Preserve unchanged persistent lists (notes, effects, etc.) from oldClip if equal.
        if (oldClip.notes && parsed.notes && *oldClip.notes == *parsed.notes) { parsed.notes = oldClip.notes; }
        // Share the cold part when equal, else its equal lists (D26).
        if (parsed.cold_ == oldClip.cold_) {
            parsed.cold_ = oldClip.cold_;
        } else {
            if (oldClip.effects && parsed.effects && *oldClip.effects == *parsed.effects) { parsed.effects = oldClip.effects; }
            if (!parsed.versions().empty() && oldClip.versions() == parsed.versions()) { parsed.editCold([&](auto& cold) { cold.versions = oldClip.versions(); }); }
        }
        next.clips = next.clips.set(*idx, Box<TimelineClip>(std::move(parsed)));
        next.setOmitted(Document::Field::Clips, false);
        any = true;
    }
    if (!any) { return false; }
    const Root nextRoot = std::make_shared<const Document>(std::move(next));
    const ChangeSet pending = nt::app::diff(m_root, nextRoot);
    if (!nt::app::validate(*nextRoot, &pending).isEmpty()) { return false; }
    return installRoot(nextRoot, false, transient);
}

bool TimelineModel::previewTrackEffects(const QJsonArray& tracks) {
    if (m_documentService) { return false; }
    if (tracks == m_jsonView.tracks(m_root) ||
        tracks.size() != qsizetype(m_root->tracks.size())) {
        return false;
    }
    QJsonObject nextRaw = documentObject();
    nextRaw.insert(QStringLiteral("tracks"), tracks);
    const Root nextRoot = nt::app::parseAndReconcileFromRaw(m_root, documentObject(), nextRaw);
    if (nextRoot == m_root) { return false; }
    const ChangeSet changes = nt::app::diff(m_root, nextRoot);
    if (changes.tracksStructural) { return false; }
    for (auto it = changes.tracks.cbegin(); it != changes.tracks.cend(); ++it) {
        if (it.value() != QSet<QString>{QStringLiteral("effects")}) { return false; }
    }
    return installRoot(nextRoot, false, true);
}

bool TimelineModel::previewTrackHeight(const QString& trackId, double heightPx) {
    if (m_documentService) { return false; }
    const auto* track = findSchemaTrack(trackId);
    if (!track) { return false; }
    if (track->heightPx.value_or(64.0) == heightPx) { return false; }
    const Root nextRoot = nt::app::updateTrack(m_root, trackId, [heightPx](TimelineTrack t) {
        t.heightPx = heightPx;
        return t;
    });
    if (nextRoot == m_root) { return false; }
    const auto prevTimeline = m_timeline;
    const ChangeSet stepChanges = nt::app::diff(m_root, nextRoot);
    auto nextTimeline = nt::app::projectTimeline(nextRoot, &stepChanges, m_root, prevTimeline, m_media, m_mattes);
    m_root = nextRoot;
    m_timeline = std::move(nextTimeline);
    m_docIndex.update(m_root, &stepChanges);
    if (!m_tracks->refresh(m_timeline.get(), stepChanges)) {
        m_tracks->reset(m_timeline.get());
    }
    return true;
}

void TimelineModel::settleTransient() {
    if (!m_hasTransient) { return; }
    m_hasTransient = false;
    {
        const Measurement measurement(*this, "signal_fanout");
        notifyChanges(false);
        emit sourceChanged();
    }
}

bool TimelineModel::trackTouched(const QString& trackId) const {
    return m_allClipsTouched || m_lastTouchedTracks.contains(trackId);
}

bool TimelineModel::clipTouched(const QString& clipId) const {
    return m_allClipsTouched || m_lastTouchedClips.contains(clipId);
}

const nt::Clip* TimelineModel::findClip(const QString& clipId) const {
    return m_timeline->findClip(clipId.toStdString());
}

void TimelineModel::pushCommand(std::unique_ptr<QUndoCommand> command) {
    if (m_documentService) { return; }
    if (m_stager && (m_stagingDepth > 0 || (!m_applyingEdit.isEmpty() && m_stageNext.contains(m_applyingEdit)))) {
        if (const auto* document = dynamic_cast<const DocumentCommand*>(command.get())) {
            m_stageNext.remove(m_applyingEdit);
            // A caller that showed the change before committing it put the document back first.
            if (m_root != document->beforeRoot()) { replaceRoot(document->beforeRoot()); }
            ++m_stagedCommits;
            m_stager(StagedCommit{document->text(), m_applyingEdit, m_applyingPayload, document->beforeRoot(), document->afterRoot()});
            return;
        }
    }
    const Measurement measurement(*this, "undo_stack");
    const QScopedValueRollback<bool> pushing(m_pushingCommand, true);
    // QUndoStack takes ownership and destroys discarded commands on the UI thread.
    m_undo->push(command.release());
}

quint64 TimelineModel::commitEdit(const QString& text, const QJsonArray& before, const QJsonArray& after, int mergeId,
                                  bool continuation) {
    const QJsonArray savedBefore = before;
    const QJsonArray savedAfter = after;
    if (m_documentService || m_readOnly || savedBefore == savedAfter) { return 0; }
    const Measurement measurement(*this, "commit_edit");
    const auto liveBefore = clipsJson();
    { const Measurement fanout(*this, "before_command_fanout"); emit beforeCommand(); }
    const auto restored = clipsJson();
    // An external command may have been computed against a transient preview.
    const bool rebased = liveBefore != restored;
    const auto commandBefore = rebased ? restored : savedBefore;
    const auto commandAfter = rebased ? nt::motion::rebaseClipDelta(restored, savedBefore, savedAfter) : savedAfter;
    if (rebased && commandBefore == commandAfter) { return 0; }

    QJsonObject beforeRaw = documentObject();
    beforeRaw.insert(QStringLiteral("clips"), commandBefore);
    QJsonObject afterRaw = documentObject();
    afterRaw.insert(QStringLiteral("clips"), commandAfter);

    const Root beforeRoot = nt::app::parseAndReconcileFromRaw(m_root, documentObject(), beforeRaw);
    const Root afterRoot = nt::app::parseAndReconcileFromRaw(beforeRoot, beforeRaw, afterRaw);
    if (beforeRoot == afterRoot) { return 0; }

    const ChangeSet pending = nt::app::diff(beforeRoot, afterRoot);
    if (!nt::app::validate(*afterRoot, &pending).isEmpty()) { return 0; }

    const auto token = nextCommandToken();
    const QPointer<TimelineModel> owner(this);
    auto command = std::make_unique<DocumentCommand>(
        text, beforeRoot, afterRoot,
        [owner](const Root& root) { if (owner) owner->installFromHistory(root); },
        token, mergeId, continuation);
    pushCommand(std::move(command));
    return token;
}

quint64 TimelineModel::commitRoot(const QString& text, const Root& before, const Root& after, int mergeId,
                                  bool continuation) {
    if (m_documentService || m_readOnly || !before || !after || before == after) { return 0; }
    const Measurement measurement(*this, "commit_edit");
    const Root liveBefore = m_root;
    const QPointer<TimelineModel> owner(this);
    { const Measurement fanout(*this, "before_command_fanout"); emit beforeCommand(); }
    if (!owner || m_readOnly) { return 0; }

    Root commandBefore = before;
    Root commandAfter = after;
    if (m_root != liveBefore) {
        // An external command settled during beforeCommand: rebase clip delta onto m_root.
        QHash<QString, Box<TimelineClip>> baseById;
        for (const auto& box : m_root->clips) { baseById.insert(box->id, box); }
        QHash<QString, Box<TimelineClip>> beforeById;
        for (const auto& box : before->clips) { beforeById.insert(box->id, box); }
        std::vector<Box<TimelineClip>> rebased;
        rebased.reserve(after->clips.size());
        for (const auto& afterBox : after->clips) {
            const auto beforeIt = beforeById.constFind(afterBox->id);
            const auto baseIt = baseById.constFind(afterBox->id);
            if (beforeIt == beforeById.cend() || baseIt == baseById.cend()) {
                rebased.push_back(afterBox);
            } else if (&beforeIt.value().get() == &afterBox.get()) {
                rebased.push_back(baseIt.value());
            } else if (&baseIt.value().get() == &beforeIt.value().get()) {
                rebased.push_back(afterBox);
            } else {
                const QJsonArray merged = nt::motion::rebaseClipDelta(
                    QJsonArray{baseIt.value()->toJson()},
                    QJsonArray{beforeIt.value()->toJson()},
                    QJsonArray{afterBox->toJson()});
                rebased.emplace_back(TimelineClip::fromJson(merged[0].toObject()));
            }
        }
        Document doc = *m_root;
        doc.clips = Rows<TimelineClip>(rebased.begin(), rebased.end());
        doc.setOmitted(Document::Field::Clips, false);
        commandBefore = m_root;
        commandAfter = std::make_shared<const Document>(std::move(doc));
        if (commandBefore->clips == commandAfter->clips) { return 0; }
    }

    const ChangeSet pending = nt::app::diff(commandBefore, commandAfter);
    if (!nt::app::validate(*commandAfter, &pending).isEmpty()) { return 0; }

    const auto token = nextCommandToken();
    auto command = std::make_unique<DocumentCommand>(
        text, commandBefore, commandAfter,
        [owner](const Root& root) { if (owner) owner->installFromHistory(root); },
        token, mergeId, continuation);
    pushCommand(std::move(command));
    return token;
}

bool TimelineModel::setName(const QString& name) {
    if (m_documentService) { return false; }
    if (m_readOnly || !m_root) { return false; }
    const QString trimmed = name.trimmed();
    if (trimmed.isEmpty() || trimmed == m_root->nameOr()) { return false; }
    Document doc = m_root->withName(trimmed);
    return commitRoot(QStringLiteral("Rename timeline"), m_root, std::make_shared<const Document>(std::move(doc))) != 0;
}

bool TimelineModel::moveClip(const QString& clipId, double startMs) {
    if (m_readOnly) { return false; }
    const auto* clip = findSchemaClip(clipId);
    if (!clip) { return false; }
    const double clamped = std::max(0.0, startMs);
    if (clip->startMs == clamped) { return false; }
    if (m_documentService) {
        return applyEdit(QStringLiteral("moveClip"), {{"clipId", clipId}, {"deltaMs", clamped - clip->startMs}}) != 0;
    }
    const Root beforeRoot = m_root;
    const Root afterRoot = nt::app::updateClip(beforeRoot, clipId, [clamped](TimelineClip c) {
        return c.withStartMs(clamped);
    });
    if (afterRoot == beforeRoot) { return false; }

    const QPointer<TimelineModel> owner(this);
    { const Measurement fanout(*this, "before_command_fanout"); emit beforeCommand(); }
    if (!owner || m_readOnly) { return false; }

    Root cmdBefore = m_root;
    Root cmdAfter = (m_root == beforeRoot) ? afterRoot : nt::app::updateClip(m_root, clipId, [clamped](TimelineClip c) {
        return c.withStartMs(clamped);
    });
    if (cmdAfter == cmdBefore) { return false; }

    const auto token = nextCommandToken();
    auto command = std::make_unique<DocumentCommand>(
        QStringLiteral("Move clip"), cmdBefore, cmdAfter,
        [owner](const Root& root) { if (owner) owner->installFromHistory(root); },
        token);
    pushCommand(std::move(command));
    return true;
}

QJsonArray TimelineModel::markersJson() const {
    QJsonArray markers;
    if (m_root) { for (const auto& marker : m_root->markers) { markers.append(marker.toJson()); } }
    return markers;
}

QVariantList TimelineModel::markers() const {
    const auto json = markersJson();
    crossing("TimelineModel.markers", [&json] { return json; });
    return json.toVariantList();
}

bool TimelineModel::replaceMarkers(const QJsonArray& incoming) {
    if (m_documentService) { return false; }
    const Measurement measurement(*this, "marker_replace");
    const QJsonArray markers = incoming;
    { const Measurement fanout(*this, "before_command_fanout"); emit beforeCommand(); }
    if (markers == markersJson()) { return false; }
    std::vector<TimelineMarker> list;
    list.reserve(static_cast<std::size_t>(markers.size()));
    for (const auto& val : markers) {
        list.push_back(TimelineMarker::fromJson(val.toObject()));
    }
    const Root nextRoot = nt::app::updateRoot(m_root, [&](Document doc) {
        return doc.withMarkers(List<TimelineMarker>(list.begin(), list.end()));
    });
    return installRoot(nextRoot, false, false);
}

QString TimelineModel::addMarker(double timeMs, const QString& label) {
    if (m_readOnly) { return {}; }
    const QString id = QUuid::createUuid().toString(QUuid::Id128);
    if (m_documentService) {
        return applyEdit(QStringLiteral("addMarker"), {{"id", id}, {"timeMs", timeMs}, {"label", label}}) ? id : QString{};
    }
    TimelineMarker mk;
    mk = mk.withId(id)
           .withTimeMs(std::max(0.0, std::round(timeMs)))
           .withLabel(label);
    const Root beforeRoot = m_root;
    const QPointer<TimelineModel> owner(this);
    { const Measurement fanout(*this, "before_command_fanout"); emit beforeCommand(); }
    if (!owner || m_readOnly) { return {}; }
    const Root cmdBefore = m_root;
    const Root cmdAfter = nt::app::updateRoot(cmdBefore, [&mk](Document doc) {
        return doc.withMarkers(doc.markers.push_back(mk));
    });
    const auto token = nextCommandToken();
    pushCommand(std::make_unique<DocumentCommand>(
        QStringLiteral("Add marker"), cmdBefore, cmdAfter,
        [owner](const Root& root) { if (owner) owner->installFromHistory(root); },
        token));
    return id;
}

bool TimelineModel::deleteMarker(const QString& markerId) {
    if (m_readOnly || !m_root) { return false; }
    if (m_documentService) { return applyEdit(QStringLiteral("deleteMarker"), {{"id", markerId}}) != 0; }
    const auto findIdx = [&](const Root& r) -> std::optional<std::size_t> {
        for (std::size_t i = 0; i < r->markers.size(); ++i) {
            if (r->markers[i].id == markerId) { return i; }
        }
        return std::nullopt;
    };
    if (!findIdx(m_root)) { return false; }
    const QPointer<TimelineModel> owner(this);
    { const Measurement fanout(*this, "before_command_fanout"); emit beforeCommand(); }
    if (!owner || m_readOnly) { return false; }
    const Root cmdBefore = m_root;
    const auto idx = findIdx(cmdBefore);
    if (!idx) { return false; }
    const Root cmdAfter = nt::app::updateRoot(cmdBefore, [idx](Document doc) {
        return doc.withMarkers(doc.markers.erase(*idx));
    });
    const auto token = nextCommandToken();
    pushCommand(std::make_unique<DocumentCommand>(
        QStringLiteral("Delete marker"), cmdBefore, cmdAfter,
        [owner](const Root& root) { if (owner) owner->installFromHistory(root); },
        token));
    return true;
}

void TimelineModel::close() {
    if (m_documentService) { return; }
    nt::Timeline empty;
    empty.name = m_timeline->name;
    empty.fps = m_timeline->fps;
    empty.width = m_timeline->width;
    empty.height = m_timeline->height;
    // The documentReplaced listeners already see no document.
    const QScopedValueRollback closing(m_closing, true);
    installTimeline(std::move(empty), nullptr);
}

bool TimelineModel::readOnly() const {
    return m_readOnly || (m_documentService && (!documentServiceReady() || documentServiceEditsRetained()));
}

void TimelineModel::setReadOnly(bool readOnly) {
    if (m_readOnly == readOnly) { return; }
    m_readOnly = readOnly;
    if (readOnly && !m_documentService) { m_undo->clear(); }
    emit readOnlyChanged();
    if (m_documentService) { emit historyChanged(); }
}

quint64 TimelineModel::applyEdit(const QString& name, const QJsonObject& payload) {
    if (m_documentService) {
        if (readOnly() || m_stagingDepth > 0 || !m_stageNext.isEmpty()) { return 0; }
        return m_documentService->edit(name, payload) ? nextCommandToken() : 0;
    }
    return applyEdit(name, payload, nt::app::findEdit(name));
}

quint64 TimelineModel::applyEditBatch(const QJsonArray& edits, const QString& label) {
    return m_documentService && !readOnly() && m_stagingDepth == 0 && m_stageNext.isEmpty() &&
           m_documentService->editBatch(edits, label) ? nextCommandToken() : 0;
}

quint64 TimelineModel::applyServiceGesture(const QJsonArray& edits, const QString& label,
                                          const Root& before, const Root& after, std::function<void()> applied) {
    if (!m_documentService || m_readOnly || m_stagingDepth > 0 || !m_stageNext.isEmpty() ||
        edits.isEmpty() || !before || !after || before == after) { return 0; }
    const QPointer<TimelineModel> timeline(this);
    auto check = [timeline, before, tracks = gestureTracks(before, after)] {
        return timeline && sameGestureTracks(before, timeline->root(), tracks);
    };
    const auto first = edits.first().toObject();
    const bool queued = edits.size() == 1
        ? m_documentService->edit(first.value(u"name").toString(), first.value(u"payload").toObject(),
                                  std::move(check), std::move(applied))
        : m_documentService->editBatch(edits, label, std::move(check), std::move(applied));
    return queued ? nextCommandToken() : 0;
}

quint64 TimelineModel::applyEdit(const QString& name, const QJsonObject& payload,
                                 const nt::app::Edit& edit) {
    if (m_documentService || m_readOnly || !edit) { return 0; }
    const Measurement measurement(*this, "apply_edit");

    const auto runEdit = [&](const Root& currentRoot) -> Root {
        try {
            nt::app::EditResult res;
            {
                const Measurement fnScope(*this, "edit_function");
                res = edit(currentRoot, payload);
            }
            return nt::app::validatedEdit(currentRoot, res);
        } catch (const std::exception& error) {
            qWarning("edit %s failed: %s", qPrintable(name), error.what());
            return {};
        }
    };

    Root before = m_root;
    Root after = runEdit(before);
    if (!after) { return 0; }

    const QPointer<TimelineModel> owner(this);
    { const Measurement fanout(*this, "before_command_fanout"); emit beforeCommand(); }
    if (!owner || m_readOnly) { return 0; }

    if (m_root != before) {
        before = m_root;
        after = runEdit(before);
        if (!after) { return 0; }
    }

    const auto token = nextCommandToken();
    const QScopedValueRollback<QString> applying(m_applyingEdit, name);
    const QScopedValueRollback<QJsonObject> applyingPayload(m_applyingPayload, payload);
    const QHash<QString, QString> musicLabels{
        {QStringLiteral("insert_time"), tr("Insert silence")},
        {QStringLiteral("delete_time"), tr("Delete section")},
        {QStringLiteral("duplicate_range"), tr("Duplicate section")},
        {QStringLiteral("paste_range"), tr("Paste section")},
        {QStringLiteral("music.setAutoCrossfade"), tr("Set automatic crossfade")},
        {QStringLiteral("set_clip_params"), tr("Set clip parameters")},
        {QStringLiteral("join_clips"), tr("Join clips")},
        {QStringLiteral("loop_clip"), tr("Loop clip")},
        {QStringLiteral("duplicate_clip"), tr("Repeat clip")},
        {QStringLiteral("move_clip"), tr("Move clip")},
        {QStringLiteral("split_clip"), tr("Split clip")},
        {QStringLiteral("trim_clip"), tr("Trim clip")},
        {QStringLiteral("add_media_clip"), tr("Add media clip")},
        {QStringLiteral("chords.place"), tr("Place chord")},
        {QStringLiteral("chords.update"), tr("Change chord")},
        {QStringLiteral("chords.remove"), tr("Delete chord")},
        {QStringLiteral("chords.fillProgression"), tr("Load progression")},
        {QStringLiteral("chords.transpose"), tr("Transpose chords")},
        {QStringLiteral("chords.detect"), tr("Detect chords")},
        {QStringLiteral("chords.fitNotes"), tr("Fit notes to chords")},
        {QStringLiteral("harmony.set"), tr("Change clip harmony")},
        {QStringLiteral("harmony.loadComp"), tr("Load comp pattern")},
        {QStringLiteral("harmony.addChordTrack"), tr("Add chord track")}};

    auto command = std::make_unique<DocumentCommand>(
        musicLabels.value(name, name), before, after,
        [owner](const Root& root) { if (owner) owner->installFromHistory(root); },
        token);
    pushCommand(std::move(command));
    return token;
}

bool TimelineModel::setProjectId(const QString& projectId) {
    if (m_documentService) { return false; }
    if (projectId.isEmpty() || this->projectId() == projectId) { return false; }
    const QPointer<TimelineModel> owner(this);
    { const Measurement fanout(*this, "before_command_fanout"); emit beforeCommand(); }
    if (!owner || this->projectId() == projectId) { return false; }
    const Root nextRoot = nt::app::updateRoot(m_root, [&projectId](Document doc) {
        return doc.withProjectId(projectId);
    });
    return installRoot(nextRoot, false, false);
}

void TimelineModel::registerMedia(const nt::Clip& incoming) {
    struct MediaSlot {
        std::string path;
        std::shared_ptr<const nodetool::MediaLease> lease;
        nt::MediaLoadState state = nt::MediaLoadState::Unresolved;
        std::string error;
        std::uint64_t generation = 0;

        bool hasMedia() const noexcept {
            return lease != nullptr ||
                   (!path.empty() && state != nt::MediaLoadState::Pending && state != nt::MediaLoadState::Failed);
        }
        bool activelyReported() const noexcept {
            return lease != nullptr || !path.empty() || state != nt::MediaLoadState::Unresolved || generation != 0;
        }
    };
    const auto normalizeSlot = [](MediaSlot slot) {
        if (slot.state == nt::MediaLoadState::Unresolved && (slot.lease != nullptr || !slot.path.empty())) {
            slot.state = nt::MediaLoadState::Ready;
        }
        return slot;
    };
    const auto mergeSlot = [](const MediaSlot& prev, const MediaSlot& in, bool partialUpdate) -> MediaSlot {
        if (prev.generation > 0 && in.generation > 0 && in.generation < prev.generation) {
            return prev;
        }
        if (partialUpdate && !in.activelyReported()) {
            return prev;
        }
        if (in.state == nt::MediaLoadState::Pending && !in.lease && in.path.empty() && prev.hasMedia()) {
            MediaSlot kept = prev;
            kept.generation = std::max(prev.generation, in.generation);
            return kept;
        }
        MediaSlot merged = in;
        merged.generation = std::max(prev.generation, in.generation);
        return merged;
    };

    const QString primaryKey = nt::app::mediaKey(incoming.node.get());
    const QString matteId = nt::doc::generatedMatteAssetId(incoming.node.get());
    const QString matteKey = nt::app::matteMediaKey(matteId);

    const MediaSlot inPicture = normalizeSlot(
        {incoming.mediaPath, incoming.media.picture, incoming.pictureLoadState, incoming.pictureLoadError,
         incoming.pictureRequestGeneration});
    const MediaSlot inAudio = normalizeSlot(
        {incoming.audioPath, incoming.media.audio, incoming.audioLoadState, incoming.audioLoadError,
         incoming.audioRequestGeneration});
    const MediaSlot inMatte = normalizeSlot(
        {incoming.generatedMattePath, incoming.media.matte, incoming.matteLoadState, incoming.matteLoadError,
         incoming.matteRequestGeneration});
    const bool hasIncomingOriginal = incoming.media.original != nullptr || !incoming.originalMediaPath.empty();
    const bool primaryReported = inPicture.activelyReported() || inAudio.activelyReported() || hasIncomingOriginal;
    const bool matteReported = inMatte.activelyReported();
    const bool partialUpdate = primaryReported || matteReported;
    const bool updatePrimary = primaryReported || !partialUpdate;
    const bool updateMatte = !matteKey.isEmpty() && (matteReported || !partialUpdate);

    nt::app::ResolvedMediaPaths mergedPrimary;
    if (updatePrimary) {
        const auto previous = m_media.constFind(primaryKey);
        if (previous != m_media.constEnd()) {
            const MediaSlot prevPicture{previous->picture, previous->leases.picture, previous->pictureLoadState,
                                        previous->pictureLoadError, previous->pictureRequestGeneration};
            const MediaSlot prevAudio{previous->audio, previous->leases.audio, previous->audioLoadState,
                                      previous->audioLoadError, previous->audioRequestGeneration};
            const MediaSlot picture = mergeSlot(prevPicture, inPicture, partialUpdate);
            const MediaSlot audio = mergeSlot(prevAudio, inAudio, partialUpdate);

            const bool pictureStale = prevPicture.generation > 0 && inPicture.generation > 0 &&
                                      inPicture.generation < prevPicture.generation;
            const bool audioStale = prevAudio.generation > 0 && inAudio.generation > 0 &&
                                    inAudio.generation < prevAudio.generation;

            mergedPrimary.picture = picture.path;
            mergedPrimary.leases.picture = picture.lease;
            mergedPrimary.pictureLoadState = picture.state;
            mergedPrimary.pictureLoadError = picture.error;
            mergedPrimary.pictureRequestGeneration = picture.generation;

            mergedPrimary.audio = audio.path;
            mergedPrimary.leases.audio = audio.lease;
            mergedPrimary.audioLoadState = audio.state;
            mergedPrimary.audioLoadError = audio.error;
            mergedPrimary.audioRequestGeneration = audio.generation;

            if (hasIncomingOriginal && !pictureStale && !audioStale) {
                mergedPrimary.originalPicture = incoming.originalMediaPath;
                mergedPrimary.leases.original = incoming.media.original;
            } else if (!partialUpdate ||
                       (picture.state == nt::MediaLoadState::Failed && !audio.hasMedia()) ||
                       (audio.state == nt::MediaLoadState::Failed && !picture.hasMedia())) {
                mergedPrimary.originalPicture.clear();
                mergedPrimary.leases.original.reset();
            } else {
                mergedPrimary.originalPicture = previous->originalPicture;
                mergedPrimary.leases.original = previous->leases.original;
            }
        } else {
            mergedPrimary.picture = inPicture.path;
            mergedPrimary.leases.picture = inPicture.lease;
            mergedPrimary.pictureLoadState = inPicture.state;
            mergedPrimary.pictureLoadError = inPicture.error;
            mergedPrimary.pictureRequestGeneration = inPicture.generation;

            mergedPrimary.originalPicture = incoming.originalMediaPath;
            mergedPrimary.leases.original = incoming.media.original;

            mergedPrimary.audio = inAudio.path;
            mergedPrimary.leases.audio = inAudio.lease;
            mergedPrimary.audioLoadState = inAudio.state;
            mergedPrimary.audioLoadError = inAudio.error;
            mergedPrimary.audioRequestGeneration = inAudio.generation;
        }
        m_media.insert(primaryKey, mergedPrimary);
    }

    nt::app::ResolvedMediaPaths mergedMatte;
    if (updateMatte) {
        const auto previousMatte = m_media.constFind(matteKey);
        if (previousMatte != m_media.constEnd()) {
            const MediaSlot prevMatte{previousMatte->matte, previousMatte->leases.matte, previousMatte->matteLoadState,
                                      previousMatte->matteLoadError, previousMatte->matteRequestGeneration};
            const MediaSlot matte = mergeSlot(prevMatte, inMatte, partialUpdate);
            mergedMatte.matte = matte.path;
            mergedMatte.leases.matte = matte.lease;
            mergedMatte.matteLoadState = matte.state;
            mergedMatte.matteLoadError = matte.error;
            mergedMatte.matteRequestGeneration = matte.generation;
        } else {
            mergedMatte.matte = inMatte.path;
            mergedMatte.leases.matte = inMatte.lease;
            mergedMatte.matteLoadState = inMatte.state;
            mergedMatte.matteLoadError = inMatte.error;
            mergedMatte.matteRequestGeneration = inMatte.generation;
        }
        m_media.insert(matteKey, mergedMatte);
        if (!mergedMatte.matte.empty()) {
            m_mattes.insert(matteId, mergedMatte.matte);
        } else if (mergedMatte.matteLoadState == nt::MediaLoadState::Failed ||
                   (!partialUpdate && mergedMatte.matteLoadState == nt::MediaLoadState::Unresolved)) {
            m_mattes.remove(matteId);
        }
    }

    // D19: update resolved media paths on m_timeline without changing m_root.
    auto next = std::make_shared<nt::Timeline>(*m_timeline);
    bool anyChanged = false;
    bool anyGenerationChanged = false;
    for (std::size_t i = 0; i < next->clips.size() && i < m_root->clips.size(); ++i) {
        auto& clip = next->clips[i];
        const auto& sc = m_root->clips[i].get();
        QSet<QString> fields;
        if (updatePrimary && nt::app::mediaKey(sc) == primaryKey) {
            const bool pictureLeaseChanged = clip.media.picture != mergedPrimary.leases.picture;
            const bool originalLeaseChanged = clip.media.original != mergedPrimary.leases.original;
            const bool audioLeaseChanged = clip.media.audio != mergedPrimary.leases.audio;
            clip.media.picture = mergedPrimary.leases.picture;
            clip.media.original = mergedPrimary.leases.original;
            clip.media.audio = mergedPrimary.leases.audio;
            if (clip.mediaPath != mergedPrimary.picture || pictureLeaseChanged) {
                clip.mediaPath = mergedPrimary.picture;
                fields.insert(QStringLiteral("mediaPath"));
            }
            if (clip.originalMediaPath != mergedPrimary.originalPicture || originalLeaseChanged) {
                clip.originalMediaPath = mergedPrimary.originalPicture;
                fields.insert(QStringLiteral("originalMediaPath"));
            }
            if (clip.audioPath != mergedPrimary.audio || audioLeaseChanged) {
                clip.audioPath = mergedPrimary.audio;
                fields.insert(QStringLiteral("audioPath"));
            }
            if (clip.pictureLoadState != mergedPrimary.pictureLoadState ||
                clip.pictureLoadError != mergedPrimary.pictureLoadError) {
                clip.pictureLoadState = mergedPrimary.pictureLoadState;
                clip.pictureLoadError = mergedPrimary.pictureLoadError;
                fields.insert(QStringLiteral("mediaPath"));
            }
            if (clip.audioLoadState != mergedPrimary.audioLoadState ||
                clip.audioLoadError != mergedPrimary.audioLoadError) {
                clip.audioLoadState = mergedPrimary.audioLoadState;
                clip.audioLoadError = mergedPrimary.audioLoadError;
                fields.insert(QStringLiteral("audioPath"));
            }
            if (clip.pictureRequestGeneration != mergedPrimary.pictureRequestGeneration ||
                clip.audioRequestGeneration != mergedPrimary.audioRequestGeneration) {
                clip.pictureRequestGeneration = mergedPrimary.pictureRequestGeneration;
                clip.audioRequestGeneration = mergedPrimary.audioRequestGeneration;
                anyGenerationChanged = true;
            }
        }
        if (updateMatte && !matteId.isEmpty() && nt::doc::generatedMatteAssetId(sc) == matteId) {
            const bool matteLeaseChanged = clip.media.matte != mergedMatte.leases.matte;
            clip.media.matte = mergedMatte.leases.matte;
            if (clip.generatedMattePath != mergedMatte.matte || matteLeaseChanged) {
                clip.generatedMattePath = mergedMatte.matte;
                fields.insert(QStringLiteral("generatedMattePath"));
            }
            if (clip.matteLoadState != mergedMatte.matteLoadState ||
                clip.matteLoadError != mergedMatte.matteLoadError) {
                clip.matteLoadState = mergedMatte.matteLoadState;
                clip.matteLoadError = mergedMatte.matteLoadError;
                fields.insert(QStringLiteral("generatedMattePath"));
            }
            if (clip.matteRequestGeneration != mergedMatte.matteRequestGeneration) {
                clip.matteRequestGeneration = mergedMatte.matteRequestGeneration;
                anyGenerationChanged = true;
            }
        }
        if (!fields.isEmpty()) {
            m_runtimeClipChanges[sc.id].unite(fields);
            m_runtimeChangedTracks.insert(sc.trackId);
            anyChanged = true;
        }
    }
    if (!anyChanged && !anyGenerationChanged) { return; }
    next->revision = nt::nextTimelineRevision();
    m_timeline = std::move(next);
    m_tracks->rebind(m_timeline.get());
    if (!anyChanged) { return; }
    {
        const Measurement measurement(*this, "signal_fanout");
        notifyChanges(false);
        emit sourceChanged();
    }
}

QSet<QString> TimelineModel::resolvedMediaPaths() const {
    QSet<QString> paths;
    for (const auto& media : m_media) {
        if (!media.picture.empty()) paths.insert(QString::fromStdString(media.picture));
        if (!media.originalPicture.empty()) paths.insert(QString::fromStdString(media.originalPicture));
        if (!media.audio.empty()) paths.insert(QString::fromStdString(media.audio));
        if (!media.matte.empty()) paths.insert(QString::fromStdString(media.matte));
    }
    for (const auto& matte : m_mattes) {
        if (!matte.empty()) paths.insert(QString::fromStdString(matte));
    }
    return paths;
}

void TimelineModel::registerMatteMedia(const QString& assetId, const std::string& path) {
    if (assetId.isEmpty()) { return; }
    m_mattes.insert(assetId, path);
    const nt::MediaLoadState nextMatteState =
        path.empty() ? nt::MediaLoadState::Unresolved : nt::MediaLoadState::Ready;
    const QString matteKey = nt::app::matteMediaKey(assetId);
    auto& matteEntry = m_media[matteKey];
    matteEntry.matte = path;
    if (path.empty()) { matteEntry.leases.matte.reset(); }
    matteEntry.matteLoadState = nextMatteState;
    matteEntry.matteLoadError.clear();
    // D19: update matte path without changing m_root.
    auto next = std::make_shared<nt::Timeline>(*m_timeline);
    bool anyChanged = false;
    for (std::size_t i = 0; i < next->clips.size() && i < m_root->clips.size(); ++i) {
        auto& clip = next->clips[i];
        const auto& sc = m_root->clips[i].get();
        const QString clipMatteId = nt::doc::generatedMatteAssetId(sc);
        if (clipMatteId == assetId) {
            const bool leaseCleared = path.empty() && clip.media.matte != nullptr;
            if (path.empty()) { clip.media.matte.reset(); }
            if (clip.generatedMattePath != path || clip.matteLoadState != nextMatteState ||
                !clip.matteLoadError.empty() || leaseCleared) {
                clip.generatedMattePath = path;
                clip.matteLoadState = nextMatteState;
                clip.matteLoadError.clear();
                m_runtimeClipChanges[sc.id].insert(QStringLiteral("generatedMattePath"));
                m_runtimeChangedTracks.insert(sc.trackId);
                anyChanged = true;
            }
        }
    }
    if (!anyChanged) { return; }
    next->revision = nt::nextTimelineRevision();
    m_timeline = std::move(next);
    m_tracks->rebind(m_timeline.get());
    {
        const Measurement measurement(*this, "signal_fanout");
        notifyChanges(false);
        emit sourceChanged();
    }
}

bool TimelineModel::settleDocument(const QJsonObject& document) {
    if (m_documentService) { return false; }
    // Step 2: fromJson + validate
    Document parsedDoc;
    {
        const Measurement measurement(*this, "parse");
        parsedDoc = nt::app::parseAndNormalizeDocument(document);
        if (!nt::app::validate(parsedDoc).isEmpty()) { return false; }
    }
    const Root beforeRoot = m_root;
    const QJsonObject beforeRaw = documentObject();
    const QJsonObject incoming = document;
    // Step 3: emit beforeCommand
    { const Measurement fanout(*this, "before_command_fanout"); emit beforeCommand(); }
    // Step 5: rebase if listener changed root in beforeCommand (D20)
    Root freshRoot;
    if (m_root == beforeRoot) {
        freshRoot = std::make_shared<const Document>(std::move(parsedDoc));
    } else {
        const QJsonObject rebased = nt::motion::rebaseDocumentDelta(documentObject(), beforeRaw, incoming);
        Document rebasedDoc = nt::app::parseAndNormalizeDocument(rebased);
        if (!nt::app::validate(rebasedDoc).isEmpty()) { return false; }
        freshRoot = std::make_shared<const Document>(std::move(rebasedDoc));
    }
    // Step 6: reconcile with current root
    const Root settledRoot = nt::app::reconcile(m_root, freshRoot);
    // Step 8: install and emit commandSettled
    if (!installRoot(settledRoot, false, false)) { return false; }
    emit commandSettled();
    return true;
}

TimelineModel::LastCommand TimelineModel::lastCommand() const {
    const int count = m_undo->count();
    if (count <= 0 || m_undo->index() != count) { return {}; }
    const auto* command = dynamic_cast<const DocumentCommand*>(m_undo->command(count - 1));
    return command ? LastCommand{command->token(), command->beforeRoot()} : LastCommand{};
}

bool TimelineModel::settleCommand(quint64 token, const QJsonObject& document) {
    if (m_documentService) { return false; }
    if (token == 0) { return false; }
    const auto findLastCommand = [&]() -> const DocumentCommand* {
        const int count = m_undo->count();
        if (count <= 0) { return nullptr; }
        const auto* cmd = dynamic_cast<const DocumentCommand*>(m_undo->command(count - 1));
        return (cmd && cmd->token() == token) ? cmd : nullptr;
    };

    // Step 1: must be the last entry on the stack
    const DocumentCommand* command = findLastCommand();
    if (!command) { return false; }

    // Step 2: fromJson + validate
    Document parsedDoc;
    {
        const Measurement measurement(*this, "parse");
        parsedDoc = nt::app::parseAndNormalizeDocument(document);
        if (!nt::app::validate(parsedDoc).isEmpty()) { return false; }
    }

    bool current = m_undo->index() == m_undo->count();
    Root freshRoot;
    if (current) {
        const Root beforeRoot = m_root;
        const QJsonObject beforeRaw = documentObject();
        const QPointer<TimelineModel> owner(this);
        // Step 3: emit beforeCommand
        { const Measurement fanout(*this, "before_command_fanout"); emit beforeCommand(); }
        if (!owner) { return false; }
        // Step 4: reacquire the command by token as the last entry and recheck cursor (R12)
        command = findLastCommand();
        if (!command) { return false; }
        current = m_undo->index() == m_undo->count();
        if (current) {
            // Step 5: rebase if listener changed root during beforeCommand (D20)
            if (m_root != beforeRoot) {
                const QJsonObject rebased = nt::motion::rebaseDocumentDelta(documentObject(), beforeRaw, document);
                const Measurement measurement(*this, "parse");
                Document rebasedDoc = nt::app::parseAndNormalizeDocument(rebased);
                if (!nt::app::validate(rebasedDoc).isEmpty()) { return false; }
                freshRoot = std::make_shared<const Document>(std::move(rebasedDoc));
            } else {
                freshRoot = std::make_shared<const Document>(std::move(parsedDoc));
            }
        } else {
            // Listener undid during beforeCommand; settle redo state without rebasing onto the undone root.
            freshRoot = std::make_shared<const Document>(std::move(parsedDoc));
        }
    } else {
        freshRoot = std::make_shared<const Document>(std::move(parsedDoc));
    }

    // Step 6: reconcile with command's after root (preserves unchanged blobs/samples/clips)
    const Root settledRoot = nt::app::reconcile(command->afterRoot(), freshRoot);
    // Step 7: replace after root of the command (D10 const_cast)
    const_cast<DocumentCommand*>(command)->settle(settledRoot);
    // Step 8: if at undo cursor, install and emit commandSettled
    if (current && installRoot(settledRoot, false, false)) {
        emit commandSettled();
    }
    return true;
}

namespace {
QString deviceKey(const QString& track, const QString& device, const QString& param) {
    return track + QChar(0x1f) + device + QChar(0x1f) + param;
}
// json-boundary: the device values are a QML map built from an instrument object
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
    const auto attachValues = [&](const QString& trackId, const QString& device, const QJsonObject& values,
                                  std::vector<nt::DeviceParameter>& parameters) {
        auto& revision = m_deviceRevisions[trackId];
        // The model and audio plans share this lock-free input revision.
        if (!revision) { revision = std::make_shared<std::atomic<std::uint64_t>>(0); }
        for (auto it = values.begin(); it != values.end(); ++it) {
            const auto key = deviceKey(trackId, device, it.key()); deviceKeys.insert(key);
            auto& state = m_deviceOverrides[key];
            // Both the model and immutable plans retain the handoff until their last release.
            if (!state) { state = std::make_shared<nt::MixerOverride>(); }
            parameters.push_back({device.toStdString(), it.key().toStdString(), it.value().toDouble(), state, revision, state->volumeReturn.generation()});
        }
    };
    const auto ensureRevision = [&](const QString& trackId) {
        auto& revision = m_deviceRevisions[trackId];
        if (!revision) { revision = std::make_shared<std::atomic<std::uint64_t>>(0); }
    };
    ensureRevision({});
    if (next->document().master) {
        const auto& m = next->document().master->get();
        if (m.extras.value(u"instrument").isObject()) {
            attachValues({}, QStringLiteral("instrument"), deviceValues(m.extras.value(u"instrument").toObject(), true), next->masterDeviceParameters);
        }
        if (m.effects) {
            for (const auto& effect : *m.effects) {
                const auto obj = nt::audio::nodejson::effectJson(effect);
                attachValues({}, obj.value(u"id").toString(), deviceValues(obj, false), next->masterDeviceParameters);
            }
        } else {
            for (const auto& value : m.extras.value(u"effects").toArray()) {
                const auto obj = value.toObject();
                attachValues({}, obj.value(u"id").toString(), deviceValues(obj, false), next->masterDeviceParameters);
            }
        }
    } else if (next->document().extras.value(u"master").isObject()) {
        const auto m = next->document().extras.value(u"master").toObject();
        if (m.value(u"instrument").isObject()) {
            attachValues({}, QStringLiteral("instrument"), deviceValues(m.value(u"instrument").toObject(), true), next->masterDeviceParameters);
        }
        for (const auto& value : m.value(u"effects").toArray()) {
            const auto obj = value.toObject();
            attachValues({}, obj.value(u"id").toString(), deviceValues(obj, false), next->masterDeviceParameters);
        }
    }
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
        ensureRevision(id);
        const auto& node = track.node.get();
        if (node.instrument || node.extras.value(u"instrument").isObject()) {
            attachValues(id, QStringLiteral("instrument"), deviceValues(nt::audio::nodejson::instrumentJson(node), true), track.deviceParameters);
        }
        if (node.effects) {
            for (const auto& effect : *node.effects) {
                const auto obj = nt::audio::nodejson::effectJson(effect);
                attachValues(id, obj.value(u"id").toString(), deviceValues(obj, false), track.deviceParameters);
            }
        } else {
            for (const auto& value : node.extras.value(u"effects").toArray()) {
                const auto obj = value.toObject();
                attachValues(id, obj.value(u"id").toString(), deviceValues(obj, false), track.deviceParameters);
            }
        }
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
    return m_docIndex.trackClipIndices(trackId);
}

bool TimelineModel::trackClipIndexChanged(const QString& trackId) const {
    return m_docIndex.trackChanged(trackId) || m_runtimeChangedTracks.contains(trackId);
}

namespace {
QVariantMap effectClip(const TimelineClip& c, const TimelineModel& model) {
    const auto* track = model.findSchemaTrack(c.trackId);
    const QString mediaType = !c.has(TimelineClip::Field::MediaType)
        ? c.extras.value(u"mediaType").toString()
        : toJsonString(c.mediaType);
    return {{QStringLiteral("id"), c.id},
            {QStringLiteral("name"), c.name()},
            {QStringLiteral("trackId"), c.trackId},
            {QStringLiteral("mediaType"), mediaType},
            {QStringLiteral("locked"), (c.has(TimelineClip::Field::Locked) && c.locked) || (track && track->has(TimelineTrack::Field::Locked) && track->locked)}};
}
}  // namespace

QVariantMap TimelineModel::clipAt(const QString& trackId, double ms) const {
    const auto& indices = m_docIndex.trackClipIndices(trackId);
    const auto& ends = m_docIndex.trackMaxEnds(trackId);
    const auto first = std::upper_bound(ends.begin(), ends.end(), ms, [this](double value, double end) {
        ++m_clipQueryVisits;
        return value < end;
    });
    size_t found = m_root->clips.size();
    for (size_t pos = static_cast<size_t>(first - ends.begin()); pos < indices.size(); ++pos) {
        ++m_clipQueryVisits;
        const auto i = indices[pos];
        const auto& c = m_root->clips[i].get();
        if (c.startMs > ms) { break; }
        if (ms >= c.startMs && ms < c.startMs + c.durationMs) { found = std::min(found, i); }
    }
    if (found < m_root->clips.size()) { return effectClip(m_root->clips[found].get(), *this); }
    return {};
}

QVariantList TimelineModel::effectClips(const QStringList& ids) const {
    std::vector<size_t> selected;
    QSet<QString> seen;
    for (const auto& id : ids) {
        if (seen.contains(id)) { continue; }
        seen.insert(id);
        ++m_effectClipReads;
        if (const auto idx = m_docIndex.clipIndexOf(id)) { selected.push_back(*idx); }
    }
    std::sort(selected.begin(), selected.end());
    QVariantList result;
    result.reserve(static_cast<qsizetype>(selected.size()));
    for (const auto i : selected) { result.append(effectClip(m_root->clips[i].get(), *this)); }
    return result;
}
