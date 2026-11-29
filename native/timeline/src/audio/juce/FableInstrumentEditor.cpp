#include "FableInstrumentEditor.h"
#include "FableDeviceWindow.h"
#include "audio/NodeJson.h"

using nt::jucebridge::JuceEditorWindows;
using nt::jucebridge::JuceTrackInstrument;

namespace {
const auto windowsName = QStringLiteral("fableEditorWindows");

// Tracks with a FableSynth editor. The window kind is the instrument type.
QHash<QString, JuceTrackInstrument> fableTracks(const TimelineModel& timeline) {
    QHash<QString, JuceTrackInstrument> tracks;
    for (const auto& track : timeline.timeline().tracks) {
        const auto type = nt::audio::nodejson::instrumentType(track.node.get());
        if (nt::fable::fableDevice(type)) { tracks.insert(QString::fromStdString(track.id), {type, {}}); }
    }
    return tracks;
}
} // namespace

JuceEditorWindows* FableInstrumentEditor::windows(TimelineModel& timeline, bool create, bool onDesktop) {
    auto* found = timeline.findChild<JuceEditorWindows*>(windowsName, Qt::FindDirectChildrenOnly);
    if (found || !create) { return found; }
    auto* w = new JuceEditorWindows(onDesktop, &timeline);  // NOLINT(cppcoreguidelines-owning-memory): parented to the timeline
    w->setObjectName(windowsName);
    const auto sync = [model = QPointer<TimelineModel>(&timeline), guard = QPointer<JuceEditorWindows>(w)] {
        if (model && guard) { guard->sync(fableTracks(*model)); }
    };
    QObject::connect(&timeline, &TimelineModel::changed, w, sync);
    QObject::connect(&timeline, &TimelineModel::documentReplaced, w, sync);
    QObject::connect(&timeline, &TimelineModel::timelineIdChanged, w, &JuceEditorWindows::closeAll);
    return w;
}

FableInstrumentEditor::FableInstrumentEditor(QQuickItem* parent) : QQuickItem(parent) {
    connect(this, &FableInstrumentEditor::trackIdChanged, this, &FableInstrumentEditor::windowOpenChanged);
}
FableInstrumentEditor::~FableInstrumentEditor() {
    if (windowsWatch_) { disconnect(windowsWatch_); }
}
void FableInstrumentEditor::setTimeline(TimelineModel* timeline) {
    if (timeline_ == timeline) { return; }
    timeline_ = timeline;
    emit timelineChanged();
    watchWindows();
}
void FableInstrumentEditor::watchWindows() {
    if (windowsWatch_) { disconnect(windowsWatch_); }
    if (auto* w = timeline_ ? windows(*timeline_, false) : nullptr) {
        windowsWatch_ = connect(w, &JuceEditorWindows::openChanged, this, [this](const QString& trackId, bool) {
            if (trackId == trackId_) { emit windowOpenChanged(); }
        });
    }
    emit windowOpenChanged();
}
bool FableInstrumentEditor::windowOpen() const {
    if (!timeline_ || trackId_.isEmpty()) { return false; }
    const auto* w = windows(*timeline_, false);
    return w && w->isOpen(trackId_);
}
bool FableInstrumentEditor::openEditor(const QString& title) {
    if (!timeline_ || trackId_.isEmpty()) { return false; }
    const bool existed = windows(*timeline_, false) != nullptr;
    auto* w = windows(*timeline_, true);
    if (!existed) { watchWindows(); }
    const auto type = fableTracks(*timeline_).value(trackId_).device;
    if (type.isEmpty()) { return false; }
    return w->openContent(trackId_, type, FableDeviceWindow::create(*timeline_, trackId_), title);
}
void FableInstrumentEditor::closeEditor() {
    if (auto* w = timeline_ ? windows(*timeline_, false) : nullptr) { w->close(trackId_); }
}
