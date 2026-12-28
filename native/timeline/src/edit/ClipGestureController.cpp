#include "edit/ClipGestureController.h"
#include "model/DocumentFields.h"
#include "edit/StructureEdits.h"
#include "edit/TimingEdits.h"
#include "edit/TypedEdits.h"
#include "edit/clipboard/RawDocument.h"

#include "app/EditRegistry.h"
#include "app/SplitEditResolution.h"
#include "wiring/KeyActions.h"
#include "wiring/SnapProviders.h"
#include "wiring/SourceDurations.h"
#include <QJsonDocument>
#include <QJSValue>
#include "edit/Keymap.h"
#include "edit/MusicClipEdits.h"
#include "edit/MusicSectionEdits.h"
#include "edit/targeting/TargetingEdits.h"
#include "edit/trim/TrimMode.h"
#include "edit/groups/GroupOps.h"
#include "music/MusicRange.h"
#include "music/MusicSelection.h"
#include "ui/MediaVersion.h"
#include "preview/FfmpegSource.h"
#include "ui/TimelineWheel.h"

#include <QCoreApplication>
#include <QClipboard>
#include <QMimeData>
#include <QCursor>
#include <QGuiApplication>
#include <QStyleHints>
#include <QKeyEvent>
#include <QThreadPool>

#include <QJsonObject>
#include <QSet>
#include <QMouseEvent>
#include <QQuickWindow>

#include <algorithm>
#include <cmath>
#include <limits>
#include <memory>
#include <utility>

using namespace nt::edit;

namespace {
bool hasFiniteSource(const nt::schema::TimelineClip& clip);

// The typed track rows of the model's document, empty with no document. The
// copy shares the rows, so an edit during a loop does not free them.
nt::schema::Rows<nt::schema::TimelineTrack> documentTracks(const TimelineModel& model) {
    return model.root() ? model.root()->tracks : nt::schema::Rows<nt::schema::TimelineTrack>{};
}

const nt::schema::TimelineClip* findClipInRoot(const nt::schema::Root& root, const QString& id) {
    if (!root) { return nullptr; }
    for (const auto& box : root->clips) {
        if (box->id == id) { return &box.get(); }
    }
    return nullptr;
}

bool trackLockedInDoc(const nt::schema::Document& doc, const QString& trackId) {
    for (const auto& box : doc.tracks) {
        if (box->idOr() == trackId && box->lockedOr()) { return true; }
    }
    return false;
}

bool clipDirectlyEditable(const nt::schema::Document& doc, const nt::schema::TimelineClip& clip) {
    return !clip.lockedOr(false) && !trackLockedInDoc(doc, clip.trackIdOr());
}

IdSet targetedTrackIdsInDoc(const nt::schema::Document& doc, const nt::targeting::TargetingState& state) {
    IdSet result;
    for (const auto& box : doc.tracks) {
        const auto& t = box.get();
        if (!t.lockedOr() && !state.untargetedTrackIds.contains(t.idOr())) { result.insert(t.idOr()); }
    }
    return result;
}

const nt::schema::TimelineClip* findRollNeighbourInDoc(const nt::schema::Document& doc,
                                                       const nt::schema::TimelineClip& clip, const QString& edge) {
    const bool end = edge == u"end";
    const double cutMs = end ? clipEndMs(clip) : clip.startMsOr();
    for (const auto& box : doc.clips) {
        const auto& c = box.get();
        if (c.id != clip.id && c.trackIdOr() == clip.trackIdOr() &&
            std::abs((end ? c.startMsOr() : clipEndMs(c)) - cutMs) <= 1) {
            return &c;
        }
    }
    return nullptr;
}

std::optional<Gap> findGapInDoc(const nt::schema::Document& doc, const QString& trackId, double atMs) {
    double prevEnd = 0;
    double nextStart = std::numeric_limits<double>::infinity();
    for (const auto& box : doc.clips) {
        const auto& c = box.get();
        if (c.trackIdOr() != trackId) { continue; }
        const double start = c.startMsOr();
        const double end = clipEndMs(c);
        if (start <= atMs && end > atMs) { return std::nullopt; }
        if (end <= atMs) { prevEnd = std::max(prevEnd, end); }
        else { nextStart = std::min(nextStart, start); }
    }
    if (std::isinf(nextStart) || nextStart <= prevEnd) { return std::nullopt; }
    return Gap{prevEnd, nextStart};
}

QStringList trackSelectIdsInDoc(const nt::schema::Document& doc, double atMs, const QString& direction,
                                const QString& trackId) {
    QStringList out;
    for (const auto& box : doc.clips) {
        const auto& c = box.get();
        const bool side = direction == u"forward" ? clipEndMs(c) > atMs : c.startMsOr() < atMs;
        if (side && (trackId.isEmpty() || c.trackIdOr() == trackId)) { out.append(c.id); }
    }
    return out;
}

QStringList marqueeSelectionInDoc(const nt::schema::Document& doc,
                                  const std::vector<nt::edit::clipboard::TrackBounds>& rows, double startMs,
                                  double endMs, double top, double bottom, const QStringList& baseSelection) {
    QHash<QString, nt::edit::clipboard::TrackBounds> bounds;
    for (const auto& row : rows) { bounds.insert(row.trackId, row); }
    QStringList selected;
    IdSet seen;
    for (const auto& id : baseSelection) {
        if (seen.insert(id).second) { selected.append(id); }
    }
    for (const auto& box : doc.clips) {
        const auto& c = box.get();
        const auto lane = bounds.constFind(c.trackIdOr());
        if (lane == bounds.cend() || lane->top > bottom || lane->bottom < top) { continue; }
        if (clipEndMs(c) > startMs && c.startMsOr() < endMs && seen.insert(c.id).second) { selected.append(c.id); }
    }
    return selected;
}

std::optional<nt::music::MusicTempo> sequenceTempoOf(const nt::schema::Document& doc) {
    return nt::music::sequenceTempo(QJsonObject{{QStringLiteral("tempo"), nt::doc::tempoJson(doc)}});
}

// clipSnap.ts
constexpr double SNAP_THRESHOLD_PX = 8;
constexpr double TICK_INTERVAL_MS = 1000;
constexpr double FALLBACK_VIEWPORT_PX = 1200;
// Merge key of a held nudge key's commands.
constexpr int NUDGE_MERGE_ID = 1;
// Merge key of a held keyboard trim's commands.
constexpr int TRIM_KEY_MERGE_ID = 2;

struct WindowSnap {
    double startMs;
    double guideMs;  // -1: no snap
};

// clipSnap.ts snapClipWindow: try both edges, keep the closer hit.
WindowSnap snapClipWindow(double startMs, double durationMs, const std::vector<double>& candidates, double msPerPx) {
    const SnapResolution start = resolveSnap(startMs, candidates, SNAP_THRESHOLD_PX, msPerPx);
    const SnapResolution end = resolveSnap(startMs + durationMs, candidates, SNAP_THRESHOLD_PX, msPerPx);
    if (start.snapped && (!end.snapped || start.distanceMs <= end.distanceMs)) return {start.value, start.value};
    if (end.snapped) return {end.value - durationMs, end.value};
    return {startMs, -1};
}

constexpr auto SECTION_MIME = "application/x-nodetool-timeline-section";

double musicGridStepMs(const nt::schema::Document& doc, const QString& division, bool bar) {
    const auto tempo = nt::doc::tempoJson(doc).toObject();
    const double bpm = tempo.value("bpm").toDouble(120);
    if (!(bpm > 0) || !std::isfinite(bpm)) { return 0; }
    const auto signature = tempo.value("timeSignature").toObject();
    const double quarter = 60000 / bpm;
    const double beat = quarter * 4 / signature.value("beatUnit").toDouble(4);
    if (bar || division == u"bar") { return beat * signature.value("beatsPerBar").toDouble(4); }
    const auto parts = division.split('/');
    if (parts.size() == 2) {
        bool numeratorOk = false;
        bool denominatorOk = false;
        const double numerator = parts[0].toDouble(&numeratorOk);
        const double denominator = parts[1].toDouble(&denominatorOk);
        if (numeratorOk && denominatorOk && numerator > 0 && denominator > 0) { return quarter * 4 * numerator / denominator; }
    }
    return beat;
}

// The key under a shifted symbol on a US keyboard: a platform reports Shift+1
// as Qt::Key_Exclam and Shift+= as Qt::Key_Plus. Any other key is itself.
int unshiftedKey(int key) {
    static const QHash<int, int> keys{
        {Qt::Key_Exclam, Qt::Key_1},       {Qt::Key_At, Qt::Key_2},           {Qt::Key_NumberSign, Qt::Key_3},
        {Qt::Key_Dollar, Qt::Key_4},       {Qt::Key_Percent, Qt::Key_5},      {Qt::Key_AsciiCircum, Qt::Key_6},
        {Qt::Key_Ampersand, Qt::Key_7},    {Qt::Key_Asterisk, Qt::Key_8},     {Qt::Key_ParenLeft, Qt::Key_9},
        {Qt::Key_ParenRight, Qt::Key_0},   {Qt::Key_Underscore, Qt::Key_Minus}, {Qt::Key_Plus, Qt::Key_Equal},
        {Qt::Key_BraceLeft, Qt::Key_BracketLeft}, {Qt::Key_BraceRight, Qt::Key_BracketRight},
        {Qt::Key_Bar, Qt::Key_Backslash},  {Qt::Key_Colon, Qt::Key_Semicolon}, {Qt::Key_QuoteDbl, Qt::Key_Apostrophe},
        {Qt::Key_Less, Qt::Key_Comma},     {Qt::Key_Greater, Qt::Key_Period}, {Qt::Key_AsciiTilde, Qt::Key_QuoteLeft},
    };
    return keys.value(key, key);
}

// A Qt key event in the DOM terms the keymap reads (`e.key`, `e.code`).
KeyEventLike domKey(int key, const QString& text, int modifiers) {
    KeyEventLike e;
    // On macOS Qt reports Cmd as Control and Ctrl as Meta; the keymap treats
    // both as Ctrl.
    e.ctrlKey = (modifiers & Qt::MetaModifier) != 0;
    e.metaKey = (modifiers & Qt::ControlModifier) != 0;
    e.shiftKey = (modifiers & Qt::ShiftModifier) != 0;
    e.altKey = (modifiers & Qt::AltModifier) != 0;
    if (key >= Qt::Key_A && key <= Qt::Key_Z) {
        const QChar c(u'a' + (key - Qt::Key_A));
        e.key = e.shiftKey ? QString(c.toUpper()) : QString(c);
        e.code = QStringLiteral("Key") + QString(c.toUpper());
        return e;
    }
    // Ctrl turns a symbol's text into a control character or nothing.
    const QString printable = !text.isEmpty() && text.at(0).isPrint() ? text
        : key >= Qt::Key_Space && key <= Qt::Key_AsciiTilde ? QString(QChar(key)) : text;
    const int physical = unshiftedKey(key);
    if (physical >= Qt::Key_0 && physical <= Qt::Key_9) {
        e.key = printable;
        e.code = QStringLiteral("Digit") + QString(QChar(u'0' + (physical - Qt::Key_0)));
        return e;
    }
    switch (key) {
    case Qt::Key_Delete: e.key = QStringLiteral("Delete"); return e;
    case Qt::Key_Backspace: e.key = QStringLiteral("Backspace"); return e;
    case Qt::Key_Left: e.key = QStringLiteral("ArrowLeft"); return e;
    case Qt::Key_Right: e.key = QStringLiteral("ArrowRight"); return e;
    case Qt::Key_Up: e.key = QStringLiteral("ArrowUp"); return e;
    case Qt::Key_Down: e.key = QStringLiteral("ArrowDown"); return e;
    case Qt::Key_Escape: e.key = QStringLiteral("Escape"); return e;
    case Qt::Key_Home: e.key = QStringLiteral("Home"); return e;
    case Qt::Key_End: e.key = QStringLiteral("End"); return e;
    case Qt::Key_PageUp: e.key = QStringLiteral("PageUp"); return e;
    case Qt::Key_PageDown: e.key = QStringLiteral("PageDown"); return e;
    case Qt::Key_Space: e.key = QStringLiteral(" "); return e;
    default: break;
    }
    static const QHash<int, QString> symbolCodes{
        {Qt::Key_Comma, QStringLiteral("Comma")},          {Qt::Key_Period, QStringLiteral("Period")},
        {Qt::Key_Apostrophe, QStringLiteral("Quote")},     {Qt::Key_BracketLeft, QStringLiteral("BracketLeft")},
        {Qt::Key_BracketRight, QStringLiteral("BracketRight")}, {Qt::Key_Semicolon, QStringLiteral("Semicolon")},
        {Qt::Key_Backslash, QStringLiteral("Backslash")}, {Qt::Key_Equal, QStringLiteral("Equal")},
        {Qt::Key_Minus, QStringLiteral("Minus")},          {Qt::Key_QuoteLeft, QStringLiteral("Backquote")},
    };
    e.code = symbolCodes.value(physical);
    e.key = printable;
    return e;
}

bool presetBindsAction(const QString& preset, const QString& action) {
    return !nt::edit::actionBindingKeys(preset, action).empty();
}

// A registered default key gives way to the preset's own use of that key.
bool presetBindsSequence(const QString& preset, const QKeySequence& sequence) {
    if (sequence.isEmpty()) return false;
    const QKeyCombination combination = sequence[0];
    const int mods = combination.keyboardModifiers().toInt();
    return !resolveTimelineAction(domKey(int(combination.key()), {}, mods), preset).isEmpty();
}

}  // namespace

ClipGestureController::ClipGestureController(QQuickItem* parent)
    : QQuickItem(parent), m_trimMode(new TrimMode(*this)), m_musicSelection(new MusicSelection(this)) {
    setAcceptedMouseButtons(Qt::LeftButton);
    connect(QGuiApplication::clipboard(), &QClipboard::dataChanged, this, &ClipGestureController::selectionChanged);
    connect(this, &QQuickItem::windowChanged, this, &ClipGestureController::watchWindow);
    watchWindow(window());
    connect(this, &ClipGestureController::optionsChanged, this, [this]() {
        m_hoverPlanId.clear();
        clearToolHover();
    });
    m_autoScrollTimer.setSingleShot(true);
    m_autoScrollTimer.setInterval(16);
    connect(&m_autoScrollTimer, &QTimer::timeout, this, [this]() {
        if (!m_gesture.kind.isEmpty() && m_gesture.dragging) { polish(); }
    });
}

ClipGestureController::~ClipGestureController() {
    const auto observers=m_clipObservers.values();
    for (auto* observer : observers) { observer->setGestures(nullptr); }
    // QQuickItem's destructor emits windowChanged after our members are gone.
    disconnect(this, &QQuickItem::windowChanged, this, &ClipGestureController::watchWindow);
    watchWindow(nullptr);
}

void ClipGestureController::watchWindow(QQuickWindow* window) {
    if (m_eventWindow) { m_eventWindow->removeEventFilter(this); }
    m_eventWindow = window;
    if (window) { window->installEventFilter(this); }
}
bool ClipGestureController::eventFilter(QObject*, QEvent* event) {
    if (event->type() != QEvent::KeyPress && event->type() != QEvent::KeyRelease) { return false; }
    const auto* key = static_cast<QKeyEvent*>(event);
    if (key->isAutoRepeat()) { return false; }
    const bool pressed = event->type() == QEvent::KeyPress;
    if (!m_toolPreview.isEmpty()) {
        auto modifiers = key->modifiers();
        const auto flag = key->key() == Qt::Key_Control ? Qt::ControlModifier : key->key() == Qt::Key_Meta ? Qt::MetaModifier :
                          key->key() == Qt::Key_Shift ? Qt::ShiftModifier : key->key() == Qt::Key_Alt ? Qt::AltModifier : Qt::NoModifier;
        if (flag != Qt::NoModifier) {
            modifiers.setFlag(flag, pressed);
            updateToolHover(m_toolPreview.value("clipId").toString(), m_hoverPart, m_hoverScene.x(), m_hoverScene.y(), int(modifiers));
        }
    }
    if (!m_gesture.kind.isEmpty()) {
        if (key->key() == Qt::Key_Alt) {
            m_gesture.alt = pressed;
            if (m_gesture.dragging) {
                if (m_gesture.kind == u"move") { applyMove(); }
                else if (m_gesture.kind == u"trim") { applyTrim(); }
            }
        }
        if (key->key() == Qt::Key_Escape && pressed) {
            cancelGesture();
            return true;
        }
    }
    return false;
}
QString ClipGestureController::snapGuideLabel() const {
    return m_snapGuideMs < 0 ? QString() : m_gesture.candidates.labels.value(m_snapGuideMs, tr("Grid"));
}

void ClipGestureController::setTimeline(TimelineModel* m) {
    if (m == m_timeline) return;
    setSectionRange({});
    m_hoverPlanId.clear();
    clearToolHover();
    if (m_timeline) disconnect(m_timeline, nullptr, this, nullptr);
    m_servicePreview = false;
    clearLive();
    m_timeline = m;
    if (m_timeline) {
        // A new document ends a gesture on the old one, with no write.
        connect(m_timeline, &TimelineModel::documentReplaced, this, [this]() {
            dropGesture();
            if (m_sectionRange.value("timelineId").toString().toStdString() != m_timeline->timeline().id) { setSectionRange({}); }
            m_observedEnds.clear();
            // A new document probes its files again: one replaced in place
            // has a new length. Results still in flight are dropped.
            m_sourceMs.clear();
            m_probing.clear();
            ++m_probeGeneration;
        });
        connect(m_timeline, &TimelineModel::documentServiceChanged, this, [this] {
            if (m_servicePreview && !m_timeline->documentServicePending() &&
                !m_timeline->documentServiceEditsRetained()) {
                m_servicePreview = false;
                clearLive();
            }
        });
        // A clip the document lost leaves the selection.
        connect(m_timeline, &TimelineModel::changed, this, [this](const ChangeSet& changes) {
            if (!(changes.fullReplacement || !changes.clips.isEmpty() || !changes.tracks.isEmpty())) { return; }
            probeSources(false);
            m_hoverPlanId.clear();
            clearToolHover();
            if (m_selection.isEmpty()) return;
            QStringList live;
            for (const QString& id : m_selection) {
                if (m_timeline->findClip(id)) live.append(id);
            }
            if (live != m_selection) setSelection(live);
        });
    }
    probeSources(true);
    emit changed();
}
void ClipGestureController::setViewState(TimelineViewState* v) {
    if (m_view == v) { return; }
    if (m_view) { disconnect(m_view, nullptr, this, nullptr); }
    m_view = v;
    if (m_view) {
        connect(m_view, &TimelineViewState::rangeChanged, this, &ClipGestureController::syncPlaybackRange);
    }
    syncPlaybackRange();
    emit changed();
}
void ClipGestureController::setRows(TrackWindowModel* r) {
    m_rows = r;
    emit changed();
}
void ClipGestureController::setClock(PlaybackClock* c) {
    m_clock = c;
    syncPlaybackRange();
    emit changed();
}
void ClipGestureController::syncPlaybackRange() {
    if (!m_clock || !m_view) { return; }
    m_clock->clearRange();
    m_clock->setRangeIn(m_view->rangeInMs());
    m_clock->setRangeOut(m_view->rangeOutMs());
}
void ClipGestureController::setLanesViewport(QQuickItem* v) {
    m_viewport = v;
    emit changed();
}
void ClipGestureController::writeSelection(const QStringList& ids) {
    const QSet<QString> next(ids.begin(),ids.end());
    const auto affected=(m_selectionSet-next) | (next-m_selectionSet);
    m_selection=ids;
    m_selectionSet=next;
    for (const auto& id : affected) {
        for (auto* observer : m_clipObservers.values(id)) { observer->refreshSelection(); }
    }
}

void ClipGestureController::clearClipSelection() {
    if (m_selection.isEmpty() && m_selectedGap.isEmpty() && m_selectedEdit.isEmpty()) return;
    writeSelection({});
    m_selectedGap.clear();
    m_selectedEdit.clear();
    emit selectionChanged();
}
void ClipGestureController::setSelection(const QStringList& ids) {
    // Selecting clips ends trim mode. An empty list can be the clean-up after an edit.
    if (!ids.isEmpty()) m_trimMode->leave();
    if (ids == m_selection && m_selectedGap.isEmpty() && m_selectedEdit.isEmpty()) return;
    m_selectedGap.clear();
    m_selectedEdit.clear();
    writeSelection(ids);
    emit selectionChanged();
}
void ClipGestureController::setRippleMode(bool on) {
    if (on == m_rippleMode) return;
    m_rippleMode = on;
    emit optionsChanged();
}
void ClipGestureController::setSnapEnabled(bool on) {
    if (on == m_snapEnabled) return;
    m_snapEnabled = on;
    emit optionsChanged();
}
void ClipGestureController::setKeyframeRow(const QString& row) {
    if (row == m_keyframeRow) return;
    m_keyframeRow = row;
    emit optionsChanged();
}
void ClipGestureController::setKeyframeRowOnly(bool only) {
    if (only == m_keyframeRowOnly) return;
    m_keyframeRowOnly = only;
    emit optionsChanged();
}
void ClipGestureController::setLinkedSelection(bool on) {
    if (on == m_linked) return;
    m_linked = on;
    emit optionsChanged();
}
void ClipGestureController::setDropMode(const QString& mode) {
    if (mode == m_dropMode) return;
    m_dropMode = mode;
    emit optionsChanged();
}
void ClipGestureController::setActiveTool(const QString& tool) {
    if (tool == m_tool) return;
    m_tool = tool;
    emit optionsChanged();
}
void ClipGestureController::setKeyboardPreset(const QString& preset) {
    if (preset == m_preset) return;
    m_preset = preset;
    emit optionsChanged();
}

void ClipGestureController::setKeymapContext(const QString& context) {
    if (context == m_keymapContext) return;
    m_keymapContext = context;
    emit optionsChanged();
}

QString ClipGestureController::keymap() const { return nt::edit::keymapName(m_preset, m_keymapContext); }

QString ClipGestureController::trimModeFor(const QString& tool, bool rollModifier, bool rippleMode) {
    if (tool == u"rateStretch") return QStringLiteral("stretch");
    if (tool == u"roll" || rollModifier) return QStringLiteral("roll");
    if (tool == u"ripple" || rippleMode) return QStringLiteral("ripple");
    return QStringLiteral("trim");
}

EditDoc ClipGestureController::editDoc() const {
    EditDoc doc;
    if (!m_timeline) return doc;
    for (const QJsonValue& v : m_timeline->clipsJson()) doc.clips.push_back(v.toObject());
    // The snapshot's id index, converted once while the ids stay the same.
    const auto& typed = m_timeline->timeline();
    doc.bpm = nt::doc::tempoBpm(typed.document());
    doc.gridOffsetMs = nt::doc::tempoOffsetMs(typed.document());
    if (m_editIndexSource.lock() != typed.clipIndex || !m_editIndex) {
        auto index = std::make_shared<QHash<QString, int>>();
        index->reserve(static_cast<int>(typed.clips.size()));
        for (size_t i = 0; i < typed.clips.size(); ++i) index->insert(QString::fromStdString(typed.clips[i].id), static_cast<int>(i));
        m_editIndex = std::move(index);
        m_editIndexSource = typed.clipIndex;
    }
    doc.idIndex = m_editIndex;
    for (const auto& box : typed.document().tracks) {
        const auto& t = box.get();
        doc.tracks.push_back({t.idOr(), t.typeOr(), t.lockedOr()});
    }
    if (const auto& mediaTracks = typed.document().mediaTracks()) {
        for (const auto& mediaTrack : *mediaTracks) {
            const QString owner = mediaTrack.clipIdOr();
            if (!owner.isEmpty()) doc.clipsWithMediaTracks.insert(owner);
        }
    }
    return doc;
}

QJsonObject ClipGestureController::editPayload(QJsonObject payload, std::optional<double> maxSourceDurationMs) const {
    payload.insert("linked", m_linked);
    const auto targeting = targetingPayload();
    for (auto it = targeting.begin(); it != targeting.end(); ++it) { payload.insert(it.key(), it.value()); }
    if (maxSourceDurationMs) { payload.insert("maxSourceDurationMs", *maxSourceDurationMs); }
    return payload;
}

nt::schema::Root ClipGestureController::resolveDragEdit(const QString& name, const QJsonObject& payload,
                                                       std::optional<double> maxSourceDurationMs,
                                                       const nt::schema::Root& baseRoot) {
    if (m_timeline->documentServiceActive()) {
        m_gesture.serviceEdit = name;
        m_gesture.servicePayload = editPayload(payload, maxSourceDurationMs);
        return resolveEditRoot(name, payload, maxSourceDurationMs, m_gesture.rootBefore);
    }
    return resolveEditRoot(name, payload, maxSourceDurationMs, baseRoot);
}

nt::schema::Root ClipGestureController::resolveEditRoot(const QString& name, QJsonObject payload,
                                                        std::optional<double> maxSourceDurationMs,
                                                        const nt::schema::Root& baseRoot) const {
    if (!m_timeline || (!baseRoot && !m_timeline->root())) { return {}; }
    const auto& before = baseRoot ? baseRoot : m_timeline->root();
    payload = editPayload(std::move(payload), maxSourceDurationMs);
    if (name == u"splitClipAtTime" || name == u"splitSelectedAtPlayhead") {
        return nt::app::resolveSplitEdit(name, before, payload);
    }
    if (const auto edit = nt::app::findEdit(name)) {
        const auto after = edit(before, payload).root;
        return after ? after : before;
    }
    if (const auto after = nt::edit::timing::builtinEdit(name, before, payload).root) { return after; }
    namespace st = nt::edit::structural;
    const DocIndex index(before);
    const auto work = st::workOf(before);
    const auto owners = st::mediaOwnerIds(*before);
    const auto selected = selectionIds(payload);
    const IdSet selectedSet(selected.begin(), selected.end());
    st::Work out = work;
    if (name == u"deleteSelected" || name == u"rippleDeleteSelected") {
        const IdSet editable = index.editableTargets(st::withoutGroups(index, selectedSet), true, true);
        if (editable.empty()) { return before; }
        if (name == u"deleteSelected") {
            out = st::removeClipsLinkAware(work, editable);
        } else {
            std::vector<const st::Clip*> removed;
            for (std::size_t i = 0; i < index.clipCount(); ++i) {
                if (editable.count(index.clipAt(i).id)) { removed.push_back(&index.clipAt(i)); }
            }
            RippleOptions options;
            options.lockedTrackIds = index.lockedTrackIds();
            options.lockedClipIds = index.lockedTargetIds();
            out = st::rippleDelete(before, removed, st::removeClipsLinkAware(work, editable), options);
        }
    } else if (name == u"resolveDropAction") {
        if (payload.value(u"mode").toString() == u"overlap") { return before; }
        const IdSet locked = index.lockedTargetIds();
        IdSet moved;
        for (const auto& id : selectedSet) {
            if (!locked.count(id)) { moved.insert(id); }
        }
        if (moved.empty()) { return before; }
        RippleOptions options;
        options.lockedTrackIds = index.lockedTrackIds();
        options.lockedClipIds = locked;
        options.bpm = st::tempoBpm(*before);
        out = st::resolveDrop(before, work, moved, payload.value(u"mode").toString(), options);
        if (!owners.empty()) {
            IdSet kept;
            for (const auto& box : out) { kept.insert(box->id); }
            for (const auto& box : work) {
                if (owners.count(box->id) && !kept.count(box->id)) { return before; }
            }
        }
    }
    const auto after = st::rootOf(before, out);
    return after ? after : before;
}

void ClipGestureController::setRoot(const nt::schema::Root& next) {
    if (!m_timeline || !next) { return; }
    if (m_timeline->replaceRoot(next, false)) {
        ++m_liveUpdates;
        emit gestureChanged();
    }
}

namespace {
bool isKeyframedEmphasis(const nt::schema::ClipAnimation& a) {
    return a.presetOr() == u"custom" && a.has(nt::schema::ClipAnimation::Field::Role) &&
           a.role == nt::schema::ClipAnimationRole::Emphasis && a.delayMsOr(0.0) == 0.0 &&
           a.params && a.params->toObject().value(u"keyframed").toBool(false) &&
           a.custom && a.custom->get().timeBase != nt::schema::CustomClipAnimationTimeBase::Source;
}

bool curvesKeepInstants(const nt::schema::List<nt::schema::AnimationPropertyCurve>& oldCurves, double oldDur,
                        const nt::schema::List<nt::schema::AnimationPropertyCurve>& newCurves, double newDur) {
    if (oldCurves.size() != newCurves.size()) { return false; }
    for (std::size_t i = 0; i < oldCurves.size(); ++i) {
        const auto& a = oldCurves[i];
        const auto& b = newCurves[i];
        if (a.property != b.property || a.extras != b.extras || a.keyframes.size() != b.keyframes.size()) { return false; }
        for (std::size_t k = 0; k < a.keyframes.size(); ++k) {
            const auto& ka = a.keyframes[k];
            const auto& kb = b.keyframes[k];
            if (ka.value != kb.value || ka.easing != kb.easing || ka.extras != kb.extras) { return false; }
            if (std::abs(ka.tOr() * oldDur - kb.tOr() * newDur) > 1e-6) { return false; }
        }
    }
    return true;
}

bool animationsAffectedAt(const nt::schema::TimelineClip& d, const nt::schema::TimelineClip& c, double t) {
    const double oldDur = d.durationMsOr();
    const double newDur = c.durationMsOr();
    if (d.paramCurves != c.paramCurves) {
        if (!d.paramCurves || !c.paramCurves || !curvesKeepInstants(*d.paramCurves, oldDur, *c.paramCurves, newDur)) {
            return true;
        }
    }
    if (!d.animations && !c.animations) { return false; }
    if (!d.animations || !c.animations || d.animations->size() != c.animations->size()) { return true; }
    const double minEnd = std::min(clipEndMs(d), clipEndMs(c));
    for (std::size_t i = 0; i < d.animations->size(); ++i) {
        const auto& da = (*d.animations)[i];
        const auto& ca = (*c.animations)[i];
        if (da == ca) {
            if (oldDur == newDur) { continue; }
            if (!da.has(nt::schema::ClipAnimation::Field::Role)) { return true; }
            if (da.role == nt::schema::ClipAnimationRole::In) { continue; }
            if (da.role == nt::schema::ClipAnimationRole::Out) {
                if (t >= minEnd - da.durationMsOr() - da.delayMsOr(0.0)) { return true; }
                continue;
            }
            if (!isKeyframedEmphasis(da)) { return true; }
            continue;
        }
        if (!isKeyframedEmphasis(da) || !isKeyframedEmphasis(ca)) { return true; }
        if (da.id != ca.id || da.enabled != ca.enabled || da.params != ca.params || da.extras != ca.extras) { return true; }
        if (da.custom->get().extras != ca.custom->get().extras) { return true; }
        if (!curvesKeepInstants(da.custom->get().curves, oldDur, ca.custom->get().curves, newDur)) { return true; }
    }
    return false;
}

bool previewAffectedAt(const nt::schema::TimelineClip& d, const nt::schema::TimelineClip& c, double t) {
    const auto covers = [t](double start, double duration) { return start <= t && t < start + duration; };
    const bool oldCovers = covers(d.startMsOr(), d.durationMsOr());
    const bool newCovers = covers(c.startMsOr(), c.durationMsOr());
    if (!oldCovers && !newCovers) { return false; }
    if (oldCovers != newCovers) { return true; }
    // Both old and new clips cover the playhead. Only a change that can alter
    // the picture or sound at `t` needs a transient preview root.
    if (d.startMsOr() != c.startMsOr()) { return true; }
    if (clipInPointMs(d) != clipInPointMs(c)) { return true; }
    if (sourceRate(d) != sourceRate(c) || hasTimeRemap(d) != hasTimeRemap(c)) { return true; }
    if (d.loopLengthMsOr() != c.loopLengthMsOr()) { return true; }
    if (d.fadeInMsOr() != c.fadeInMsOr() || d.fadeOutMsOr() != c.fadeOutMsOr()) { return true; }
    if (c.fadeOutMsOr() > 0 && t >= std::min(clipEndMs(d), clipEndMs(c)) - c.fadeOutMsOr()) { return true; }
    if (isGroupClip(d) || isGroupClip(c)) { return true; }
    if (d.transitionIn().has_value() != c.transitionIn().has_value()) { return true; }
    if (d.transitionIn() && c.transitionIn() && &d.transitionIn()->get() != &c.transitionIn()->get()) { return true; }
    if (d.effects != c.effects) { return true; }
    if (animationsAffectedAt(d, c, t)) { return true; }
    if (d.extras != c.extras) { return true; }
    return false;
}
}  // namespace

void ClipGestureController::setLiveRoot(const nt::schema::Root& next) {
    if (!m_timeline || !next) { return; }
    // A move or trim step changes the lane drawing and, when a changed clip
    // alters the playhead frame, the program preview. The lanes show it from
    // the live list, against the root they last heard of (`m_liveBaseRoot`).
    // The preview gets a transient root that only it hears (replaceRoot(..., true)).
    // The other listeners hear the gesture once, when it ends. Clips that
    // change lanes, appear or disappear need the full document change.
    if (m_timeline->documentServiceActive()) {
        QHash<QString, LiveClip> live;
        const DocIndex base(m_gesture.rootBefore);
        for (const auto& box : next->clips) {
            if (&box.get() == base.clip(box->id)) { continue; }
            live.insert(box->id, {box->startMsOr(), box->durationMsOr(), clipInPointMs(box.get()),
                                  clipOutPointMs(box.get()), box->trackIdOr()});
        }
        m_liveRoot = next;
        m_live = std::move(live);
        ++m_liveUpdates;
        emit liveChanged();
        return;
    }
    const auto& current = m_timeline->root();
    if (!m_liveBaseRoot) { m_liveBaseRoot = current; }
    const auto& base = m_liveBaseRoot->clips;
    const auto& doc = current->clips;
    const auto& clips = next->clips;
    bool full = clips.size() != base.size() || clips.size() != doc.size();
    const double t = playheadMs();
    QHash<QString, LiveClip> live;
    std::vector<std::size_t> previewIndices;
    for (std::size_t i = 0; !full && i < clips.size(); ++i) {
        const auto& c = clips[i].get();
        if (&clips[i].get() != &doc[i].get()) {
            const auto& d = doc[i].get();
            if (previewAffectedAt(d, c, t)) {
                previewIndices.push_back(i);
            }
        }
        if (&clips[i].get() == &base[i].get()) { continue; }
        const auto& b = base[i].get();
        full = c.id != b.id || c.trackIdOr() != b.trackIdOr();
        live.insert(c.id, LiveClip{c.startMsOr(), c.durationMsOr(), clipInPointMs(c), clipOutPointMs(c), c.trackIdOr()});
    }
    if (full) {
        clearLive();
        setRoot(next);
        m_timeline->settleTransient();
        return;
    }
    if (!previewIndices.empty()) {
        nt::schema::Document previewDoc = *current;
        for (const std::size_t idx : previewIndices) {
            previewDoc.clips = previewDoc.clips.set(idx, clips[idx]);
        }
        previewDoc.setOmitted(nt::schema::Document::Field::Clips, false);
        m_timeline->replaceRoot(std::make_shared<const nt::schema::Document>(std::move(previewDoc)), true);
    }
    if (live.isEmpty() && m_live.isEmpty()) { return; }
    m_liveRoot = live.isEmpty() ? nt::schema::Root{} : next;
    m_live = std::move(live);
    ++m_liveUpdates;
    emit liveChanged();
}

void ClipGestureController::flushLive() {
    const nt::schema::Root next = std::move(m_liveRoot);
    clearLive();
    if (next) { setRoot(next); }
    if (m_timeline) { m_timeline->settleTransient(); }
}

void ClipGestureController::clearLive() {
    m_liveBaseRoot.reset();
    if (m_live.isEmpty() && !m_liveRoot) { return; }
    m_live.clear();
    m_liveRoot.reset();
    emit liveChanged();
}

double ClipGestureController::liveStartMs(const QString& clipId) const {
    const auto it = m_live.constFind(clipId);
    return it == m_live.constEnd() ? -1 : it->startMs;
}

double ClipGestureController::liveDurationMs(const QString& clipId) const {
    const auto it = m_live.constFind(clipId);
    return it == m_live.constEnd() ? -1 : it->durationMs;
}

double ClipGestureController::liveInPointMs(const QString& clipId) const {
    const auto it = m_live.constFind(clipId);
    return it == m_live.constEnd() ? -1 : it->inPointMs;
}

double ClipGestureController::liveSourceOutMs(const QString& clipId) const {
    const auto it = m_live.constFind(clipId);
    return it == m_live.constEnd() ? -1 : it->sourceOutMs;
}

bool ClipGestureController::liveClipFor(const QString& clipId, double& startMs, double& durationMs) const {
    const auto it = m_live.constFind(clipId);
    if (it == m_live.constEnd()) { return false; }
    startMs = it->startMs;
    durationMs = it->durationMs;
    return true;
}

bool ClipGestureController::liveAffectsTrackOtherThan(const QString& trackId, const QSet<QString>& excluded) const {
    for (auto it = m_live.cbegin(); it != m_live.cend(); ++it) {
        if (it->trackId == trackId && !excluded.contains(it.key())) { return true; }
    }
    return false;
}

double ClipGestureController::playheadMs() const {
    return m_clock ? m_clock->time() : 0.0;
}

void ClipGestureController::setSnapGuide(double ms) {
    if (ms == m_snapGuideMs) return;
    m_snapGuideMs = ms;
    emit snapGuideChanged();
}

ClipGestureController::SnapCandidates ClipGestureController::collectSnapCandidates(const IdSet& excludeClipIds) const {
    // clipSnap.ts collectSnapCandidates: the excluded clips with their link
    // groups (groups are not modelled natively), the playhead, the 1 s ticks.
    if (!m_snapEnabled) { return {}; }
    const auto root = m_timeline ? m_timeline->root() : nt::schema::Root{};
    IdSet exclude = excludeClipIds;
    if (root) {
        IdSet links;
        for (const auto& box : root->clips) {
            const auto& c = box.get();
            const QString link = clipLinkId(c);
            if (exclude.count(c.id) && !link.isEmpty()) { links.insert(link); }
        }
        for (const auto& box : root->clips) {
            const auto& c = box.get();
            const QString link = clipLinkId(c);
            if (!link.isEmpty() && links.count(link)) { exclude.insert(c.id); }
        }
    }
    std::vector<double> candidates;
    candidates.push_back(playheadMs());
    const double maxTimeMs = (m_timeline ? m_timeline->durationMs() : 0.0) + TICK_INTERVAL_MS;
    for (long long i = 0;; ++i) {
        const double t = static_cast<double>(i) * TICK_INTERVAL_MS;
        if (t > maxTimeMs) { break; }
        candidates.push_back(t);
    }
    if (root) {
        for (const auto& box : root->clips) {
            const auto& c = box.get();
            if (exclude.count(c.id)) { continue; }
            candidates.push_back(c.startMsOr());
            candidates.push_back(clipEndMs(c));
        }
    }
    nt::wiring::SnapRequest request;
    request.root = root;
    request.msPerPx = m_view ? m_view->msPerPx() : 10;
    request.fromMs = m_view ? m_view->scrollLeftPx() * request.msPerPx : 0;
    const double widthPx = m_view && m_view->viewportWidthPx() > 0
        ? m_view->viewportWidthPx() : FALLBACK_VIEWPORT_PX;
    request.toMs = request.fromMs + widthPx * request.msPerPx;
    request.gridDivision = m_view ? m_view->gridDivision() : QStringLiteral("beat");
    request.rulerMode = m_view ? m_view->rulerMode() : QStringLiteral("time");
    request.excludedClipIds = QStringList(exclude.begin(), exclude.end());
    const auto extra = nt::wiring::extraSnapCandidates(request);
    candidates.insert(candidates.end(), extra.begin(), extra.end());
    std::ranges::sort(candidates);
    candidates.erase(std::unique(candidates.begin(), candidates.end()), candidates.end());
    QHash<double, QString> labels;
    if (root) {
        for (const auto& box : root->clips) {
            const auto& c = box.get();
            if (exclude.count(c.id) || isGroupClip(c)) { continue; }
            const auto name = c.nameOr(tr("Clip"));
            labels.insert(c.startMsOr(), tr("Clip start: %1").arg(name));
            labels.insert(clipEndMs(c), tr("Clip end: %1").arg(name));
        }
        for (const auto& marker : root->markers) {
            labels.insert(marker.timeMsOr(), tr("Marker: %1").arg(marker.labelOr()));
        }
    }
    labels.insert(playheadMs(), tr("Playhead"));
    return {std::move(candidates), std::move(labels)};
}

QString ClipGestureController::trackUnderPointer(double sceneX, double sceneY) const {
    if (!m_viewport || !m_rows || !m_rows->tracks() || !m_view) return {};
    const QPointF local = m_viewport->mapFromScene(QPointF(sceneX, sceneY));
    if (local.y() < 0 || local.y() >= m_viewport->height()) return {};
    const double contentY = local.y() + m_view->scrollTopPx();
    const auto& tops = m_rows->rowTops();
    const auto& heights = m_rows->rowHeights();
    for (size_t i = 0; i < tops.size(); ++i) {
        if (contentY >= tops[i] && contentY < tops[i] + heights[i]) {
            const auto* tracks = m_rows->tracks();
            return tracks->data(tracks->index(static_cast<int>(i)), TrackListModel::TrackIdRole).toString();
        }
    }
    return {};
}

double ClipGestureController::laneMsAt(double sceneX) const {
    if (!m_viewport || !m_view) return 0;
    const double x = m_viewport->mapFromScene(QPointF(sceneX, 0)).x() + m_view->scrollLeftPx();
    return x * m_view->msPerPx();
}

void ClipGestureController::publishToolPreview(const QVariantMap& preview) {
    if (m_toolPreview==preview) { return; }
    const auto ids=[](const QVariantMap& value) {
        auto result=value.value("clipIds").toStringList();
        const auto id=value.value("clipId").toString();
        if (!id.isEmpty()) { result.append(id); }
        return QSet<QString>(result.begin(),result.end());
    };
    const auto oldIds=ids(m_toolPreview), nextIds=ids(preview);
    m_toolPreview=preview;
    const auto affected=oldIds | nextIds;
    for (const auto& id : affected) {
        for (auto* observer : m_clipObservers.values(id)) { observer->refreshPreview(); }
        emit clipToolPreviewChanged(id,nextIds.contains(id) ? preview : QVariantMap{});
    }
    emit toolPreviewChanged();
}

void ClipGestureController::clearToolHover(const QString& id) {
    if (!id.isEmpty() && m_toolPreview.value("clipId").toString() != id) { return; }
    m_razorTargets.clear();
    if (!m_toolPreview.isEmpty()) {
        publishToolPreview({});
    }
}

void ClipGestureController::updateToolHover(const QString& id, const QString& part, double sceneX, double sceneY, int modifiers) {
    if (!m_timeline || !m_timeline->root() || !m_view || !m_gesture.kind.isEmpty() || m_tool == u"range") { clearToolHover(); return; }
    if (m_hoverPlanId != id) {
        m_hoverPlanId = id;
        m_hoverClips.clear();
        m_hoverClip.reset();
        m_hoverRollAvailable.clear();
        m_hoverMediaOwners.clear();
        m_hoverReason.clear();
        m_hoverAvailable = false;
        const auto& root = m_timeline->root();
        const auto* clip = m_timeline->findSchemaClip(id);
        if (!clip) { m_hoverPlanId.clear(); clearToolHover(); return; }
        m_hoverClip = *clip;
        const bool followLinks = m_tool == u"cut" || m_linked;
        if (followLinks) {
            const DocIndex index(root);
            m_hoverAvailable = index.editable(id, true, false);
        } else {
            m_hoverAvailable = clipDirectlyEditable(*root, *clip);
        }
        if (!m_hoverAvailable) { m_hoverReason = tr("Unlock the clip or linked track"); }
        if (m_tool == u"cut") {
            const auto link = clipLinkId(*clip);
            const auto owners = nt::edit::structural::mediaOwnerIds(*root);
            for (const auto& box : root->clips) {
                if (box->id == id || (!link.isEmpty() && clipLinkId(box.get()) == link)) {
                    m_hoverClips.push_back(box);
                    if (owners.count(box->id)) { m_hoverMediaOwners.insert(box->id); }
                }
            }
        } else if (m_hoverAvailable && m_tool == u"slip") {
            const auto cap = sourceCap(*clip);
            const double in = clipInPointMs(*clip);
            const double out = clipOutPointMs(*clip);
            m_hoverAvailable = hasFiniteSource(*clip) && (in > 0 || !cap || out < *cap) && !hasTimeRemap(*clip);
            if (!m_hoverAvailable) { m_hoverReason = tr("No source frames available for slipping"); }
        } else if (m_hoverAvailable && m_tool == u"slide") {
            const auto nextPos = nt::edit::timing::builtinEdit(QStringLiteral("slideClip"), root,
                {{"clipId", id}, {"deltaMs", 1.0}, {"linked", m_linked}}).root;
            const auto nextNeg = nt::edit::timing::builtinEdit(QStringLiteral("slideClip"), root,
                {{"clipId", id}, {"deltaMs", -1.0}, {"linked", m_linked}}).root;
            m_hoverAvailable = (nextPos && nextPos != root) || (nextNeg && nextNeg != root);
            if (!m_hoverAvailable) { m_hoverReason = tr("No room between adjacent clips"); }
        }
    }
    m_hoverPart = part;
    m_hoverScene = {sceneX, sceneY};
    const auto mods = Qt::KeyboardModifiers(modifiers);
    const double atMs = laneMsAt(sceneX);
    bool available = m_hoverAvailable;
    QString label = m_hoverReason;
    QStringList ids;
    m_razorTargets.clear();
    if (m_tool == u"cut") {
        if (available) {
            const auto targets = nt::edit::structural::splitTargetIds(m_hoverClips, atMs, {id}, m_hoverMediaOwners);
            ids = QStringList(targets.begin(), targets.end());
            available = targets.count(id) != 0;
            if (available) { m_razorTargets = QSet<QString>(ids.begin(), ids.end()); }
        }
        label = available ? tr("Cut at %1 ms").arg(atMs, 0, 'f', 2) : label.isEmpty() ? tr("Cut unavailable here") : label;
    } else if (available) {
        if (m_tool == u"slip") { label = tr("Slip source"); }
        else if (m_tool == u"slide") { label = tr("Slide clip"); }
        else if (m_tool == u"trackSelect") { label = tr("Select following clips"); }
        else if (m_tool == u"trackSelectBackward") { label = tr("Select preceding clips"); }
        else if (part != u"body") {
            const auto mode = trimModeFor(m_tool, mods & (Qt::ControlModifier | Qt::MetaModifier), m_rippleMode);
            label = mode == u"roll" ? tr("Roll edit") : mode == u"ripple" ? tr("Ripple trim") :
                    mode == u"stretch" ? tr("Rate stretch") : part == u"start" ? tr("Trim start") : tr("Trim end");
            if (m_hoverClip && hasTimeRemap(*m_hoverClip)) {
                available = false;
                label = tr("Bake variable speed before trimming");
            } else if (mode == u"roll" && m_hoverClip) {
                if (!m_hoverRollAvailable.contains(part)) {
                    const auto& root = m_timeline->root();
                    const auto* n = findRollNeighbourInDoc(*root, *m_hoverClip, part);
                    const auto cap = part == u"end" ? sourceCap(*m_hoverClip) : n ? sourceCap(*n) : std::nullopt;
                    QJsonObject pPos{{"clipId", id}, {"edge", part}, {"deltaMs", 1.0}, {"linked", m_linked}};
                    QJsonObject pNeg{{"clipId", id}, {"edge", part}, {"deltaMs", -1.0}, {"linked", m_linked}};
                    if (cap) { pPos.insert("maxSourceDurationMs", *cap); pNeg.insert("maxSourceDurationMs", *cap); }
                    const auto nextPos = nt::edit::timing::builtinEdit(QStringLiteral("rollClipEdge"), root, pPos).root;
                    const auto nextNeg = nt::edit::timing::builtinEdit(QStringLiteral("rollClipEdge"), root, pNeg).root;
                    m_hoverRollAvailable.insert(part, (nextPos && nextPos != root) || (nextNeg && nextNeg != root));
                }
                available = m_hoverRollAvailable.value(part);
                if (!available) { label = tr("Roll unavailable at this edge"); }
            }
        }
    }
    const auto point = m_viewport ? m_viewport->mapFromScene({sceneX, sceneY}) : QPointF();
    const QVariantMap preview{{"clipId", id}, {"clipIds", ids}, {"timeMs", atMs}, {"part", part},
                              {"available", available}, {"label", label}, {"x", point.x()}, {"y", point.y()}};
    publishToolPreview(preview);
}

bool ClipGestureController::pressClip(const QString& id, const QString& pressedPart, double sceneX, double sceneY,
                                      int modifiers) {
    if (!m_timeline || !m_timeline->root() || !m_view) return false;
    if (m_timeline->documentServiceActive() && (m_servicePreview || m_timeline->readOnly())) { return false; }
    if (parentItem()) { parentItem()->forceActiveFocus(Qt::MouseFocusReason); }
    m_trimMode->settle();
    const auto root = m_timeline->root();
    const auto* clip = m_timeline->findSchemaClip(id);
    if (!clip) return false;
    if (m_tool == u"range") return beginRange(clip->trackIdOr(), id, sceneX, sceneY, modifiers);
    const auto mods = static_cast<Qt::KeyboardModifiers>(modifiers);
    // useClipTrim BODY_TOOLS: these tools act on the whole clip.
    static const QSet<QString> bodyTools{QStringLiteral("cut"),         QStringLiteral("slip"),
                                         QStringLiteral("slide"),       QStringLiteral("trackSelect"),
                                         QStringLiteral("trackSelectBackward"), QStringLiteral("hand"),
                                         QStringLiteral("zoom")};
    const QString part = bodyTools.contains(m_tool) ? QStringLiteral("body") : pressedPart;
    // Hand and Zoom act on the lanes (TracksRegion.qml).
    if (m_tool == u"hand" || m_tool == u"zoom") return false;
    if (part == u"body") m_trimMode->leave();
    const bool locked = !clipDirectlyEditable(*root, *clip);
    if (m_tool == u"cut") {
        // Split at the pointer; no-op splits at the clip's edges are refused.
        if (locked) return false;
        const double atMs = laneMsAt(sceneX);
        if (atMs > clip->startMsOr() && atMs < clipEndMs(*clip)) {
            const QString name = QStringLiteral("splitClipAtTime");
            const QJsonObject payload{{"clipId", id}, {"atMs", atMs}};
            if (m_timeline->documentServiceActive()) {
                return m_timeline->applyEdit(name, editPayload(payload)) != 0;
            }
            const auto next = resolveEditRoot(name, payload);
            m_timeline->commitRoot(QStringLiteral("Split"), root, next);
        }
        return true;
    }
    Gesture g;
    g.clipId = id;
    g.startX = g.lastX = sceneX;
    g.startY = g.lastY = sceneY;
    g.alt = mods & Qt::AltModifier;
    g.shiftAtPress = mods & Qt::ShiftModifier;
    g.copyOnDrag = g.alt && part == u"body" && m_tool != u"slip" && m_tool != u"slide" &&
                   static_cast<bool>(nt::app::findEdit("altDragCopy"));
    g.selectionAtStart = m_selection;
    g.scrollLeftAtStart = m_view->scrollLeftPx();
    g.gestureMsPerPx = m_view->msPerPx();
    g.rootBefore = root;
    g.generation = m_timeline->documentGeneration();
    if (part == u"loop") {
        if (m_timeline->documentServiceActive() || locked || m_keymapContext != u"music" || (clip->mediaTypeOr() != u"audio" && clip->mediaTypeOr() != u"midi")) { return false; }
        g.kind = QStringLiteral("loop");
        g.dragStartMs = clip->startMsOr();
        g.edgeMsAtStart = clipEndMs(*clip);
        g.repeatWindowMs = clip->loopLengthMsOr(clip->durationMsOr());
    } else if (part == u"body" && (m_tool == u"slip" || m_tool == u"slide")) {
        if (locked) return false;
        g.kind = m_tool;
        g.dragStartMs = clip->startMsOr();
        g.inAtStart = clipInPointMs(*clip);
    } else if (part == u"body") {
        if (m_tool == u"trackSelect" || m_tool == u"trackSelectBackward") {
            // trackSelectIds; Shift keeps to the clip's track. The clicked
            // clip leads, so the drag moves the whole block with it.
            const QStringList ids =
                trackSelectIdsInDoc(*root, laneMsAt(sceneX),
                                    m_tool == u"trackSelect" ? QStringLiteral("forward") : QStringLiteral("backward"),
                                    (mods & Qt::ShiftModifier) ? clip->trackIdOr() : QString());
            QStringList next{id};
            for (const QString& other : ids) {
                if (other != id) next.append(other);
            }
            setSelection(next);
        }
        g.kind = QStringLiteral("move");
        if (m_timeline->documentServiceActive()) { g.selectionAtStart = m_selection; }
        g.dragStartMs = clip->startMsOr();
        // In a multi-selection the companions move too; their edges are not
        // candidates (useClipDrag snapshots this once at pointerdown).
        IdSet exclude{id};
        if (m_selection.contains(id) && m_selection.size() > 1) exclude.insert(m_selection.begin(), m_selection.end());
        g.candidates = collectSnapCandidates(exclude);
    } else {
        // A locked clip or track refuses the trim (`interactionLocked`).
        if (locked) return false;
        g.kind = QStringLiteral("trim");
        g.edge = part;
        g.mode = trimModeFor(m_tool, mods & (Qt::ControlModifier | Qt::MetaModifier), m_rippleMode);
        g.edgeMsAtStart = part == u"start" ? clip->startMsOr() : clipEndMs(*clip);
        g.durationMsAtStart = clip->durationMsOr();
        g.inAtStart = clipInPointMs(*clip);
        g.candidates = collectSnapCandidates(IdSet{id});
    }
    m_gesture = g;
    clearToolHover();
    const auto cursor = locked ? Qt::ForbiddenCursor : g.kind == u"move" ? Qt::ClosedHandCursor :
        g.kind == u"slip" || g.mode == u"roll" ? Qt::SplitHCursor : Qt::SizeHorCursor;
    setCursor(QCursor(cursor));
    setKeepMouseGrab(true);
    if (g.kind == u"trim") { updateTrimFeedback(root, *clip, g.edgeMsAtStart, true); }
    emit gestureChanged();
    // Take the pointer: the clip's delegate may move to another lane, or out
    // of the window, while the gesture runs.
    grabMouse();
    return true;
}

void ClipGestureController::applyMove() {
    Gesture& g = m_gesture;
    if (!m_timeline || !m_timeline->root()) return;
    const bool service = m_timeline->documentServiceActive();
    const auto& base = service ? g.rootBefore : m_timeline->root();
    const auto* fresh = service ? findClipInRoot(base, g.clipId) : m_timeline->findSchemaClip(g.clipId);
    if (!fresh) return;
    if (!clipDirectlyEditable(*base, *fresh)) return;

    const double scroll = m_view->scrollLeftPx();
    if (m_view->msPerPx() != g.gestureMsPerPx) {
        // Zoom changed: bank the time moved at the old scale, re-anchor.
        const double oldDeltaPx = g.lastX - g.startX + (scroll - g.scrollLeftAtStart);
        g.travelledMs += oldDeltaPx * g.gestureMsPerPx;
        g.startX = g.lastX;
        g.scrollLeftAtStart = scroll;
        g.gestureMsPerPx = m_view->msPerPx();
    }
    const double msPerPx = g.gestureMsPerPx;
    const double deltaPx = g.lastX - g.startX + (scroll - g.scrollLeftAtStart);
    if (!g.dragging && std::hypot(deltaPx, g.lastY - g.startY) < nt::ui::DRAG_THRESHOLD_PX) return;
    g.dragging = true;
    if (!service && g.copyOnDrag && !g.copiesCreated) {
        setRoot(resolveDragEdit(QStringLiteral("altDragCopy"), {{"clipId", g.clipId},
                                {"selectedIds", QJsonArray::fromStringList(g.selectionAtStart)},
                                {"deltaMs", 0}, {"mode", "overlap"}}));
        g.copiesCreated = true;
        fresh = m_timeline->findSchemaClip(g.clipId);
        if (!fresh) { return; }
    }

    const bool keepOriginalTime = std::abs(g.travelledMs + deltaPx * msPerPx) < nt::ui::DRAG_THRESHOLD_PX * msPerPx;
    const double rawStartMs = keepOriginalTime ? g.dragStartMs : std::max(0.0, g.dragStartMs + g.travelledMs + deltaPx * msPerPx);
    const WindowSnap snapped = keepOriginalTime || (g.alt && !g.copyOnDrag) || !m_snapEnabled
                                   ? WindowSnap{rawStartMs, -1}
                                   : snapClipWindow(rawStartMs, fresh->durationMsOr(), g.candidates.points, msPerPx);
    const double adjustedDeltaMs = std::max(0.0, snapped.startMs) - fresh->startMsOr();

    // The lane under the pointer, when it is another unlocked lane whose type
    // takes the clip.
    QString target;
    const QString lane = trackUnderPointer(g.lastX, g.lastY);
    if (!lane.isEmpty() && lane != fresh->trackIdOr()) {
        for (const auto& t : base->tracks) {
            if (t->idOr() == lane && !t->lockedOr() && clipFitsTrack(*fresh, t.get())) { target = lane; break; }
        }
    }
    const auto& selection = service ? g.selectionAtStart : m_selection;
    const bool multi = selection.contains(g.clipId) && selection.size() > 1;
    const bool copy = service && g.copyOnDrag;
    QJsonObject payload{{"clipId", g.clipId}, {"selectedIds", QJsonArray::fromStringList(selection)},
                        {"deltaMs", adjustedDeltaMs}, {"toTrackId", target}};
    if (copy) {
        payload.insert("mode", m_dropMode);
        if (!multi) { payload.remove("selectedIds"); }
    }
    const auto next = resolveDragEdit(copy ? QStringLiteral("altDragCopy") :
                                      multi ? QStringLiteral("moveSelectedClips") : QStringLiteral("moveClip"), payload);
    setLiveRoot(next);
    const auto* moved = findClipInRoot(next, g.clipId);
    setSnapGuide(moved && moved->startMsOr() == snapped.startMs ? snapped.guideMs : -1);
}

void ClipGestureController::applyLoop() {
    auto& g = m_gesture;
    if (!m_timeline || !m_timeline->root()) { return; }
    const double dx = g.lastX - g.startX + m_view->scrollLeftPx() - g.scrollLeftAtStart;
    if (!g.dragging && std::abs(dx) < nt::ui::DRAG_THRESHOLD_PX) { return; }
    g.dragging = true;
    double end = g.edgeMsAtStart + dx * m_view->msPerPx();
    if (!g.alt && m_snapEnabled) {
        const double step = musicGridStepMs(*m_timeline->root(), m_view->gridDivision(), false);
        const double origin = nt::doc::tempoOffsetMs(*m_timeline->root());
        if (step > 0) { end = origin + std::floor((end - origin) / step + 0.5) * step; }
    }
    if (end <= g.dragStartMs || !g.rootBefore) { return; }
    try {
        QJsonObject payload{{"clipId", g.clipId}, {"loopLengthMs", g.repeatWindowMs}, {"untilMs", end}};
        if (const double limit = sourceCapMs(g.clipId); limit >= 0) { payload.insert("maxSourceDurationMs", limit); }
        const auto after = loopClipEdit(g.rootBefore, payload).root;
        setRoot(after ? after : g.rootBefore);
    } catch (const OpError&) { return; }
}

void ClipGestureController::applyTrim() {
    Gesture& g = m_gesture;
    if (!m_timeline || !m_timeline->root()) return;
    const auto root = m_timeline->documentServiceActive() ? g.rootBefore : m_liveRoot ? m_liveRoot : m_timeline->root();
    const auto* fresh = findClipInRoot(root, g.clipId);
    if (!fresh) return;
    g.dragging = true;
    // useClipTrim targetEdge: edge at the press plus the pointer's travel.
    const double msPerPx = m_view->msPerPx();
    const double rawMs = g.edgeMsAtStart + (g.lastX - g.startX + m_view->scrollLeftPx() - g.scrollLeftAtStart) * msPerPx;
    double valueMs = rawMs;
    double guideMs = -1;
    if (!g.alt && m_snapEnabled) {
        const SnapResolution hit = resolveSnap(rawMs, g.candidates.points, SNAP_THRESHOLD_PX, msPerPx);
        valueMs = hit.value;
        guideMs = hit.snapped ? hit.value : -1;
    }
    nt::schema::Root next;
    bool landed = false;
    if (g.mode == u"stretch") {
        // Rate stretch: the edge sets the length, the speed follows.
        if (g.edge == u"start") {
            next = resolveDragEdit(QStringLiteral("rateStretchClip"),
                                   {{"clipId", g.clipId}, {"edge", "start"}, {"durationMs", clipEndMs(*fresh) - valueMs}},
                                   std::nullopt, root);
            const auto* t = findClipInRoot(next, g.clipId);
            landed = t && t->startMsOr() == valueMs;
        } else {
            next = resolveDragEdit(QStringLiteral("rateStretchClip"),
                                   {{"clipId", g.clipId}, {"edge", "end"}, {"durationMs", valueMs - fresh->startMsOr()}},
                                   std::nullopt, root);
            const auto* t = findClipInRoot(next, g.clipId);
            landed = t && clipEndMs(*t) == valueMs;
        }
    } else if (g.edge == u"start") {
        if (g.mode == u"ripple") {
            // A ripple head trim keeps the clip parked: the pointer's travel is
            // the total, the duration says how much is applied already.
            const double wantedMs = g.edgeMsAtStart - valueMs;
            const double appliedMs = fresh->durationMsOr() - g.durationMsAtStart;
            next = resolveDragEdit(QStringLiteral("rippleTrimClipStart"), {{"clipId", g.clipId}, {"deltaMs", wantedMs - appliedMs}},
                                   std::nullopt, root);
            const auto* t = findClipInRoot(next, g.clipId);
            landed = t && t->durationMsOr() == g.durationMsAtStart + wantedMs;
        } else {
            const double deltaMs = fresh->startMsOr() - valueMs;
            if (g.mode == u"roll") {
                // Rolling the cut later grows the left neighbour's end: its
                // source caps the roll.
                const auto* n = findRollNeighbourInDoc(*root, *fresh, QStringLiteral("start"));
                const auto cap = n ? sourceCap(*n) : std::nullopt;
                next = resolveDragEdit(QStringLiteral("rollClipEdge"), {{"clipId", g.clipId}, {"edge", "start"}, {"deltaMs", -deltaMs}},
                                       cap, root);
            } else {
                next = resolveDragEdit(QStringLiteral("trimClipStart"), {{"clipId", g.clipId}, {"deltaMs", deltaMs}},
                                       std::nullopt, root);
            }
            const auto* t = findClipInRoot(next, g.clipId);
            landed = t && t->startMsOr() == valueMs;
        }
    } else {
        const double deltaMs = valueMs - clipEndMs(*fresh);
        const auto cap = sourceCap(*fresh);
        if (g.mode == u"roll") {
            next = resolveDragEdit(QStringLiteral("rollClipEdge"), {{"clipId", g.clipId}, {"edge", "end"}, {"deltaMs", deltaMs}},
                                   cap, root);
        } else if (g.mode == u"ripple") {
            next = resolveDragEdit(QStringLiteral("rippleTrimClipEnd"), {{"clipId", g.clipId}, {"deltaMs", deltaMs}},
                                   cap, root);
        } else {
            next = resolveDragEdit(QStringLiteral("trimClipEnd"), {{"clipId", g.clipId}, {"deltaMs", deltaMs}},
                                   cap, root);
        }
        const auto* t = findClipInRoot(next, g.clipId);
        landed = t && clipEndMs(*t) == valueMs;
    }
    setLiveRoot(next);
    setSnapGuide(landed ? guideMs : -1);
    if (const auto* trimmed = findClipInRoot(next, g.clipId)) { updateTrimFeedback(next, *trimmed, valueMs, landed); }
}

void ClipGestureController::updateTrimFeedback(const nt::schema::Root& root, const nt::schema::TimelineClip& clip, double requestedMs, bool landed) {
    const auto& g = m_gesture;
    const bool finiteSource = hasFiniteSource(clip);
    const double rate = sourceRate(clip);
    const double in = clipInPointMs(clip);
    const auto cap = finiteSource ? sourceCap(clip) : std::nullopt;
    const double start = finiteSource ? clip.startMsOr() - in / rate : 0;
    const double end = cap ? clip.startMsOr() + (*cap - in) / rate : -1;
    QString reason;
    if (!landed) {
        const bool head = g.edge == u"start";
        const double duration = head ? clipEndMs(clip) - requestedMs : requestedMs - clip.startMsOr();
        const DocIndex index(root);
        if (!index.editable(g.clipId, m_linked, true)) { reason = tr("Clip or track locked"); }
        else if (g.mode == u"stretch") { reason = tr("Speed limit"); }
        else if (duration <= 0) { reason = tr("Minimum duration"); }
        else if (head && requestedMs < 0) { reason = tr("Sequence start"); }
        else if (head && finiteSource && requestedMs < g.edgeMsAtStart - g.inAtStart / rate) { reason = tr("Source start"); }
        else if (!head && cap && requestedMs > end) { reason = tr("Source end"); }
        else if (hasTimeRemap(clip)) { reason = tr("Bake variable speed before trimming"); }
        else if (g.mode == u"roll") {
            reason = !findRollNeighbourInDoc(*root, clip, g.edge) ? tr("Adjacent clip required") : tr("Neighbour limit");
        } else { reason = tr("Trim unavailable"); }
    }
    const QVariantMap feedback{{"clipId", g.clipId}, {"startMs", start}, {"endMs", end},
                              {"bounded", cap.has_value()}, {"hasSource", finiteSource},
                              {"edge", g.edge}, {"limitReason", reason}};
    if (feedback != m_trimSourceRange) {
        m_trimSourceRange = feedback;
        emit trimSourceRangeChanged();
    }
}

bool ClipGestureController::pressLane(const QString& trackId, double atMs, int modifiers) {
    m_trimMode->leave();
    if (!m_timeline || !m_timeline->root() || (m_tool != u"trackSelect" && m_tool != u"trackSelectBackward")) return false;
    const bool shift = static_cast<Qt::KeyboardModifiers>(modifiers) & Qt::ShiftModifier;
    setSelection(trackSelectIdsInDoc(*m_timeline->root(), atMs,
                                     m_tool == u"trackSelect" ? QStringLiteral("forward") : QStringLiteral("backward"),
                                     shift ? trackId : QString()));
    return true;
}

QJsonObject ClipGestureController::targetingPayload() const {
    const auto& state = nt::targeting::TrackTargeting::current().state();
    return {{"untargetedTrackIds", QJsonArray::fromStringList({state.untargetedTrackIds.begin(), state.untargetedTrackIds.end()})},
            {"syncLockOffTrackIds", QJsonArray::fromStringList({state.syncLockOffTrackIds.begin(), state.syncLockOffTrackIds.end()})}};
}

void ClipGestureController::pressEmptyLane(const QString& trackId, double sceneX, double sceneY, int modifiers) {
    if (!m_timeline || !m_timeline->root() || !m_rows || !m_view || !m_viewport) { return; }
    if (m_tool == u"range") {
        beginRange(trackId, {}, sceneX, sceneY, modifiers);
        return;
    }
    m_trimMode->leave();
    cancelGesture();
    Gesture g;
    g.kind = "marquee";
    g.clipId = trackId;
    g.startX = g.lastX = sceneX;
    g.startY = g.lastY = sceneY;
    g.rootBefore = m_timeline->root();
    g.generation = m_timeline->documentGeneration();
    const auto mods = Qt::KeyboardModifiers(modifiers);
    // TrackLane.tsx: only Shift keeps the previous selection. A Ctrl/Cmd band
    // replaces it, so a following Delete removes only what was boxed.
    g.additiveSelection = mods & Qt::ShiftModifier;
    if (g.additiveSelection) { g.selectionAtStart = m_selection; }
    const auto p = m_viewport->mapFromScene({sceneX, sceneY});
    g.laneStart = {p.x() + m_view->scrollLeftPx(), p.y() + m_view->scrollTopPx()};
    const auto& tops = m_rows->rowTops();
    const auto& heights = m_rows->rowHeights();
    for (size_t i = 0; i < tops.size(); ++i) {
        const auto id = m_rows->tracks()->data(m_rows->tracks()->index(static_cast<int>(i)), TrackListModel::TrackIdRole).toString();
        g.bandRows.push_back({id, tops[i], tops[i] + heights[i]});
    }
    setSelection(g.selectionAtStart);
    m_gesture = std::move(g);
    if (parentItem()) { parentItem()->forceActiveFocus(Qt::MouseFocusReason); }
    if (m_clock) {
        const double time = std::round(std::max(0.0, laneMsAt(sceneX)));
        m_clock->seek(m_timeline->durationMs() > 0 ? std::min(time, m_timeline->durationMs()) : time);
    }
    grabMouse();
    emit gestureChanged();
}

void ClipGestureController::updateMarquee() {
    auto& g = m_gesture;
    const auto p = m_viewport->mapFromScene({g.lastX, g.lastY});
    const double x = p.x() + m_view->scrollLeftPx();
    const double y = p.y() + m_view->scrollTopPx();
    const double left = std::min(g.laneStart.x(), x);
    const double top = std::min(g.laneStart.y(), y);
    const double width = std::abs(g.laneStart.x() - x);
    const double height = std::abs(g.laneStart.y() - y);
    const QVariantMap band{{"left", left}, {"top", top}, {"width", width}, {"height", height}};
    if (m_rubberBand == band) { return; }
    m_rubberBand = band;
    g.dragging = true;
    if (g.rootBefore) {
        setSelection(marqueeSelectionInDoc(*g.rootBefore, g.bandRows, left * m_view->msPerPx(),
                        (left + width) * m_view->msPerPx(), top, top + height, g.selectionAtStart));
    }
    emit rubberBandChanged();
    emit gestureChanged();
}

bool ClipGestureController::beginRange(const QString& trackId, const QString& clipId, double sceneX, double sceneY,
                                       int modifiers) {
    if (!m_timeline || !m_timeline->root() || !m_view) { return false; }
    m_trimMode->leave();
    cancelGesture();
    clearToolHover();
    if (parentItem()) { parentItem()->forceActiveFocus(Qt::MouseFocusReason); }
    bool hasTrack = false;
    for (const auto& track : documentTracks(*m_timeline)) {
        if (track.get().idOr() == trackId) { hasTrack = true; break; }
    }
    const auto tempo = sequenceTempoOf(*m_timeline->root());
    if (!hasTrack || !tempo) {
        m_musicSelection->clear();
        return true;
    }
    // The second press of a double-click on a clip selects the clip's span. The
    // controller holds the pointer until the release, so no lane sees the rest of it.
    const bool doubleClick = !clipId.isEmpty() && clipId == m_rangeClickClip && m_rangeClick.isValid() &&
        m_rangeClick.elapsed() <= QGuiApplication::styleHints()->mouseDoubleClickInterval();
    m_rangeClickClip.clear();
    m_rangeClick.invalidate();
    if (doubleClick) { selectClipRange(clipId); }
    const auto mods = Qt::KeyboardModifiers(modifiers);
    Gesture g;
    g.rangeHeld = doubleClick;
    g.kind = QStringLiteral("range");
    g.clipId = trackId;
    g.rangeClipId = clipId;
    g.startX = g.lastX = sceneX;
    g.startY = g.lastY = sceneY;
    g.alt = mods & Qt::AltModifier;
    g.scrollLeftAtStart = m_view->scrollLeftPx();
    g.generation = m_timeline->documentGeneration();
    g.rangeTrackAtStart = m_musicSelection->trackId();
    g.rangeStartAtStart = m_musicSelection->startFrame();
    g.rangeEndAtStart = m_musicSelection->endFrame();
    g.sectionRangeAtStart = m_sectionRange;
    g.rangeAnchor = nt::music::rangeEdge(nt::music::laneFrame(laneMsAt(sceneX)), *tempo,
                                         nt::music::rangeDivision(m_view->gridDivision().toStdString()), g.alt);
    m_gesture = std::move(g);
    setCursor(QCursor(Qt::IBeamCursor));
    setKeepMouseGrab(true);
    grabMouse();
    emit gestureChanged();
    return true;
}

void ClipGestureController::updateRange() {
    auto& g = m_gesture;
    if (g.rangeHeld || !m_timeline || !m_timeline->root()) { return; }
    const double travelPx = std::hypot(g.lastX - g.startX + m_view->scrollLeftPx() - g.scrollLeftAtStart, g.lastY - g.startY);
    if (!g.dragging && travelPx <= nt::ui::DRAG_THRESHOLD_PX) { return; }
    g.dragging = true;
    const auto tempo = sequenceTempoOf(*m_timeline->root());
    if (!tempo) { return; }
    const auto range = nt::music::rangeBetween(g.rangeAnchor, nt::music::laneFrame(laneMsAt(g.lastX)), *tempo,
                                               nt::music::rangeDivision(m_view->gridDivision().toStdString()), g.alt);
    const auto track = trackUnderPointer(g.lastX, g.lastY);
    g.sectionRangeDrag = g.sectionRangeDrag || (m_keymapContext == u"music" && !track.isEmpty() && track != g.clipId);
    if (g.sectionRangeDrag) {
        m_musicSelection->clear();
        setSectionRange({{"trackId", g.clipId}, {"fromMs", nt::music::frameToMs(range.startFrame)}, {"toMs", nt::music::frameToMs(range.endFrame)}});
    } else {
        setSectionRange({});
        m_musicSelection->set(g.clipId, range.startFrame, range.endFrame);
    }
}

bool ClipGestureController::selectClipRange(const QString& id) {
    const auto* clip = m_timeline ? m_timeline->findClip(id) : nullptr;
    if (!clip) { return false; }
    setSectionRange({});
    m_musicSelection->set(QString::fromStdString(clip->trackId), nt::music::laneFrame(clip->startMs),
                          nt::music::laneFrame(clip->endMs()));
    return true;
}

bool ClipGestureController::loopMusicSelection() {
    if (!m_musicSelection->active() || !m_view || !m_clock) { return false; }
    // Frames are whole, so the loop length is a whole number of frames (MD8).
    m_view->clearRange();
    m_view->setRangeIn(m_musicSelection->startMs());
    m_view->setRangeOut(m_musicSelection->endMs());
    m_clock->setLoop(true);
    return true;
}

void ClipGestureController::setSectionRange(QVariantMap range) {
    if (!range.isEmpty() && range.value("toMs").toDouble() <= range.value("fromMs").toDouble()) { range.clear(); }
    if (!range.isEmpty() && m_timeline) { range.insert("timelineId", QString::fromStdString(m_timeline->timeline().id)); }
    if (range == m_sectionRange) { return; }
    m_sectionRange = std::move(range);
    emit selectionChanged();
}

bool ClipGestureController::hasMusicSectionClipboard() const {
    const auto* mime = QGuiApplication::clipboard()->mimeData();
    return mime && mime->hasFormat(QLatin1String(SECTION_MIME));
}

bool ClipGestureController::editMusicSection(const QString& action) {
    if (!m_timeline || m_keymapContext != u"music") { return false; }
    const auto selectedRange = m_sectionRange;
    const double from = selectedRange.value("fromMs").toDouble();
    const double to = selectedRange.value("toMs").toDouble();
    const QJsonObject range{{"fromMs", from}, {"toMs", to}};
    if (action != u"paste" && (selectedRange.isEmpty() || to <= from)) { return false; }
    try {
        if (action == u"copy" || action == u"cut") {
            const auto content = section::readSectionContent(*m_timeline->root(), range);
            auto mime = std::make_unique<QMimeData>();
            mime->setData(QLatin1String(SECTION_MIME), QJsonDocument(content).toJson(QJsonDocument::Compact));
            // QClipboard takes ownership on the GUI thread and destroys it when replaced or at shutdown.
            QGuiApplication::clipboard()->setMimeData(mime.release());
            if (action == u"copy") { return true; }
        }
        QString operation;
        QJsonObject payload = range;
        double nextFrom = from;
        double nextTo = to;
        if (action == u"paste") {
            if (!hasMusicSectionClipboard()) { return false; }
            const auto content = QJsonDocument::fromJson(QGuiApplication::clipboard()->mimeData()->data(QLatin1String(SECTION_MIME))).object();
            nextFrom = playheadMs();
            nextTo = nextFrom + content.value("lengthMs").toDouble();
            operation = QStringLiteral("paste_range");
            payload = {{"atMs", nextFrom}, {"content", content}};
        } else if (action == u"delete" || action == u"cut") { operation = QStringLiteral("delete_time"); }
        else if (action == u"insert") {
            operation = QStringLiteral("insert_time");
            payload = {{"atMs", from}, {"ms", to - from}};
        } else if (action == u"duplicate") {
            operation = QStringLiteral("duplicate_range");
            nextFrom = to;
            nextTo = to + to - from;
        } else { return false; }
        if (!m_timeline->applyEdit(operation, payload)) { return false; }
        if (action == u"delete" || action == u"cut") { setSectionRange({}); }
        else {
            auto track = selectedRange.value("trackId").toString();
            const auto tracks = documentTracks(*m_timeline);
            if (track.isEmpty() && !tracks.empty()) { track = tracks.front().get().idOr(); }
            setSectionRange({{"trackId", track}, {"fromMs", nextFrom}, {"toMs", nextTo}});
        }
        return true;
    } catch (const OpError& error) {
        qWarning("section edit failed: %s", error.what());
        return false;
    }
}

QVariantMap ClipGestureController::groupSpan(const QString& id) const {
    if (!m_timeline || !m_timeline->root()) { return {}; }
    const DocIndex index(m_timeline->root());
    const auto descendants = index.groupDescendantIds(id);
    double start = std::numeric_limits<double>::infinity();
    double end = -std::numeric_limits<double>::infinity();
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        const auto& c = index.clipAt(i);
        if (!descendants.count(c.id)) { continue; }
        start = std::min(start, c.startMsOr());
        end = std::max(end, clipEndMs(c));
    }
    return end > start ? QVariantMap{{"startMs", start}, {"endMs", end}} : QVariantMap{};
}

void ClipGestureController::pasteAttributes(const QVariantMap& source, const QStringList& ids, const QStringList& groups) {
    if (!m_timeline) { return; }
    m_timeline->applyEdit("pasteAttributes", {{"source", QJsonObject::fromVariantMap(source)},
                         {"selectedIds", QJsonArray::fromStringList(ids)}, {"groups", QJsonArray::fromStringList(groups)}});
}

double ClipGestureController::resizedTrackHeight(const Gesture& g) const {
    return std::clamp(g.trackHeightAtStart + (g.lastY - g.startY) / m_view->verticalZoom(), 24.0, 300.0);
}

bool ClipGestureController::pressTrack(const QString& id, const QString& kind, double sceneX, double sceneY) {
    if (!m_timeline || !m_rows || !m_view || (kind != u"resize" && kind != u"reorder")) { return false; }
    cancelGesture();
    for (const auto& box : documentTracks(*m_timeline)) {
        const auto& track = box.get();
        if (track.idOr() != id) { continue; }
        Gesture g;
        g.kind = kind;
        g.clipId = id;
        g.startX = g.lastX = sceneX;
        g.startY = g.lastY = sceneY;
        g.trackHeightAtStart = track.heightPxOr(64);
        g.trackType = track.typeOr();
        g.generation = m_timeline->documentGeneration();
        m_gesture = std::move(g);
        m_trackDropY = -1;
        m_trackOrder.clear();
        grabMouse();
        emit gestureChanged();
        return true;
    }
    return false;
}

void ClipGestureController::updateTrackDrag() {
    m_trackDropY = -1;
    m_trackOrder.clear();
    if (!m_viewport || !m_rows || !m_view) { return; }
    const auto& g = m_gesture;
    const auto local = m_viewport->mapFromScene({g.lastX, g.lastY});
    if (local.x() >= 0 || local.y() < 0 || local.y() >= m_viewport->height()) { emit gestureChanged(); return; }
    const double y = local.y() + m_view->scrollTopPx();
    const auto& tops = m_rows->rowTops();
    const auto& heights = m_rows->rowHeights();
    for (size_t i = 0; i < tops.size(); ++i) {
        if (y < tops[i] || y >= tops[i] + heights[i]) { continue; }
        const auto index = m_rows->tracks()->index(static_cast<int>(i));
        const auto id = m_rows->tracks()->data(index, TrackListModel::TrackIdRole).toString();
        const auto type = m_rows->tracks()->data(index, TrackListModel::TypeRole).toString();
        if (type != g.trackType || id == g.clipId) { break; }
        const bool after = y >= tops[i] + heights[i] / 2;
        QStringList original;
        for (const auto& t : documentTracks(*m_timeline)) {
            const QString trackId = t.get().idOr();
            original.append(trackId);
            if (trackId != g.clipId) { m_trackOrder.append(trackId); }
        }
        m_trackOrder.insert(m_trackOrder.indexOf(id) + (after ? 1 : 0), g.clipId);
        if (m_trackOrder == original) { m_trackOrder.clear(); break; }
        m_trackDropY = tops[i] + (after ? heights[i] - 2 : 0);
        break;
    }
    emit gestureChanged();
}

void ClipGestureController::applySlip() {
    // useClipDrag beginSlipDrag: moving right shows earlier source.
    Gesture& g = m_gesture;
    if (!m_timeline || !m_timeline->root()) return;
    const auto* fresh = m_timeline->documentServiceActive() ? findClipInRoot(g.rootBefore, g.clipId) : m_timeline->findSchemaClip(g.clipId);
    if (!fresh) return;
    const double wantedIn = g.inAtStart - (g.lastX - g.startX + m_view->scrollLeftPx() - g.scrollLeftAtStart) * m_view->msPerPx() * sourceRate(*fresh);
    const double sourceDeltaMs = wantedIn - clipInPointMs(*fresh);
    const auto cap = sourceCap(*fresh);
    g.dragging = true;
    const auto next = resolveDragEdit(QStringLiteral("slipClip"), {{"clipId", g.clipId}, {"sourceDeltaMs", sourceDeltaMs}}, cap);
    if (m_timeline->documentServiceActive()) { setLiveRoot(next); }
    else { setRoot(next); }
}

void ClipGestureController::applySlide() {
    // useClipDrag beginSlideDrag: the store's slideClip with no source lengths.
    Gesture& g = m_gesture;
    if (!m_timeline || !m_timeline->root()) return;
    const auto* fresh = m_timeline->documentServiceActive() ? findClipInRoot(g.rootBefore, g.clipId) : m_timeline->findSchemaClip(g.clipId);
    if (!fresh) return;
    const double wantedMs = g.dragStartMs + (g.lastX - g.startX + m_view->scrollLeftPx() - g.scrollLeftAtStart) * m_view->msPerPx();
    g.dragging = true;
    const double deltaMs = wantedMs - fresh->startMsOr();
    const auto next = resolveDragEdit(QStringLiteral("slideClip"), {{"clipId", g.clipId}, {"deltaMs", deltaMs}});
    if (m_timeline->documentServiceActive()) { setLiveRoot(next); }
    else { setRoot(next); }
}

void ClipGestureController::mouseMoveEvent(QMouseEvent* event) {
    if (m_gesture.kind.isEmpty()) {
        event->ignore();
        return;
    }
    m_gesture.lastX = event->scenePosition().x();
    m_gesture.lastY = event->scenePosition().y();
    m_gesture.alt = event->modifiers().testFlag(Qt::AltModifier);
    if (m_gesture.kind == u"marquee") {
        updateMarquee();
    } else if (m_gesture.kind == u"range") {
        updateRange();
    } else if (m_gesture.kind == u"resize" || m_gesture.kind == u"reorder") {
        m_gesture.dragging = true;
        if (m_gesture.kind == u"reorder") { updateTrackDrag(); }
        else if (m_timeline && m_view) { m_timeline->previewTrackHeight(m_gesture.clipId, resizedTrackHeight(m_gesture)); }
    } else if (m_gesture.kind == u"move") {
        applyMove();
    } else if (m_gesture.kind == u"slip") {
        applySlip();
    } else if (m_gesture.kind == u"slide") {
        applySlide();
    } else if (m_gesture.kind == u"loop") {
        applyLoop();
    } else {
        applyTrim();
    }
    if (m_gesture.dragging && m_gesture.kind != u"resize") { polish(); }
    event->accept();
}

void ClipGestureController::mouseReleaseEvent(QMouseEvent* event) {
    if (m_gesture.kind.isEmpty()) {
        event->ignore();
        return;
    }
    m_gesture.lastX = event->scenePosition().x();
    m_gesture.lastY = event->scenePosition().y();
    finishGesture(true, event->modifiers());
    event->accept();
}

void ClipGestureController::mouseDoubleClickEvent(QMouseEvent* event) {
    if (m_gesture.kind == u"range") {
        event->accept();
        return;
    }
    QQuickItem::mouseDoubleClickEvent(event);
}

void ClipGestureController::mouseUngrabEvent() {
    // Another item took the pointer (or the window lost it): cancel.
    if (!m_gesture.kind.isEmpty()) finishGesture(false, Qt::NoModifier);
}

void ClipGestureController::updatePolish() {
    // Edge auto-scroll, once per frame while the pointer sits in an edge zone.
    if (m_gesture.kind.isEmpty() || m_gesture.kind == u"resize" || !m_gesture.dragging || !m_viewport || !m_view) { return; }
    const auto point = m_viewport->mapFromScene(QPointF(m_gesture.lastX, m_gesture.lastY));
    const double left = m_view->scrollLeftPx();
    const double top = m_view->scrollTopPx();
    if (m_gesture.kind != u"reorder") {
        m_view->setScrollLeftPx(left + m_view->autoScrollSpeed(point.x()));
    }
    if (m_gesture.kind == u"move" || m_gesture.kind == u"marquee" || m_gesture.kind == u"reorder") {
        m_view->setScrollTopPx(top + nt::ui::autoScrollSpeed(point.y(), 0, m_view->viewportHeightPx()));
    }
    if (m_view->scrollLeftPx() == left && m_view->scrollTopPx() == top) { return; }
    if (m_gesture.kind == u"move") { applyMove(); }
    else if (m_gesture.kind == u"trim") { applyTrim(); }
    else if (m_gesture.kind == u"slip") { applySlip(); }
    else if (m_gesture.kind == u"slide") { applySlide(); }
    else if (m_gesture.kind == u"marquee") { updateMarquee(); }
    else if (m_gesture.kind == u"range") { updateRange(); }
    else if (m_gesture.kind == u"loop") { applyLoop(); }
    else if (m_gesture.kind == u"reorder") { updateTrackDrag(); }
    m_autoScrollTimer.start();
}

void ClipGestureController::dropGesture() {
    unsetCursor();
    setKeepMouseGrab(false);
    m_autoScrollTimer.stop();
    if (!m_servicePreview) { clearLive(); }
    if (m_gesture.kind.isEmpty()) return;
    m_gesture = Gesture{};
    if (!m_trimSourceRange.isEmpty()) { m_trimSourceRange.clear(); emit trimSourceRangeChanged(); }
    m_trackDropY = -1;
    m_trackOrder.clear();
    if (!m_rubberBand.isEmpty()) { m_rubberBand.clear(); emit rubberBandChanged(); }
    setSnapGuide(-1);
    if (window() && window()->mouseGrabberItem() == this) ungrabMouse();
    emit gestureChanged();
}

void ClipGestureController::cancelGesture() {
    if (m_gesture.kind.isEmpty()) return;
    const Gesture g = m_gesture;
    dropGesture();
    if (g.kind == u"range") {
        m_musicSelection->set(g.rangeTrackAtStart, g.rangeStartAtStart, g.rangeEndAtStart);
        setSectionRange(g.sectionRangeAtStart);
        return;
    }
    if (m_timeline && g.kind == u"resize" && g.generation == m_timeline->documentGeneration()) {
        m_timeline->previewTrackHeight(g.clipId, g.trackHeightAtStart);
    }
    if (m_timeline && g.dragging && g.kind != u"resize" && g.kind != u"reorder" && g.kind != u"marquee" && g.generation == m_timeline->documentGeneration()) {
        m_timeline->replaceRoot(g.rootBefore);
    }
}

void ClipGestureController::finishGesture(bool completed, Qt::KeyboardModifiers modifiers) {
    unsetCursor();
    setKeepMouseGrab(false);
    m_autoScrollTimer.stop();
    if (m_timeline && m_gesture.generation != m_timeline->documentGeneration()) {
        dropGesture();
        return;
    }
    Gesture g = m_gesture;
    m_gesture = Gesture{};
    if (!m_trimSourceRange.isEmpty()) { m_trimSourceRange.clear(); emit trimSourceRangeChanged(); }
    if (g.kind == u"range") {
        if (window() && window()->mouseGrabberItem() == this) { ungrabMouse(); }
        if (g.rangeHeld) {
            // The double-click's release: the clip's span stays selected.
        } else if (!completed) {
            m_musicSelection->set(g.rangeTrackAtStart, g.rangeStartAtStart, g.rangeEndAtStart);
            setSectionRange(g.sectionRangeAtStart);
        } else {
            // The release's own modifiers decide whether the last edge is free.
            g.alt = modifiers & Qt::AltModifier;
            m_gesture = g;
            updateRange();
            const bool dragged = m_gesture.dragging;
            m_gesture = Gesture{};
            if (!dragged) {
                // A click clears the range. On empty space it also parks the playhead, as a click
                // on an empty lane does. On a clip it does not, or the playhead would take the
                // second press of a double-click.
                m_musicSelection->clear();
                setSectionRange({});
                m_rangeClickClip = g.rangeClipId;
                m_rangeClick.start();
                if (m_clock && g.rangeClipId.isEmpty()) {
                    const double time = std::round(std::max(0.0, laneMsAt(g.startX)));
                    m_clock->seek(m_timeline->durationMs() > 0 ? std::min(time, m_timeline->durationMs()) : time);
                }
            }
        }
        emit gestureChanged();
        return;
    }
    if (g.kind == u"marquee") {
        const bool click = !g.dragging || m_rubberBand.value("width").toDouble() <= nt::ui::DRAG_THRESHOLD_PX;
        if (!m_rubberBand.isEmpty()) { m_rubberBand.clear(); emit rubberBandChanged(); }
        if (completed && click && !g.additiveSelection && m_timeline && m_timeline->root() &&
            !trackLockedInDoc(*m_timeline->root(), g.clipId)) {
            const auto gap = findGapInDoc(*m_timeline->root(), g.clipId, g.laneStart.x() * m_view->msPerPx());
            if (gap) {
                m_selectedGap = {{"trackId", g.clipId}, {"startMs", gap->startMs}, {"endMs", gap->endMs}};
                emit selectionChanged();
            }
        }
        if (window() && window()->mouseGrabberItem() == this) { ungrabMouse(); }
        emit gestureChanged();
        return;
    }
    if (g.kind == u"resize" || g.kind == u"reorder") {
        const auto order = m_trackOrder;
        m_trackOrder.clear();
        m_trackDropY = -1;
        if (window() && window()->mouseGrabberItem() == this) { ungrabMouse(); }
        emit gestureChanged();
        // The edit below records the change from the starting height.
        if (g.kind == u"resize" && m_timeline) { m_timeline->previewTrackHeight(g.clipId, g.trackHeightAtStart); }
        if (completed && g.dragging && m_timeline && m_view) {
            if (g.kind == u"resize") {
                const double height = resizedTrackHeight(g);
                if (height != g.trackHeightAtStart) {
                    m_timeline->applyEdit("setTrackHeight", {{"trackId", g.clipId}, {"heightPx", height}});
                }
            } else if (!order.isEmpty()) {
                m_timeline->applyEdit("reorderTracks", {{"orderedIds", QJsonArray::fromStringList(order)}});
            }
        }
        return;
    }
    if (m_timeline && m_timeline->documentServiceActive() && g.dragging) {
        if (completed) {
            g.alt = modifiers & Qt::AltModifier;
            m_gesture = g;
            if (g.kind == u"move") { applyMove(); }
            else if (g.kind == u"trim") { applyTrim(); }
            else if (g.kind == u"slip") { applySlip(); }
            else if (g.kind == u"slide") { applySlide(); }
            g = std::exchange(m_gesture, Gesture{});
            if (!m_trimSourceRange.isEmpty()) { m_trimSourceRange.clear(); emit trimSourceRangeChanged(); }
            if (!g.serviceEdit.isEmpty() && m_liveRoot && m_liveRoot != g.rootBefore) {
                QJsonArray edits{QJsonObject{{"name", g.serviceEdit}, {"payload", g.servicePayload}}};
                auto after = m_liveRoot;
                const bool insert = modifiers & (Qt::ControlModifier | Qt::MetaModifier);
                const QString mode = insert ? QStringLiteral("insert") : m_dropMode;
                if (g.serviceEdit == u"altDragCopy" && mode != m_dropMode) {
                    auto payload = g.servicePayload;
                    payload.insert("mode", mode);
                    after = resolveEditRoot(g.serviceEdit, payload, {}, g.rootBefore);
                    if (after) { edits[0] = QJsonObject{{"name", g.serviceEdit}, {"payload", payload}}; }
                } else if (g.kind == u"move" && mode != u"overlap" && g.serviceEdit != u"altDragCopy") {
                    const QString dropEdit = QStringLiteral("resolveDropAction");
                    const bool multi = g.serviceEdit == u"moveSelectedClips";
                    const auto ids = QJsonArray::fromStringList(multi ? g.selectionAtStart : QStringList{g.clipId});
                    const auto drop = editPayload({{"selectedIds", ids}, {"mode", mode}});
                    const auto dropped = resolveEditRoot(dropEdit, drop, {}, after);
                    if (dropped && dropped != after) {
                        edits.append(QJsonObject{{"name", dropEdit}, {"payload", drop}});
                        after = dropped;
                        m_gesture = g;
                        setLiveRoot(after);
                        m_gesture = Gesture{};
                    }
                }
                const QPointer<TimelineModel> timeline(m_timeline);
                const QPointer<ClipGestureController> controller(this);
                m_servicePreview = true;
                const auto token = m_timeline->applyServiceGesture(edits, tr("Move clips"), g.rootBefore, after,
                    [controller, timeline] {
                        if (controller && controller->m_timeline == timeline) {
                            controller->m_servicePreview = false;
                            controller->clearLive();
                        }
                    });
                if (!token) { m_servicePreview = false; }
            }
            selectEditPoint(g);
        }
        if (!m_servicePreview) { clearLive(); }
        setSnapGuide(-1);
        if (window() && window()->mouseGrabberItem() == this) { ungrabMouse(); }
        emit gestureChanged();
        return;
    }
    if (g.kind == u"move" && g.dragging && completed) {
        // The last position, then the drop (Ctrl/Cmd on release forces insert).
        m_gesture = g;
        applyMove();
        m_gesture = Gesture{};
        flushLive();
        const bool multi = m_selection.contains(g.clipId) && m_selection.size() > 1;
        const bool insert = modifiers & (Qt::ControlModifier | Qt::MetaModifier);
        const QString mode = insert ? QStringLiteral("insert") : m_dropMode;
        const QStringList movedIds = multi ? m_selection : QStringList{g.clipId};
        if (g.copyOnDrag) {
            const auto* primary = m_timeline ? m_timeline->findSchemaClip(g.clipId) : nullptr;
            const auto edit = nt::app::findEdit("altDragCopy");
            if (primary && edit && g.rootBefore) {
                auto payload = targetingPayload();
                payload.insert("clipId", g.clipId);
                payload.insert("selectedIds", QJsonArray::fromStringList(g.selectionAtStart));
                payload.insert("deltaMs", primary->startMsOr() - g.dragStartMs);
                payload.insert("toTrackId", primary->trackIdOr());
                payload.insert("linked", m_linked);
                payload.insert("mode", mode);
                const auto after = edit(g.rootBefore, payload).root;
                m_timeline->replaceRoot(after ? after : g.rootBefore);
            }
        } else {
            setRoot(resolveEditRoot(QStringLiteral("resolveDropAction"),
                                    {{"selectedIds", QJsonArray::fromStringList(movedIds)}, {"mode", mode}}));
        }
    }
    if (g.kind == u"trim" && g.dragging && completed) {
        flushLive();
    }
    if (g.kind == u"loop" && g.dragging && completed) {
        m_gesture = g;
        applyLoop();
        m_gesture = Gesture{};
    }
    clearLive();
    setSnapGuide(-1);
    if (!m_timeline) return;
    if (g.dragging && completed) {
        static const QHash<QString, QString> names{{QStringLiteral("move"), QStringLiteral("Move clips")},
                                                   {QStringLiteral("trim"), QStringLiteral("Trim clip")},
                                                   {QStringLiteral("slip"), QStringLiteral("Slip clip")},
                                                   {QStringLiteral("slide"), QStringLiteral("Slide clip")},
                                                   {QStringLiteral("loop"), QStringLiteral("Loop clip")}};
        m_timeline->commitRoot(names.value(g.kind), g.rootBefore, m_timeline->root());
        selectEditPoint(g);
    } else if (g.dragging) {
        // Cancelled: back to the state at the press, with no entry.
        m_timeline->replaceRoot(g.rootBefore);
    } else if (g.kind == u"move" && completed && m_tool != u"trackSelect" && m_tool != u"trackSelectBackward") {
        // A track-select tool chose the selection at the press.
        clickSelect(g.clipId, modifiers);
        // A click on the incoming transition's wedge selects the transition, which sits at the clip's start.
        if (m_selection == QStringList{g.clipId}) {
            if (const auto* clip = m_timeline->findSchemaClip(g.clipId)) {
                const double intoClipMs = laneMsAt(g.startX) - clip->startMsOr();
                const double transDur = clip->transitionIn()
                    ? nt::schema::toJson_ClipTransition(clip->transitionIn()->get()).toObject().value(u"durationMs").toDouble()
                    : clip->extras.value(u"transitionIn").toObject().value(u"durationMs").toDouble();
                if (intoClipMs >= 0 && intoClipMs < transDur) {
                    selectEdit(g.clipId, QStringLiteral("start"));
                }
            }
        }
    } else if (completed) {
        selectEditPoint(g);
    }
    if (window() && window()->mouseGrabberItem() == this) ungrabMouse();
    emit gestureChanged();
}

// useClipTrim handleTrimPointerEnd: the edge just handled is the edit point
// for E and the keyboard trims, whether the press dragged it or only clicked.
void ClipGestureController::selectEditPoint(const Gesture& g) {
    if (g.edge.isEmpty()) return;
    // The Ripple and Rolling tools select in trim mode. The Selection tool keeps one plain edit point.
    if (m_tool == u"ripple" || m_tool == u"roll") {
        m_trimMode->selectEdge(g.clipId, g.edge == u"end", g.mode, g.shiftAtPress, g.dragging);
        return;
    }
    m_trimMode->leave();
    m_selectedEdit = {{"clipId", g.clipId}, {"edge", g.edge}};
    emit selectionChanged();
}

bool ClipGestureController::selectGapAt(const QString& trackId, double timeMs) {
    if (!m_timeline || !m_timeline->root() || trackLockedInDoc(*m_timeline->root(), trackId)) { return false; }
    const auto gap = findGapInDoc(*m_timeline->root(), trackId, timeMs);
    if (!gap) { return false; }
    writeSelection({});
    m_selectedEdit.clear();
    m_selectedGap = {{"trackId", trackId}, {"startMs", gap->startMs}, {"endMs", gap->endMs}};
    emit selectionChanged();
    return true;
}

void ClipGestureController::selectEdit(const QString& clipId, const QString& edge) {
    m_selectedEdit = {{"clipId", clipId}, {"edge", edge}};
    emit selectionChanged();
}

QVariantMap ClipGestureController::editPointAt(const QString& id, const QString& edge) const {
    if (!m_timeline || !m_timeline->root()) { return {}; }
    const auto* clip = m_timeline->findSchemaClip(id);
    if (!clip) { return {}; }
    const bool in = edge == u"start";
    const double cut = in ? clip->startMsOr() : clipEndMs(*clip);
    QString neighbour;
    for (const auto& box : m_timeline->root()->clips) {
        const auto& c = box.get();
        if (c.trackIdOr() == clip->trackIdOr() && !isGroupClip(c) && std::abs((in ? clipEndMs(c) : c.startMsOr()) - cut) < 1) {
            neighbour = c.id;
            break;
        }
    }
    return {{"leftId", in ? neighbour : id}, {"rightId", in ? id : neighbour}};
}

void ClipGestureController::clickSelect(const QString& id, Qt::KeyboardModifiers modifiers) {
    setSectionRange({});
    QStringList next = m_selection;
    if (modifiers & Qt::ShiftModifier) {
        if (!next.contains(id)) next.append(id);
    } else if (modifiers & (Qt::ControlModifier | Qt::MetaModifier)) {
        if (next.contains(id)) {
            next.removeAll(id);
        } else {
            next.append(id);
        }
    } else {
        next = {id};
    }
    setSelection(next);
}

bool ClipGestureController::nudge(const char* units, double amount, bool merge) {
    if (m_selection.isEmpty() || !m_timeline || !m_timeline->root()) return false;
    const auto before = m_timeline->root();
    const QString name = QStringLiteral("nudge");
    const QJsonObject payload{{"clipId", m_selection.first()}, {"selectedIds", QJsonArray::fromStringList(m_selection)},
                              {QLatin1String(units), amount}};
    if (m_timeline->documentServiceActive()) {
        return m_timeline->applyEdit(name, editPayload(payload)) != 0;
    }
    const auto next = resolveEditRoot(name, payload);
    m_timeline->commitRoot(QStringLiteral("Nudge clips"), before, next, NUDGE_MERGE_ID, merge);
    return true;
}

bool ClipGestureController::trimEditPoint(double edgeTargetMs, bool merge) {
    if (!m_timeline || !m_timeline->root() || m_selectedEdit.isEmpty()) return false;
    const QString id = m_selectedEdit.value("clipId").toString();
    const auto before = m_timeline->root();
    const auto* target = m_timeline->findSchemaClip(id);
    if (!target) return false;
    QString name;
    QJsonObject payload;
    std::optional<double> sourceDuration;
    const bool ripple = m_rippleMode || m_tool == u"ripple";
    if (m_selectedEdit.value("edge").toString() == u"start") {
        const double deltaMs = target->startMsOr() - edgeTargetMs;
        if (m_tool == u"roll") {
            // Rolling the cut later grows the left neighbour's end: its source caps the roll.
            const auto* n = findRollNeighbourInDoc(*before, *target, QStringLiteral("start"));
            sourceDuration = n ? sourceCap(*n) : std::nullopt;
            name = QStringLiteral("rollClipEdge");
            payload = {{"clipId", id}, {"edge", "start"}, {"deltaMs", -deltaMs}};
        } else {
            name = ripple ? QStringLiteral("rippleTrimClipStart") : QStringLiteral("trimClipStart");
            payload = {{"clipId", id}, {"deltaMs", deltaMs}};
        }
    } else {
        const double deltaMs = edgeTargetMs - clipEndMs(*target);
        sourceDuration = sourceCap(*target);
        payload = {{"clipId", id}, {"deltaMs", deltaMs}};
        if (m_tool == u"roll") {
            name = QStringLiteral("rollClipEdge");
            payload.insert("edge", "end");
        } else {
            name = ripple ? QStringLiteral("rippleTrimClipEnd") : QStringLiteral("trimClipEnd");
        }
    }
    if (m_timeline->documentServiceActive()) {
        return m_timeline->applyEdit(name, editPayload(payload, sourceDuration)) != 0;
    }
    const auto next = resolveEditRoot(name, payload, sourceDuration);
    m_timeline->commitRoot(QStringLiteral("Trim clip"), before, next, TRIM_KEY_MERGE_ID, merge);
    return true;
}

QString ClipGestureController::resolveKeyAction(int key, const QString& text, int modifiers) const {
    if (Qt::KeyboardModifiers(modifiers).testFlag(Qt::MetaModifier)) { return {}; }
    return resolveTimelineAction(domKey(key, text, modifiers), keymap());
}

bool ClipGestureController::handleKey(int key, const QString& text, int modifiers, bool autoRepeat) {
    if (!m_timeline || Qt::KeyboardModifiers(modifiers).testFlag(Qt::MetaModifier)) { return false; }
    if (m_gesture.kind.isEmpty() && m_trimMode->handleKey(key, modifiers, autoRepeat)) { return true; }
    const QVariantMap context{{"autoRepeat", autoRepeat}};
    const QString action = resolveTimelineAction(domKey(key, text, modifiers), keymap());
    // A preset's key means that action alone, even when the action refuses.
    if (!action.isEmpty()) { return runAction(action, context); }
    auto mods = Qt::KeyboardModifiers(modifiers) & (Qt::ControlModifier | Qt::MetaModifier | Qt::ShiftModifier | Qt::AltModifier);
    const QKeySequence sequence(QKeyCombination(mods, static_cast<Qt::Key>(unshiftedKey(key))));
    for (const auto& extension : nt::wiring::keyActions()) {
        if (extension.defaultKeys.contains(sequence) && !presetBindsAction(keymap(), extension.name)) {
            return runAction(extension.name, context);
        }
    }
    return false;
}

bool ClipGestureController::runAction(const QString& action, const QVariantMap& context) {
    if (!m_timeline || action.isEmpty()) { return false; }
    if (m_gesture.kind.isEmpty() && m_trimMode->interceptAction(action, context)) { return true; }
    if (runBuiltinAction(action, context.value("autoRepeat").toBool(), context)) { return true; }
    for (const auto& extension : nt::wiring::keyActions()) {
        if (extension.name == action) { return extension.handler(*this, context); }
    }
    return false;
}

bool ClipGestureController::runBuiltinAction(const QString& action, bool autoRepeat, const QVariantMap& context) {
    // A key ends the gesture first: Escape cancels it and stops there; any
    // other command cancels it and runs on the press state, so the history
    // never interleaves with an open gesture.
    if (!m_gesture.kind.isEmpty()) {
        cancelGesture();
        if (action == u"escape") return true;
    }
    if (m_clock) {
        if (action == u"shuttleBack" || action == u"shuttleForward") {
            m_clock->shuttle(action == u"shuttleBack" ? -1 : 1);
            return true;
        }
        if (action == u"shuttleStop") {
            m_clock->shuttleStop();
            return true;
        }
        if (action == u"toggleLoop") {
            if (!autoRepeat) { m_clock->setLoop(!m_clock->loop()); }
            return true;
        }
        if (action == u"playInToOut") {
            if (!autoRepeat) { m_clock->playInToOut(); }
            return true;
        }
        if (action == u"stepFrameBack" || action == u"stepFrameForward" ||
            action == u"stepFramesBack" || action == u"stepFramesForward") {
            if (!m_clock->playing()) {
                const double frameMs = 1000.0 / std::max(1.0, m_timeline->fps());
                const int direction = (action.endsWith(u"Back") ? -1 : 1) *
                                      (action.startsWith(u"stepFrames") ? 5 : 1);
                const double target = (std::round(playheadMs() / frameMs) + direction) * frameMs;
                // The sequence can run past its last clip: the tail stays reachable.
                m_clock->seek(std::clamp(target, 0.0, m_timeline->contentEndMs()));
            }
            return true;
        }
    }
    const auto beforeRoot = m_timeline->root();
    const bool scoped = context.contains("clipIds") &&
        (action == u"splitAtPlayhead" || action == u"duplicate" || action == u"deleteSelected");
    const QStringList actionSelection = scoped ? context.value("clipIds").toStringList() : m_selection;
    const IdSet selected(actionSelection.begin(), actionSelection.end());
    if (m_keymapContext == u"music") {
        if ((action == u"paste" || action == u"pasteInsert") && hasMusicSectionClipboard()) { return editMusicSection(QStringLiteral("paste")); }
        if (!m_sectionRange.isEmpty() && context.value("kind").toString() != u"clip") {
            if (action == u"copy" || action == u"cut" || action == u"duplicate") { return editMusicSection(action); }
            if (action == u"deleteSelected" || action == u"rippleDeleteSelected") { return editMusicSection(QStringLiteral("delete")); }
        }
    }
    static const QSet<QString> clipboardActions{"copy", "cut", "paste", "pasteInsert", "duplicate", "duplicateWithGap",
                                                "groupClips", "ungroupClips"};
    if (clipboardActions.contains(action)) {
        if (action == u"paste" || action == u"pasteInsert") {
            if (!nt::edit::clipboard::hasClipboardClips()) { return false; }
        } else if (actionSelection.isEmpty() || (action == u"groupClips" && actionSelection.size() < 2)) { return false; }
        auto payload = targetingPayload();
        payload.insert("selectedIds", QJsonArray::fromStringList(actionSelection));
        payload.insert("atMs", playheadMs());
        payload.insert("mode", m_dropMode);
        payload.insert("linked", m_linked);
        if (m_timeline->documentServiceActive()) {
            if (action == u"copy") {
                nt::edit::clipboard::applyClipboardEditTyped(action, beforeRoot, payload);
                return true;
            }
            if (action == u"cut") {
                // Capture selected rows in this client. The service only sees the deletion.
                auto deletePayload = payload;
                deletePayload.remove("atMs");
                deletePayload.remove("mode");
                if (!m_timeline->applyEdit("deleteClips", deletePayload)) { return false; }
                nt::edit::clipboard::applyClipboardEditTyped(QStringLiteral("copyForCut"), beforeRoot, payload);
                return true;
            }
            if (action == u"paste" || action == u"pasteInsert") {
                payload.insert("clips", nt::edit::clipboard::clipboardSnapshot());
                payload.remove("selectedIds");
                payload.remove("linked");
            }
            if (action == u"duplicate" || action == u"duplicateWithGap") { payload.remove("atMs"); }
        }
        const bool changed = m_timeline->applyEdit(action, payload);
        if (changed && (action == u"paste" || action == u"pasteInsert" || action == u"duplicate" ||
                        action == u"duplicateWithGap" || action == u"groupClips")) {
            IdSet old;
            if (beforeRoot) {
                for (const auto& box : beforeRoot->clips) { old.insert(box->id); }
            }
            QStringList added;
            if (const auto& afterRoot = m_timeline->root()) {
                for (const auto& box : afterRoot->clips) {
                    if (!old.contains(box->id)) { added.append(box->id); }
                }
            }
            if (!added.isEmpty()) { setSelection(added); }
        } else if (changed && action == u"ungroupClips") { setSelection({}); }
        return true;
    }
    if (action == u"pasteAttributes") {
        const auto source = nt::edit::clipboard::firstClipboardClip();
        if (!source || m_selection.isEmpty() || !beforeRoot) { return false; }
        QVariantList targets;
        for (const auto& box : beforeRoot->clips) {
            if (selected.contains(box->id)) { targets.append(box->toJson().toVariantMap()); }  // json-boundary: pasteAttributes dialog takes clip maps
        }
        emit pasteAttributesRequested(source->toVariantMap(), targets);
        return true;
    }
    if (m_view && (action == u"liftRange" || action == u"extractRange" ||
                   action == u"rippleTrimPrevToPlayhead" || action == u"rippleTrimNextToPlayhead")) {
        const bool range = action == u"liftRange" || action == u"extractRange";
        double start = m_view->rangeInMs();
        double end = m_view->rangeOutMs();
        if (range) {
            if (start < 0 || end < 0) { return false; }
        } else {
            if (!beforeRoot) { return false; }
            const auto targets = targetedTrackIdsInDoc(*beforeRoot, nt::targeting::TrackTargeting::current().state());
            const bool forward = action == u"rippleTrimNextToPlayhead";
            const double now = playheadMs();
            std::optional<double> neighbour;
            for (const auto& box : beforeRoot->clips) {
                const auto& c = box.get();
                if (isGroupClip(c) || !targets.contains(c.trackIdOr())) { continue; }
                for (const double edge : {c.startMsOr(), clipEndMs(c)}) {
                    if ((forward ? edge - now : now - edge) <= 1) { continue; }
                    if (!neighbour || std::abs(edge - now) < std::abs(*neighbour - now)) { neighbour = edge; }
                }
            }
            if (!neighbour) { return false; }
            start = forward ? now : *neighbour;
            end = forward ? *neighbour : now;
        }
        auto payload = targetingPayload();
        payload.insert("startMs", start);
        payload.insert("endMs", end);
        payload.insert("ripple", action != u"liftRange");
        if (range) {
            // The Text panel's cut of words adds short fades at the speech edges (edit/SpeechJoins.h).
            for (const char* key : {"joinFadeMs", "joinFadeTrackIds"}) {
                if (context.contains(key)) {
                    const QVariant raw = context.value(key);
                    const QVariant unwrapped = raw.metaType() == QMetaType::fromType<QJSValue>() ? raw.value<QJSValue>().toVariant() : raw;
                    payload.insert(key, QJsonValue::fromVariant(unwrapped));
                }
            }
        }
        m_timeline->applyEdit("removeRange", payload);
        if (range) { m_view->clearRange(); }
        if (m_clock && (range || action == u"rippleTrimPrevToPlayhead")) { m_clock->seek(start); }
        return true;
    }
    if (action == u"deleteSelected" || action == u"rippleDeleteSelected") {
        if (!scoped && actionSelection.isEmpty() && !m_selectedGap.isEmpty()) {
            auto payload = targetingPayload();
            payload.insert("trackId", m_selectedGap.value("trackId").toString());
            payload.insert("timeMs", m_selectedGap.value("startMs").toDouble());
            m_timeline->applyEdit("closeGapAt", payload);
            m_selectedGap.clear();
            emit selectionChanged();
            return true;
        }
        if (actionSelection.isEmpty() || !beforeRoot) return false;
        const bool ripple = action == u"rippleDeleteSelected" || (!scoped && m_rippleMode);
        const QString name = ripple ? QStringLiteral("rippleDeleteSelected") : QStringLiteral("deleteSelected");
        const QJsonObject payload{{"selectedIds", QJsonArray::fromStringList(actionSelection)}};
        if (m_timeline->documentServiceActive()) { return m_timeline->applyEdit(name, editPayload(payload)) != 0; }
        const auto next = resolveEditRoot(name, payload);
        m_timeline->commitRoot(ripple ? QStringLiteral("Ripple delete") : QStringLiteral("Delete clips"), beforeRoot, next);
        return true;
    }
    if (action == u"splitAtPlayhead" || action == u"cutAllTracks") {
        if (!beforeRoot) { return true; }
        // Read before the commit: the commit prunes the split clips' ids.
        const QStringList selection = actionSelection;
        const double timeMs = playheadMs();
        QStringList requested = action == u"cutAllTracks" ? QStringList{} : selection;
        if (scoped) {
            requested.removeIf([&](const QString& id) {
                const auto* clip = m_timeline->findSchemaClip(id);
                return !clip || timeMs <= clip->startMsOr() || timeMs >= clipEndMs(*clip);
            });
            if (requested.isEmpty()) { return true; }
        }
        if (!scoped && action == u"splitAtPlayhead" && requested.isEmpty()) {
            const auto tracks = targetedTrackIdsInDoc(*beforeRoot, nt::targeting::TrackTargeting::current().state());
            for (const auto& box : beforeRoot->clips) {
                if (tracks.contains(box->trackIdOr())) { requested.append(box->id); }
            }
            if (requested.isEmpty()) { return true; }
        }
        const QString name = QStringLiteral("splitSelectedAtPlayhead");
        const QJsonObject payload{{"timeMs", timeMs}, {"selectedIds", QJsonArray::fromStringList(requested)}};
        if (m_timeline->documentServiceActive()) { return m_timeline->applyEdit(name, editPayload(payload)) != 0; }
        const auto nextRoot = resolveEditRoot(name, payload);
        // Recover the right halves on tracks whose originals were replaced by the split.
        IdSet oldIds;
        IdSet newIds;
        for (const auto& box : nextRoot->clips) { newIds.insert(box->id); }
        IdSet splitTracks;
        for (const auto& box : beforeRoot->clips) {
            oldIds.insert(box->id);
            if (!newIds.count(box->id)) { splitTracks.insert(box->trackIdOr()); }
        }
        QStringList rightHalfIds;
        for (const auto& box : nextRoot->clips) {
            if (!oldIds.count(box->id) && splitTracks.count(box->trackIdOr()) && box->startMsOr() == timeMs) {
                rightHalfIds.append(box->id);
            }
        }
        m_timeline->commitRoot(QStringLiteral("Split"), beforeRoot, nextRoot);
        // The halves have new ids: keep the next split on the same clips.
        if (action == u"splitAtPlayhead" && !selection.isEmpty() && !rightHalfIds.isEmpty()) {
            QStringList next;
            for (const QString& id : selection) {
                if (newIds.count(id)) { next.append(id); }
            }
            next.append(rightHalfIds);
            setSelection(next);
        }
        return true;
    }
    if (action == u"selectAll") {
        QStringList all;
        if (beforeRoot) {
            for (const auto& box : beforeRoot->clips) { all.append(box->id); }
        }
        setSelection(all);
        return true;
    }
    if (action == u"deselectAll") {
        setSelection({});
        return true;
    }
    if (action == u"escape") {
        setSelection({});
        m_musicSelection->clear();
        setSectionRange({});
        setActiveTool(QStringLiteral("select"));
        return false;  // Escape still closes menus elsewhere.
    }
    if (action.startsWith(u"nudge")) {
        if (m_selection.isEmpty() || !beforeRoot) return false;
        const double direction = action.startsWith(u"nudgeLeft") ? -1 : 1;
        if (m_keymapContext == u"music") {
            const double step = musicGridStepMs(*beforeRoot, m_view->gridDivision(), action.endsWith(u"Large"));
            return step <= 0 || nudge("deltaMs", direction * step, autoRepeat);
        }
        if (action.endsWith(u"Large")) {
            return nudge("deltaMs", direction * 1000, autoRepeat);
        }
        return nudge("frames", direction, autoRepeat);
    }
    if (action == u"undo") {
        undo();
        return true;
    }
    if (action == u"redo") {
        redo();
        return true;
    }
    if (action == u"toggleSnap") {
        setSnapEnabled(!m_snapEnabled);
        return true;
    }
    if (action == u"toggleShortcuts") {
        emit shortcutsToggled();
        return true;
    }
    // The in/out range and the markers (TracksRegion.tsx key handler).
    if (m_view && action == u"markIn") {
        m_view->setRangeIn(std::max(0.0, playheadMs()));
        return true;
    }
    if (m_view && action == u"markOut") {
        m_view->setRangeOut(std::max(0.0, playheadMs()));
        return true;
    }
    if (m_view && action == u"markClip") {
        if (!beforeRoot) return false;
        // markClipRange: the span of the selection, else of the clip under
        // the playhead on the topmost targeted (unlocked) track.
        std::vector<const nt::schema::TimelineClip*> marked;
        for (const auto& box : beforeRoot->clips) {
            if (m_selection.contains(box->id)) marked.push_back(&box.get());
        }
        if (marked.empty()) {
            QHash<QString, int> order;
            IdSet locked;
            for (const auto& t : beforeRoot->tracks) {
                order.insert(t->idOr(), static_cast<int>(t->indexOr()));
                if (t->lockedOr()) { locked.insert(t->idOr()); }
            }
            const double at = playheadMs();
            const nt::schema::TimelineClip* top = nullptr;
            for (const auto& box : beforeRoot->clips) {
                const auto& c = box.get();
                if (isGroupClip(c) || locked.count(c.trackIdOr()) || !(c.startMsOr() <= at && at < clipEndMs(c)))
                    continue;
                if (!top || order.value(c.trackIdOr()) < order.value(top->trackIdOr())) top = &c;
            }
            if (top) marked.push_back(top);
        }
        if (marked.empty()) return false;
        double in = marked.front()->startMsOr();
        double out = clipEndMs(*marked.front());
        for (const auto* c : marked) {
            in = std::min(in, c->startMsOr());
            out = std::max(out, clipEndMs(*c));
        }
        m_view->clearRange();
        m_view->setRangeIn(in);
        m_view->setRangeOut(out);
        return true;
    }
    if (m_view && action == u"clearRange") {
        m_view->clearRange();
        return true;
    }
    if (m_view && m_clock && (action == u"goToIn" || action == u"goToOut")) {
        const double target = action == u"goToIn" ? m_view->rangeInMs() : m_view->rangeOutMs();
        if (target < 0) return false;
        m_clock->seek(target);
        return true;
    }
    if (action == u"addMarker") {
        // Holding the key must not stack a marker per repeat.
        if (!autoRepeat) {
            m_timeline->addMarker(playheadMs(),
                                  QStringLiteral("Marker %1").arg(m_timeline->markersJson().size() + 1));
        }
        return true;
    }
    if (m_clock && (action == u"nextMarker" || action == u"prevMarker")) {
        // seekToNeighbour: the nearest marker more than 1 ms away.
        std::vector<double> times;
        for (const QJsonValue& m : m_timeline->markersJson()) times.push_back(m.toObject().value(u"timeMs").toDouble());
        std::sort(times.begin(), times.end());
        const double now = playheadMs();
        std::optional<double> target;
        if (action == u"nextMarker") {
            for (double t : times) {
                if (t > now + 1) {
                    target = t;
                    break;
                }
            }
        } else {
            for (double t : times) {
                if (t < now - 1) target = t;
            }
        }
        if (target) m_clock->seek(*target);
        return true;
    }
    if (action == u"selectTool") {
        setActiveTool(QStringLiteral("select"));
        return true;
    }
    if (action == u"rippleTool") {
        setActiveTool(QStringLiteral("ripple"));
        return true;
    }
    if (action == u"rollTool") {
        setActiveTool(QStringLiteral("roll"));
        return true;
    }
    // TOOL_FOR_ACTION
    static const QHash<QString, QString> toolFor{
        {QStringLiteral("trackSelectTool"), QStringLiteral("trackSelect")},
        {QStringLiteral("trackSelectBackwardTool"), QStringLiteral("trackSelectBackward")},
        {QStringLiteral("slideTool"), QStringLiteral("slide")},
        {QStringLiteral("handTool"), QStringLiteral("hand")},
        {QStringLiteral("zoomTool"), QStringLiteral("zoom")},
        {QStringLiteral("rateStretchTool"), QStringLiteral("rateStretch")},
        {QStringLiteral("cutTool"), QStringLiteral("cut")},
        {QStringLiteral("slipTool"), QStringLiteral("slip")}};
    if (toolFor.contains(action)) {
        setActiveTool(toolFor.value(action));
        return true;
    }
    if (m_view && action == u"zoomSelection") {
        double start = std::numeric_limits<double>::infinity();
        double end = 0;
        for (const auto& clip : m_timeline->timeline().clips) {
            if (selected.contains(QString::fromStdString(clip.id))) {
                start = std::min(start, clip.startMs);
                end = std::max(end, clip.endMs());
            }
        }
        m_view->zoomToRange(start, end);
        return true;
    }
    if (m_view && (action == u"zoomIn" || action == u"zoomOut" || action == u"zoomFit")) {
        if (action == u"zoomFit") {
            m_view->toggleFit();
        } else {
            m_view->zoomBy(action == u"zoomIn" ? nt::ui::ZOOM_IN_FACTOR : nt::ui::ZOOM_OUT_FACTOR, playheadMs());
        }
        return true;
    }
    return false;
}

namespace {

// The media file whose length bounds a clip's source: the audio file of an
// audio clip, else the picture file.
QString sourceFileOf(const nt::Clip& c) {
    if (c.mediaType == nt::MediaType::Audio && !c.audioPath.empty()) return QString::fromStdString(c.audioPath);
    return QString::fromStdString(c.mediaPath);
}

bool hasFiniteSource(const nt::schema::TimelineClip& clip) {
    const QString t = clip.mediaTypeOr();
    return t == u"audio" || t == u"video";
}

// The asset a clip's source belongs to: `currentAssetId`, or for the
// prototype's local files the raw `mediaPath`, else the raw `audioPath` (a
// sound known only by its file).
QString assetKeyOf(const nt::schema::TimelineClip& clip) {
    const QString asset = clip.currentAssetIdOr();
    if (!asset.isEmpty()) return asset;
    const QString media = clip.extras.value(u"mediaPath").toString();
    return media.isEmpty() ? clip.extras.value(u"audioPath").toString() : media;
}

}  // namespace

void ClipGestureController::probeSources(bool all) {
    // Probe each media file once, off the GUI thread (a blocking FFmpeg open).
    if (!m_timeline) return;
    QPointer<ClipGestureController> self(this);
    const quint64 generation = m_probeGeneration;
    for (const auto& c : m_timeline->timeline().clips) {
        // An edit names the clips it touched. The others were probed before.
        if (!all && !m_timeline->clipTouched(QString::fromStdString(c.id))) continue;
        const QString file = sourceFileOf(c);
        if (file.isEmpty() || m_sourceMs.contains(file) || m_probing.contains(file)) continue;
        m_probing.insert(file);
        // The version the probe reads: a result for another one is dropped.
        const QString version = nt::ui::mediaVersionKey(file);
        QThreadPool::globalInstance()->start([self, file, version, generation]() {
            const nt::MediaFacts facts = nt::probeMedia(file.toStdString());
            const double ms = facts.opened && facts.durationSec > 0 ? facts.durationSec * 1000.0 : -1.0;
            QMetaObject::invokeMethod(qApp, [self, file, version, generation, ms]() {
                if (!self || generation != self->m_probeGeneration) return;
                self->m_probing.remove(file);
                if (ms > 0 && nt::ui::mediaVersionKey(file) == version) {
                    self->m_sourceMs.insert(file, ms);
                    self->m_hoverPlanId.clear();
                    emit self->optionsChanged();
                    if (self->m_gesture.kind == u"trim" && self->m_view && self->m_timeline) {
                        if (self->m_gesture.dragging) {
                            self->applyTrim();
                        } else if (const auto* clip = self->m_timeline->findSchemaClip(self->m_gesture.clipId)) {
                            self->updateTrimFeedback(self->m_timeline->root(), *clip, self->m_gesture.edgeMsAtStart, true);
                        }
                    }
                    nt::wiring::rememberSourceDuration(file, version, ms);
                }
            });
        });
    }
}

std::optional<double> ClipGestureController::sourceCap(const nt::schema::TimelineClip& clip) {
    // useClipSourceDuration getSourceCapMs: the resolved length, else
    // fallbackSourceDurationMs (the furthest out-point seen on the asset).
    if (isHoldRemap(clip) || !hasFiniteSource(clip) || !m_timeline) return std::nullopt;
    if (const auto* c = m_timeline->findClip(clip.id)) {
        const auto it = m_sourceMs.constFind(sourceFileOf(*c));
        if (it != m_sourceMs.constEnd()) return it.value();
    }
    const QString asset = assetKeyOf(clip);
    if (asset.isEmpty()) return std::nullopt;
    const double outPoint = clipOutPointMs(clip);
    const double seen = std::max(outPoint, m_observedEnds.value(asset, 0.0));
    m_observedEnds.insert(asset, seen);
    return seen;
}

QString ClipGestureController::shortcutFor(const QString& action) const {
    const auto shortcut = formatActionShortcut(keymap(), action);
    if (!shortcut.isEmpty()) { return shortcut; }
    for (const auto& extension : nt::wiring::keyActions()) {
        if (extension.name == action) {
            for (const auto& key : extension.defaultKeys) {
                if (!presetBindsSequence(keymap(), key)) { return key.toString(QKeySequence::NativeText); }
            }
        }
    }
    return {};

}

bool ClipGestureController::presetUsesKey(const QString& preset, const QKeySequence& sequence) {
    return presetBindsSequence(preset, sequence);
}

QSet<QString> ClipGestureController::availableActions() {
    static const QSet<QString> actions{
        // handleKey
        "escape", "deleteSelected", "rippleDeleteSelected", "splitAtPlayhead", "selectAll", "deselectAll",
        "nudgeLeft", "nudgeRight", "nudgeLeftLarge", "nudgeRightLarge", "undo", "redo", "toggleSnap",
        "toggleShortcuts", "markIn", "markOut", "markClip", "clearRange", "goToIn", "goToOut", "addMarker",
        "nextMarker", "prevMarker", "zoomIn", "zoomOut", "zoomFit", "zoomSelection", "selectTool", "trackSelectTool",
        "trackSelectBackwardTool", "rippleTool", "rollTool", "rateStretchTool", "cutTool", "slipTool", "slideTool",
        "handTool", "zoomTool",
        "copy", "cut", "paste", "pasteInsert", "pasteAttributes", "duplicate", "duplicateWithGap",
        "groupClips", "ungroupClips", "cutAllTracks", "liftRange", "extractRange",
        "rippleTrimPrevToPlayhead", "rippleTrimNextToPlayhead", "shuttleBack", "shuttleStop", "shuttleForward",
        "toggleLoop", "playInToOut", "stepFrameBack", "stepFrameForward", "stepFramesBack", "stepFramesForward",
        // key-only rows: Space in TimelineEditor, and the pointer gestures
        "playPause", "rollCut", "disableSnapping", "insertOnDrop", "selectEditPoint"};
    auto result = actions;
    for (const auto& action : nt::wiring::keyActions()) { result.insert(action.name); }
    return result;
}

QVariantMap ClipGestureController::shortcutSheet() const {
    QJsonObject sheet = nt::edit::shortcutSheet(keymap());
    QJsonArray groups;
    QSet<QString> listed;
    const auto available = availableActions();
    for (const QJsonValue& g : sheet.value(u"groups").toArray()) {
        QJsonObject group = g.toObject();
        QJsonArray rows;
        for (const QJsonValue& r : group.value(u"rows").toArray()) {
            QJsonObject row = r.toObject();
            const auto id = row.value(u"id").toString();
            listed.insert(id);
            row.insert(QStringLiteral("available"), available.contains(id));
            rows.append(row);
        }
        group.insert(QStringLiteral("rows"), rows);
        groups.append(group);
    }
    for (const auto& action : nt::wiring::keyActions()) {
        if (listed.contains(action.name)) { continue; }
        QJsonArray combos;
        for (const QStringList& keys : actionBindingKeys(keymap(), action.name)) {
            combos.append(QJsonArray::fromStringList(keys));
        }
        if (combos.isEmpty()) {
            for (const auto& key : action.defaultKeys) {
                if (!presetBindsSequence(keymap(), key)) {
                    combos.append(QJsonArray::fromStringList(key.toString(QKeySequence::NativeText).split('+')));
                }
            }
        }
        if (combos.isEmpty()) { continue; }
        const QJsonObject row{{"id", action.name}, {"label", action.label}, {"combos", combos}, {"available", true}};
        const QString title = action.group.isEmpty() ? QStringLiteral("Extensions") : action.group;
        qsizetype index = 0;
        while (index < groups.size() && groups[index].toObject().value(u"title").toString() != title) { ++index; }
        if (index == groups.size()) { groups.append(QJsonObject{{"title", title}, {"rows", QJsonArray{}}}); }
        auto group = groups[index].toObject();
        auto rows = group.value(u"rows").toArray();
        rows.append(row);
        group.insert(QStringLiteral("rows"), rows);
        groups[index] = group;
    }
    sheet.insert(QStringLiteral("groups"), groups);
    return sheet.toVariantMap();
}

double ClipGestureController::sourceCapMs(const QString& id) {
    const auto* clip = m_timeline ? m_timeline->findSchemaClip(id) : nullptr;
    if (!clip) return -1;
    const auto cap = sourceCap(*clip);
    return cap ? *cap : -1;
}

void ClipGestureController::undo() {
    m_trimMode->settle();
    if (m_timeline) m_timeline->undo();
}

void ClipGestureController::redo() {
    m_trimMode->settle();
    if (m_timeline) m_timeline->redo();
}

QString ClipGestureController::clipMediaType(const QString& id) const {
    const auto* clip = m_timeline ? m_timeline->findClip(id) : nullptr;
    if (!clip) { return {}; }
    switch (clip->mediaType) {
    case nt::MediaType::Image: return QStringLiteral("image");
    case nt::MediaType::Video: return QStringLiteral("video");
    case nt::MediaType::Audio: return QStringLiteral("audio");
    case nt::MediaType::Overlay: return QStringLiteral("overlay");
    case nt::MediaType::Text: return QStringLiteral("text");
    case nt::MediaType::Shape: return QStringLiteral("shape");
    case nt::MediaType::Model3d: return QStringLiteral("model3d");
    case nt::MediaType::Group: return QStringLiteral("group");
    case nt::MediaType::Adjustment: return QStringLiteral("adjustment");
    case nt::MediaType::Midi: return QStringLiteral("midi");
    }
    return {};
}

QString ClipGestureController::clipTrack(const QString& id) const {
    const auto* clip = m_timeline ? m_timeline->findClip(id) : nullptr;
    return clip ? QString::fromStdString(clip->trackId) : QString();
}

bool ClipGestureController::hasClip(const QString& id) const {
    return m_timeline && m_timeline->findClip(id);
}

QVariantMap ClipGestureController::clipData(const QString& id) const {
    const nt::Clip* clip = m_timeline ? m_timeline->findClip(id) : nullptr;
    const QJsonObject json = clip ? m_timeline->clipObject(*clip) : QJsonObject{};
    if (clip) { m_timeline->crossing("ClipGesture.clipData", [json] { return json; }); }
    return clip ? json.toVariantMap() : QVariantMap{};
}

QString ClipGestureController::joinClipsReason(const QStringList& ids) const {
    if (!m_timeline || !m_timeline->root() || m_timeline->readOnly()) { return tr("The timeline is read-only."); }
    const DocIndex index(m_timeline->root());
    const auto editable = index.editableTargets(IdSet(ids.begin(), ids.end()), m_linked, false);
    for (const auto& id : ids) { if (!editable.contains(id)) { return tr("Unlock the clip or its linked partner first."); } }
    try {
        joinClipsEdit(m_timeline->root(), {{"clips", QJsonArray::fromStringList(ids)}});
    } catch (const OpError& error) { return QString::fromUtf8(error.what()); }
    return {};
}
QString ClipGestureController::joinSelectedClips() {
    const auto ids = selection();
    if (const auto reason = joinClipsReason(ids); !reason.isEmpty()) { return reason; }
    if (!m_timeline->applyEdit(QStringLiteral("join_clips"), {{"clips", QJsonArray::fromStringList(ids)}})) { return tr("Join failed. Check clip locks and the selection."); }
    QStringList surviving;
    for (const auto& id : ids) { if (m_timeline->findClip(id)) { surviving.append(id); } }
    setSelection(surviving);
    return {};
}

ClipInteractionState::~ClipInteractionState() { detach(); }
void ClipInteractionState::detach() {
    if (m_gestures) { m_gestures->m_clipObservers.remove(m_clipId,this); }
}
void ClipInteractionState::attach() {
    if (m_gestures && !m_clipId.isEmpty()) { m_gestures->m_clipObservers.insert(m_clipId,this); }
    refreshSelection();
    refreshPreview();
    emit subscriptionChanged();
}
void ClipInteractionState::setGestures(ClipGestureController* value) {
    if (m_gestures==value) { return; }
    detach(); m_gestures=value; attach();
}
void ClipInteractionState::setClipId(const QString& value) {
    if (m_clipId==value) { return; }
    detach(); m_clipId=value; attach();
}
void ClipInteractionState::refreshSelection() {
    const bool next=m_gestures && m_gestures->isSelected(m_clipId);
    if (next==m_selected) { return; }
    m_selected=next;
    emit selectedChanged();
}
void ClipInteractionState::refreshPreview() {
    const auto next=m_gestures ? m_gestures->toolPreviewForClip(m_clipId) : QVariantMap{};
    if (next==m_preview) { return; }
    m_preview=next;
    emit toolPreviewChanged();
}
