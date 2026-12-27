#include "ClipInspectorController.h"
#include "Keyframes.h"
#include "scene/Animation.h"
#include <QJsonDocument>
#include <algorithm>

void ClipInspectorController::setTimeline(TimelineModel* model) {
    if (m_timeline == model) {
        return;
    }
    cancelGesture();
    if (m_timeline) {
        disconnect(m_timeline, nullptr, this, nullptr);
    }
    // The keyed connections belong to the previous model's notifiers.
    for (auto* connection : {&m_clipConnection, &m_trackConnection, &m_beforeCommand}) {
        disconnect(*connection);
        *connection = {};
    }
    m_connectedClipId.clear();
    m_connectedTrackId.clear();
    m_timeline = model;
    if (model) {
        connect(model, &TimelineModel::documentReplaced, this, [this] {
            m_ignoreCommit = m_gesturing;
            setGesturing(false);
            m_before = {};
            m_beforeRoot = {};
            m_preview = {};
            updatePlayhead(true);
        });
        connect(model, &QObject::destroyed, this, [this] {
            setGesturing(false);
            m_clip = {};
            m_locked = true;
            m_clipMapValid = false;
            emit changed();
            emit identityChanged();
            emit timingChanged();
            updatePlayhead(false);
        });
    }
    refresh(true);
    updatePlayhead(true);
}
void ClipInspectorController::keyChanged(const ChangeSet& changes) {
    auto fields = changes.clips.value(m_clipId);
    fields.remove("notes");
    fields.remove("controllers");
    if (!changes.fullReplacement && changes.clipChanged(m_clipId) && fields.isEmpty() &&
        !changes.trackChanged(m_clip.value("trackId").toString())) {
        // Notes and controller lanes are absent from every inspector property.
        // Keep the internal document current without invalidating scalar bindings.
        m_clip = selected();
        return;
    }
    static const QSet<QString> timing{QStringLiteral("startMs"), QStringLiteral("trackId")};
    if (!changes.fullReplacement && timing.contains(fields)) {
        // A move: no inspector property except startMs reads these fields.
        const auto next = selected();
        if (next.isEmpty() || computeLocked(next) != m_locked) {
            refresh();
            return;
        }
        // Keyframe times are relative to the clip, so the row caches stay valid.
        if (m_rowClip == m_clip) { m_rowClip = next; }
        m_clip = next;
        m_clipMapValid = false;
        updateConnections();
        emit timingChanged();
        updatePlayhead(false);
        return;
    }
    refresh();
}
void ClipInspectorController::updateConnections() {
    const bool listen = m_timeline && m_active && !m_clipId.isEmpty();
    const QString clipId = listen ? m_clipId : QString{};
    const QString trackId = listen ? m_clip.value("trackId").toString() : QString{};
    if (clipId != m_connectedClipId || (!clipId.isEmpty() && !m_clipConnection)) {
        disconnect(m_clipConnection);
        m_clipConnection = clipId.isEmpty() ? QMetaObject::Connection{}
            : connect(m_timeline->clipNotifier(clipId), &ChangeKeyNotifier::changed, this, &ClipInspectorController::keyChanged);
        m_connectedClipId = clipId;
    }
    if (trackId != m_connectedTrackId || (!trackId.isEmpty() && !m_trackConnection)) {
        disconnect(m_trackConnection);
        m_trackConnection = trackId.isEmpty() ? QMetaObject::Connection{}
            : connect(m_timeline->trackNotifier(trackId), &ChangeKeyNotifier::changed, this, &ClipInspectorController::keyChanged);
        m_connectedTrackId = trackId;
    }
    const bool guard = m_timeline && m_gesturing;
    if (guard && !m_beforeCommand) {
        m_beforeCommand = connect(m_timeline, &TimelineModel::beforeCommand, this, [this] {
            if (m_gesturing) { cancelGesture(); m_ignoreCommit = true; }
        });
    } else if (!guard && m_beforeCommand) {
        disconnect(m_beforeCommand);
        m_beforeCommand = {};
    }
}
void ClipInspectorController::setGesturing(bool gesturing) {
    m_gesturing = gesturing;
    updateConnections();
}
void ClipInspectorController::setActive(bool active) {
    if (active == m_active) {
        return;
    }
    m_active = active;
    updateConnections();
    emit activeChanged();
    if (active) {
        refresh();
    }
}
void ClipInspectorController::refresh(bool force) {
    const auto next = selected();
    const bool lockedNow = computeLocked(next);
    if (!force && next == m_clip && lockedNow == m_locked) {
        return;
    }
    const auto identityDiffer = [&] {
        if (force) { return true; }
        for (const QStringView key : {u"id", u"name", u"mediaType", u"workflowId", u"selectedOutputNodeId",
                                      u"scriptId", u"scriptLineId", u"bindingKind", u"currentAssetId", u"sourceClipId"}) {
            if (m_clip.value(key) != next.value(key)) { return true; }
        }
        return false;
    }();
    m_clip = next;
    m_locked = lockedNow;
    m_clipMapValid = false;
    updateConnections();
    emit changed();
    if (identityDiffer) {
        emit identityChanged();
    }
    // startMs notifies through timingChanged only.
    emit timingChanged();
    updatePlayhead(false);
}
void ClipInspectorController::updatePlayhead(bool forcePlayheadSignal) {
    const double next = playheadMs();
    const bool onClip = next >= 0;
    const bool changedMs = next != m_lastPlayheadMs;
    const bool changedOnClip = onClip != m_playheadOnClip;
    m_lastPlayheadMs = next;
    m_playheadOnClip = onClip;
    if (forcePlayheadSignal || changedMs) {
        emit playheadChanged();
    }
    if (changedOnClip) {
        emit playheadOnClipChanged();
    }
}
void ClipInspectorController::setClock(PlaybackClock* clock) {
    if (m_clock == clock) {
        return;
    }
    if (m_clock) {
        disconnect(m_clock, nullptr, this, nullptr);
    }
    m_clock = clock;
    if (clock) {
        connect(clock, &PlaybackClock::timeChanged, this, [this] { updatePlayhead(false); });
        connect(clock, &QObject::destroyed, this, [this] { updatePlayhead(true); });
    }
    updatePlayhead(true);
}
void ClipInspectorController::setClipId(const QString& id) {
    if (id == m_clipId) {
        return;
    }
    cancelGesture();
    m_clipId = id;
    refresh(true);
    updatePlayhead(true);
}
QJsonObject ClipInspectorController::selected() const {
    if (!m_timeline || m_clipId.isEmpty()) {
        return {};
    }
    // Without notes, controllers and versions, which no inspector property reads.
    return m_timeline->clipInspectorObject(m_clipId);
}
QVariantMap ClipInspectorController::clip() const {
    if (!m_clipMapValid) {
        // refresh() set m_clip from the model, so the shared map is the same clip.
        m_clipMap = m_timeline && !m_clip.isEmpty() ? m_timeline->clipInspectorMap(m_clipId) : QVariantMap{};
        m_clipMapValid = true;
    }
    return m_clipMap;
}
bool ClipInspectorController::computeLocked(const QJsonObject& c) const {
    if (c.isEmpty() || c["locked"].toBool() || !m_timeline) {
        return true;
    }
    const auto trackId = c["trackId"].toString().toStdString();
    for (const auto& track : m_timeline->timeline().tracks) {
        if (track.id == trackId) {
            return track.node.get().lockedOr();
        }
    }
    return false;
}
double ClipInspectorController::playheadMs() const {
    const auto c = selected();
    if (!m_clock || c.isEmpty()) {
        return -1;
    }
    const double relative = m_clock->currentTimeMs() - c["startMs"].toDouble();
    return relative < 0 || relative > c["durationMs"].toDouble() ? -1 : relative;
}
// QML reads this property again for each entry it touches, so the list is built once.
QVariantList ClipInspectorController::rows() const {
    static const QVariantList specs = nt::keyframes::rowSpecs().toVariantList();
    return specs;
}
namespace {
// The clip-relative time a row reads: the playhead held to the clip, as the web's does.
double heldMs(const QJsonObject& clip, double relative) {
    return std::clamp(relative, 0.0, std::max(0.0, clip["durationMs"].toDouble()));
}
QVariantMap liveState(const QJsonObject& c, const QString& row, double relative) {
    const double ms = heldMs(c, relative);
    const bool inside = relative >= 0 && relative <= c["durationMs"].toDouble();
    QVariantList values;
    for (int i = 0; i < nt::keyframes::inputCount(row); ++i) {
        values.append(nt::keyframes::inputValue(c, row, i, ms));
    }
    const auto ps = QJsonArray::fromStringList(nt::keyframes::properties(row));
    const auto helper = [](const QString& name, const QJsonArray& args) { return nt::keyframes::helper(name, args); };
    return {{"values", values},
            {"here", inside && helper("rowHasKeyframeAt", {c, row, ms}).toBool()},
            {"hasPrev", !helper("adjacentKeyframeMs", {c, ps, ms, -1}).isNull()},
            {"hasNext", !helper("adjacentKeyframeMs", {c, ps, ms, 1}).isNull()}};
}
}
QVariantMap ClipInspectorController::rowState(const QString& row) const {
    const auto c = selected();
    auto state = liveState(c, row, m_clock && !c.isEmpty() ? m_clock->currentTimeMs() - c["startMs"].toDouble() : -1);
    state.insert("keyframed", nt::keyframes::helper("isRowKeyframed", {c, row}).toBool());
    state.insert("times", nt::keyframes::times(c, nt::keyframes::properties(row)).toVariantList());
    return state;
}
QJsonObject ClipInspectorController::rowClip() const {
    const auto current = selected();
    if (current != m_rowClip) {
        m_rowClip = current;
        ++m_rowGeneration;
        m_playbackRows.clear();
        m_documentRows.clear();
        m_graphRows.clear();
    }
    return current;
}
QVariantMap ClipInspectorController::rowDocument(const QString& row) const {
    const auto clip = rowClip();
    auto found = m_documentRows.constFind(row);
    if (found == m_documentRows.cend()) {
        const auto c = nt::keyframes::withBypassRestored(clip);
        m_documentRows.insert(row, {{"keyframed", nt::keyframes::helper("isRowKeyframed", {c, row}).toBool()},
                                   {"blocked", nt::keyframes::rowDrivenElsewhere(c, row)},
                                   {"times", nt::keyframes::times(c, nt::keyframes::properties(row)).toVariantList()}});
    }
    return m_documentRows.value(row);
}
QVariantMap ClipInspectorController::rowLive(const QString& row) const {
    const auto clip = rowClip();
    auto& prepared = m_playbackRows[row];
    if (!prepared) {
        prepared = std::make_unique<nt::keyframes::RowPlayback>(nt::keyframes::withBypassRestored(clip), row);
        ++m_preparedRowCount;
    }
    return prepared->live(m_clock && !clip.isEmpty() ? m_clock->currentTimeMs() - clip.value("startMs").toDouble() : -1).toVariantMap();
}
QVariantMap ClipInspectorController::rowGraph(const QString& row, double fromMs, double toMs, int samples) const {
    return nt::keyframes::rowGraphSamples(nt::keyframes::withBypassRestored(selected()), row, fromMs, toMs, samples).toVariantMap();
}
QVariantMap ClipInspectorController::rowGraphKeys(const QString& row) const {
    const auto clip = rowClip();
    if (!m_graphRows.contains(row)) {
        ++m_graphBuildCount;
        m_graphRows.insert(row, nt::keyframes::rowGraphKeys(nt::keyframes::withBypassRestored(clip), row).toVariantMap());
    }
    return m_graphRows.value(row);
}
double ClipInspectorController::fieldValue(const QString& field) const {
    const auto t = nt::keyframes::transform(nt::keyframes::withBypassRestored(selected()));
    if (field == "anchorX" || field == "anchorY") {
        return t["anchor"].toObject()[field == "anchorX" ? "x" : "y"].toDouble(0.5);
    }
    return t[field].toDouble(field == "perspective" ? 1000 : 0);
}
QJsonObject ClipInspectorController::payload(const QVariantMap& value) const {
    auto result = QJsonObject::fromVariantMap(value);
    result.insert("clipId", m_clipId);
    if (!result.contains("atMs")) {
        const double ms = playheadMs();
        result.insert("atMs", ms < 0 ? QJsonValue(QJsonValue::Null) : QJsonValue(ms));
    }
    return result;
}
bool ClipInspectorController::write(const QVariantMap& value) {
    if (!m_timeline || locked()) {
        return false;
    }
    cancelGesture();
    const auto p = payload(value);
    if (const auto row = p["row"].toString(); !row.isEmpty()) { emit rowEdited(row); }
    return m_timeline->applyEdit("keyframes." + p["action"].toString(), p);
}
void ClipInspectorController::beginGesture() {
    m_ignoreCommit = false;
    cancelGesture();
    if (!m_timeline || locked()) {
        return;
    }
    setGesturing(true);
    m_generation = m_timeline->documentGeneration();
    m_beforeRoot = m_timeline->root();
    if (!m_timeline->documentServiceActive()) {
        m_before = m_timeline->clipsJson();
        m_preview = m_before;
    }
}
void ClipInspectorController::preview(const QVariantMap& value) {
    if (!m_gesturing || !m_timeline) {
        return;
    }
    if (m_timeline->documentServiceActive()) { return; }
    if (m_generation != m_timeline->documentGeneration() || m_preview != m_timeline->clipsJson()) {
        m_ignoreCommit = true;
        setGesturing(false);
        return;
    }
    if (locked()) {
        cancelGesture();
        return;
    }
    // The typed edit runs on the document from the gesture's start. Only a changed clip gets a new JSON row.
    const auto after = nt::keyframes::editTyped(m_beforeRoot, payload(value)).root;
    m_preview = m_before;
    if (after && after->clips.size() == static_cast<std::size_t>(m_before.size())) {
        for (std::size_t i = 0; i < after->clips.size(); ++i) {
            if (&after->clips[i].get() != &m_beforeRoot->clips[i].get()) {
                m_preview[static_cast<qsizetype>(i)] = after->clips[i]->toJson();
            }
        }
    }
    m_timeline->replaceClips(m_preview);
}
void ClipInspectorController::commit(const QVariantMap& value) {
    if (m_ignoreCommit) {
        m_ignoreCommit = false;
        return;
    }
    if (!m_gesturing) {
        write(value);
        return;
    }
    if (m_timeline && m_timeline->documentServiceActive()) {
        const auto before = m_beforeRoot;
        const auto request = payload(value);
        cancelGesture();
        if (locked() || !before) { return; }
        const auto after = nt::keyframes::editTyped(before, request).root;
        if (!after) { return; }
        auto wire = request;
        const auto name = QStringLiteral("keyframes.") + wire.take("action").toString();
        m_timeline->applyServiceGesture(QJsonArray{QJsonObject{{"name", name}, {"payload", wire}}},
                                       QStringLiteral("Inspector"), before, after, {});
        return;
    }
    preview(value);
    if (!m_gesturing || !m_timeline) {
        return;
    }
    setGesturing(false);
    m_timeline->commitEdit("Inspector", m_before, m_preview);
    m_before = {};
    m_beforeRoot = {};
    m_preview = {};
}
void ClipInspectorController::cancelGesture() {
    if (!m_gesturing) {
        return;
    }
    setGesturing(false);
    if (m_timeline && !m_timeline->documentServiceActive() && m_generation == m_timeline->documentGeneration() && m_preview == m_timeline->clipsJson()) {
        m_timeline->replaceClips(m_before);
    }
    m_before = {};
    m_beforeRoot = {};
    m_preview = {};
}
void ClipInspectorController::seek(double ms) {
    const auto c = selected();
    if (m_clock && !c.isEmpty()) {
        m_clock->seek(c["startMs"].toDouble() + std::clamp(ms, 0.0, std::max(0.0, c["durationMs"].toDouble())));
    }
}
void ClipInspectorController::step(const QString& row, int direction) {
    const auto c = selected();
    if (!m_clock || c.isEmpty()) {
        return;
    }
    const auto result =
        nt::keyframes::helper("adjacentKeyframeMs", {c, QJsonArray::fromStringList(nt::keyframes::properties(row)),
                                                     m_clock->currentTimeMs() - c["startMs"].toDouble(), direction});
    if (!result.isNull()) {
        seek(result.toDouble());
    }
}
QString ClipInspectorController::bezierEasing(double x1, double y1, double x2, double y2) const {
    return nt::keyframes::bezierEasing(x1, y1, x2, y2);
}
bool ClipInspectorController::groupEnabled(const QString& group) const {
    return !selected()["bypassedFixedEffects"].toObject().contains(group);
}
QVariantMap ClipInspectorController::effectParamSpec(const QString& type, const QString& key) const {
    return nt::keyframes::effectParamSpec(type, key).toVariantMap();
}
bool ClipInspectorController::validEasing(const QString& easing) const {
    return easing.isEmpty() || nt::scene::isKnownEasing(easing.toStdString());
}

QString ClipInspectorController::easingAt(const QString& row, double atMs) const {
    const auto ps = nt::keyframes::properties(row);
    if (ps.isEmpty()) {
        return {};
    }
    return nt::keyframes::helper("keyframeEasingAt", {selected(), ps.first(), atMs}).toString();
}

EffectControlRowState* ClipInspectorController::row(const QString& id) {
    if (m_timeline) { m_timeline->crossing("EffectControlRowState.lookup", [] { return QJsonValue{}; }); }
    if (!m_rows.contains(id)) {
        // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to this inspector
        m_rows.insert(id, new EffectControlRowState(this, id));
    }
    return m_rows.value(id);
}
EffectControlRowState::EffectControlRowState(ClipInspectorController* controller, QString id)
    : QObject(controller), m_controller(controller), m_id(std::move(id)) {
    connect(controller, &ClipInspectorController::changed, this, &EffectControlRowState::refreshDocument);
    connect(controller, &ClipInspectorController::playheadChanged, this, &EffectControlRowState::refreshPlayhead);
    refreshDocument();
}
// The authored times do not depend on the playhead. They are read again only when the
// clip itself changed, as for an inactive inspector that takes no change notifications.
void EffectControlRowState::refreshPlayhead() {
    refreshLive();
    if (m_controller->rowGeneration() != m_documentGeneration) { refreshDocument(); }
}
void EffectControlRowState::refreshDocument() {
    const auto doc = m_controller->rowDocument(m_id);
    m_documentGeneration = m_controller->rowGeneration();
    QList<double> times;
    const auto authored = doc.value("times").toList();
    for (const auto& time : authored) { times.append(time.toDouble()); }
    const bool keyframed = doc.value("keyframed").toBool();
    const bool blocked = doc.value("blocked").toBool();
    if (keyframed != m_keyframed || blocked != m_blocked || times != m_times) {
        m_keyframed = keyframed;
        m_blocked = blocked;
        m_times = std::move(times);
        emit documentChanged();
    }
    refreshLive();
}
void EffectControlRowState::refreshLive() {
    const auto live = m_controller->rowLive(m_id);
    QList<double> values;
    const auto inputs = live.value("values").toList();
    for (const auto& value : inputs) { values.append(value.toDouble()); }
    const bool here = live.value("here").toBool();
    const bool prev = live.value("hasPrev").toBool();
    const bool next = live.value("hasNext").toBool();
    if (values != m_values || here != m_here || prev != m_hasPrev || next != m_hasNext) {
        m_values = std::move(values);
        m_here = here;
        m_hasPrev = prev;
        m_hasNext = next;
        emit liveChanged();
    }
}

EffectControlRowDocument ClipInspectorController::animationTimes() const {
    QList<double> result;
    const auto times = nt::keyframes::times(selected());
    for (const auto& time : times) { result.append(time.toDouble()); }
    return {result};
}
