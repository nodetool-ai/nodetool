#include "JuceInstrumentEditor.h"
#include <QGuiApplication>
#include <QQuickWindow>
#include <stdexcept>

JuceInstrumentEditor::JuceInstrumentEditor(QQuickItem* parent) : QQuickItem(parent) {}
JuceInstrumentEditor::~JuceInstrumentEditor() {
    releaseEditor();
    session_.reset();
}
void JuceInstrumentEditor::setTimeline(TimelineModel* timeline) {
    if (timeline_ == timeline) { return; }
    timeline_ = timeline;
    emit timelineChanged();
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
    updateEmbedding();
}
void JuceInstrumentEditor::setEmbed(bool embed) {
    if (embed_ == embed) { return; }
    embed_ = embed;
    emit embedChanged();
    updateEmbedding();
}
QAbstractItemModel* JuceInstrumentEditor::parameters() const { return session_ ? session_->parameters() : nullptr; }
void JuceInstrumentEditor::beginEdit(int index) { if (session_ && !readOnly_) { session_->beginEdit(index); } }
void JuceInstrumentEditor::setParameter(int index, double normalized) {
    if (session_ && !readOnly_) { session_->setParameter(index, normalized); }
}
void JuceInstrumentEditor::endEdit(int index) { if (session_ && !readOnly_) { session_->endEdit(index); } }

void JuceInstrumentEditor::rebuild() {
    releaseEditor();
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
    updateEmbedding();
}
void JuceInstrumentEditor::releaseEditor() {
    if (frame_) { disconnect(frame_); }
    if (session_ && session_->editor()) {
        session_->editor()->removeFromDesktop();
        session_->destroyEditor();
    }
    placed_ = {};
    if (embedded_) { embedded_ = false; emit embeddedChanged(); }
}
void JuceInstrumentEditor::updateEmbedding() {
#if JUCE_MAC
    const bool want = embed_ && session_ && session_->hasEditor() && window() && isVisible() &&
                      QGuiApplication::platformName() == QLatin1String("cocoa");
#else
    const bool want = false;
#endif
    if (!want) { releaseEditor(); return; }
    if (embedded_) { followGeometry(); return; }
    auto* editor = session_->createEditor();
    if (!editor) { releaseEditor(); return; }
    // The QQuickWindow's winId is its NSView. The editor peer becomes its subview.
    editor->addToDesktop(0, reinterpret_cast<void*>(window()->winId()));  // NOLINT(performance-no-int-to-ptr): WId is the NSView
    if (!editor->isOnDesktop()) { releaseEditor(); return; }
    editor->setVisible(true);
    setImplicitSize(editor->getWidth(), editor->getHeight());
    embedded_ = true;
    emit embeddedChanged();
    frame_ = connect(window(), &QQuickWindow::afterAnimating, this, &JuceInstrumentEditor::followGeometry);
    followGeometry();
}
void JuceInstrumentEditor::followGeometry() {
    auto* editor = session_ ? session_->editor() : nullptr;
    if (!editor || !embedded_) { return; }
    const auto scene = mapRectToScene(QRectF(0, 0, width(), height())).toAlignedRect();
    if (scene == placed_) { return; }
    placed_ = scene;
    editor->setBounds(scene.x(), scene.y(), scene.width(), scene.height());
}
void JuceInstrumentEditor::itemChange(ItemChange change, const ItemChangeData& value) {
    QQuickItem::itemChange(change, value);
    if (change == ItemSceneChange) { releaseEditor(); updateEmbedding(); }
    if (change == ItemVisibleHasChanged) { updateEmbedding(); }
}
