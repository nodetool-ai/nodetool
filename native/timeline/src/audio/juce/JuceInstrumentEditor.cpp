#include "JuceInstrumentEditor.h"
#include <QJsonObject>
#include "audio/NodeJson.h"
#include <stdexcept>

using nt::jucebridge::JuceEditorWindows;
using nt::jucebridge::JuceTrackInstrument;

namespace {
const auto windowsName = QStringLiteral("juceEditorWindows");

QHash<QString, JuceTrackInstrument> juceTracks(const TimelineModel& timeline) {
    QHash<QString, JuceTrackInstrument> tracks;
    for (const auto& track : timeline.timeline().tracks) {
        const auto* juce = nt::audio::nodejson::juceInstrument(track.node.get());
        if (!juce || juce->typeOr() != u"juce") { continue; }
        tracks.insert(QString::fromStdString(track.id), {juce->deviceOr(), juce->stateOr()});
    }
    return tracks;
}

// Connects the windows to their timeline. Both connections die with the
// windows, which the timeline owns as a Qt child.
void attach(JuceEditorWindows& windows, TimelineModel& timeline) {
    QPointer<TimelineModel> model(&timeline);
    QObject::connect(&windows, &JuceEditorWindows::parameterChanged, &windows,
                     [model](const QString& trackId, int index, double value) {
                         if (model) { (void)model->sendInstrumentParameter(trackId, index, value); }
                     });
    QObject::connect(&windows, &JuceEditorWindows::stateCommitted, &windows,
                     [model](const QString& trackId, const QString& state) {
                         if (!model || model->readOnly()) { return; }
                         for (const auto& track : model->timeline().tracks) {
                             if (QString::fromStdString(track.id) != trackId) { continue; }
                             auto instrument = nt::audio::nodejson::instrumentJson(track.node.get());  // json-boundary: the setTrackInstrument payload takes the instrument JSON
                             if (nt::audio::nodejson::instrumentType(track.node.get()) != u"juce") { return; }
                             instrument.insert(u"state", state);
                             model->applyEdit(QStringLiteral("setTrackInstrument"),
                                              QJsonObject{{"trackId", trackId}, {"instrument", instrument}});
                             return;
                         }
                     });
    const auto sync = [model, w = QPointer<JuceEditorWindows>(&windows)] {
        if (model && w) { w->sync(juceTracks(*model)); }
    };
    QObject::connect(&timeline, &TimelineModel::changed, &windows, sync);
    QObject::connect(&timeline, &TimelineModel::documentReplaced, &windows, sync);
    QObject::connect(&timeline, &TimelineModel::timelineIdChanged, &windows, &JuceEditorWindows::closeAll);
}
}

JuceInstrumentEditor::JuceInstrumentEditor(QQuickItem* parent) : QQuickItem(parent) {
    connect(this, &JuceInstrumentEditor::trackIdChanged, this, &JuceInstrumentEditor::windowOpenChanged);
}
JuceInstrumentEditor::~JuceInstrumentEditor() {
    if (windowsWatch_) { disconnect(windowsWatch_); }
    session_.reset();
}
void JuceInstrumentEditor::setTimeline(TimelineModel* timeline) {
    if (timeline_ == timeline) { return; }
    timeline_ = timeline;
    emit timelineChanged();
    watchWindows();
}
void JuceInstrumentEditor::setDevice(const QString& device) {
    if (device_ == device) { return; }
    device_ = device;
    emit deviceChanged();
    rebuild();
}
void JuceInstrumentEditor::setInstrumentState(const QString& state) {
    if (state_ == state) { return; }
    state_ = state;
    emit instrumentStateChanged();
    if (session_) { session_->setState(state); }
}
void JuceInstrumentEditor::setReadOnly(bool readOnly) {
    if (readOnly_ == readOnly) { return; }
    readOnly_ = readOnly;
    emit readOnlyChanged();
}
QAbstractItemModel* JuceInstrumentEditor::parameters() const { return session_ ? session_->parameters() : nullptr; }
void JuceInstrumentEditor::beginEdit(int index) { if (session_ && !readOnly_) { session_->beginEdit(index); } }
void JuceInstrumentEditor::setParameter(int index, double normalized) {
    if (session_ && !readOnly_) { session_->setParameter(index, normalized); }
}
void JuceInstrumentEditor::endEdit(int index) { if (session_ && !readOnly_) { session_->endEdit(index); } }

JuceEditorWindows* JuceInstrumentEditor::windows(bool create) {
    if (!timeline_) { return nullptr; }
    auto* found = timeline_->findChild<JuceEditorWindows*>(windowsName, Qt::FindDirectChildrenOnly);
    if (found || !create) { return found; }
    auto* windows = new JuceEditorWindows(true, timeline_.data());  // NOLINT(cppcoreguidelines-owning-memory): parented to the timeline
    windows->setObjectName(windowsName);
    attach(*windows, *timeline_);
    watchWindows();
    return windows;
}
void JuceInstrumentEditor::watchWindows() {
    if (windowsWatch_) { disconnect(windowsWatch_); }
    if (auto* w = windows(false)) {
        windowsWatch_ = connect(w, &JuceEditorWindows::openChanged, this, [this](const QString& trackId, bool) {
            if (trackId == trackId_) { emit windowOpenChanged(); }
        });
    }
    emit windowOpenChanged();
}
bool JuceInstrumentEditor::windowOpen() const {
    if (!timeline_ || trackId_.isEmpty()) { return false; }
    const auto* w = timeline_->findChild<JuceEditorWindows*>(windowsName, Qt::FindDirectChildrenOnly);
    return w && w->isOpen(trackId_);
}
bool JuceInstrumentEditor::openEditor(const QString& title) {
    if (trackId_.isEmpty() || device_.isEmpty() || !hasEditor()) { return false; }
    auto* w = windows(true);
    if (session_) { session_->flush(); }
    return w && w->open(trackId_, {device_, state_}, title);
}
void JuceInstrumentEditor::closeEditor() {
    if (auto* w = windows(false)) { w->close(trackId_); }
}

void JuceInstrumentEditor::rebuild() {
    if (session_) { session_->flush(); }
    session_.reset();
    error_.clear();
    if (!device_.isEmpty()) {
        try {
            session_ = std::make_unique<nt::jucebridge::JuceEditorSession>(device_, state_);
        } catch (const std::exception& e) {
            error_ = QString::fromUtf8(e.what());
        }
    }
    if (session_) {
        connect(session_.get(), &nt::jucebridge::JuceEditorSession::parameterChanged, this, [this](int index, double value) {
            if (timeline_ && !trackId_.isEmpty()) { (void)timeline_->sendInstrumentParameter(trackId_, index, value); }
        });
        connect(session_.get(), &nt::jucebridge::JuceEditorSession::stateCommitted, this, [this](const QString& state) {
            state_ = state;
            emit stateCommitted(state);
        });
    }
    emit sessionChanged();
}
