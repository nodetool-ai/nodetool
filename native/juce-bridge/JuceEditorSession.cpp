#include "JuceEditorSession.h"
#include "JuceInstrument.h"
#include <QByteArray>
#include <QGuiApplication>
#include <algorithm>
#include <cmath>
#include <stdexcept>
#if JUCE_MAC
#include <CoreFoundation/CoreFoundation.h>
#elif JUCE_LINUX || JUCE_BSD || JUCE_WINDOWS
namespace juce::detail { bool dispatchNextMessageOnSystemQueue(bool returnIfNoPendingMessages); }
#endif

namespace nt::jucebridge {
namespace {
constexpr int settleMs = 250;
constexpr int pumpMs = 15;
QString encode(juce::AudioProcessor& processor) {
    juce::MemoryBlock block;
    processor.getStateInformation(block);
    return QString::fromLatin1(QByteArray(static_cast<const char*>(block.getData()),
                                          static_cast<qsizetype>(block.getSize())).toBase64());
}
// Qt's Cocoa dispatcher runs the main CFRunLoop, which also serves JUCE's
// message source. Other platform plugins, such as offscreen, need the pump.
bool needsPump() {
#if JUCE_MAC
    return QGuiApplication::platformName() != QLatin1String("cocoa");
#else
    return true;
#endif
}
}

JuceParameterModel::JuceParameterModel(JuceEditorSession& session)
    : QAbstractListModel(&session), session_(session) {}
int JuceParameterModel::rowCount(const QModelIndex& parent) const {
    return parent.isValid() ? 0 : session_.parameterCount();
}
QVariant JuceParameterModel::data(const QModelIndex& index, int role) const {
    auto* p = index.isValid() ? session_.parameter(index.row()) : nullptr;
    if (!p) { return {}; }
    switch (role) {
    case NameRole: return QString::fromStdString(p->getName(64).toStdString());
    case ValueRole: return static_cast<double>(p->getValue());
    case TextRole: {
        auto text = p->getCurrentValueAsText();
        const auto label = p->getLabel();
        if (label.isNotEmpty() && !text.endsWith(label)) { text << " " << label; }
        return QString::fromStdString(text.toStdString());
    }
    case StepsRole: {
        const int steps = p->getNumSteps();
        return steps > 0 && steps < juce::AudioProcessor::getDefaultNumParameterSteps() ? steps : 0;
    }
    case IndexRole: return index.row();
    default: return {};
    }
}
QHash<int, QByteArray> JuceParameterModel::roleNames() const {
    return {{NameRole, "name"}, {ValueRole, "value"}, {TextRole, "text"}, {StepsRole, "steps"}, {IndexRole, "parameterIndex"}};
}
void JuceParameterModel::changed(int row) {
    const auto at = index(row);
    emit dataChanged(at, at, {ValueRole, TextRole});
}
void JuceParameterModel::reloadAll() {
    if (rowCount() > 0) { emit dataChanged(index(0), index(rowCount() - 1), {ValueRole, TextRole}); }
}

JuceEditorSession::JuceEditorSession(const QString& device, const QString& state, QObject* parent)
    : QObject(parent), device_(device) {
    juce::MessageManager::getInstance()->setCurrentThreadAsMessageThread();
    processor_ = createProcessor(device.toStdString());
    if (!processor_) { throw std::invalid_argument("Unknown JUCE instrument: " + device.toStdString()); }
    const auto bytes = QByteArray::fromBase64(state.toLatin1());
    if (!bytes.isEmpty()) { processor_->setStateInformation(bytes.constData(), static_cast<int>(bytes.size())); }
    state_ = encode(*processor_);
    parameters_ = new JuceParameterModel(*this);  // NOLINT(cppcoreguidelines-owning-memory): parented to this session
    processor_->addListener(this);
    settle_.setSingleShot(true);
    settle_.setInterval(settleMs);
    connect(&settle_, &QTimer::timeout, this, &JuceEditorSession::commit);
    pump_.setInterval(pumpMs);
    connect(&pump_, &QTimer::timeout, this, &JuceEditorSession::pumpMessages);
    if (needsPump()) { pump_.start(); }
}
JuceEditorSession::~JuceEditorSession() {
    settle_.stop();
    pump_.stop();
    destroyEditor();
    processor_->removeListener(this);
    processor_.reset();
}
int JuceEditorSession::parameterCount() const { return processor_->getParameters().size(); }
juce::RangedAudioParameter* JuceEditorSession::parameter(int index) const {
    const auto& all = processor_->getParameters();
    return index >= 0 && index < all.size() ? dynamic_cast<juce::RangedAudioParameter*>(all[index]) : nullptr;
}
bool JuceEditorSession::hasEditor() const { return processor_->hasEditor(); }
juce::AudioProcessorEditor* JuceEditorSession::createEditor() {
    if (!editor_ && processor_->hasEditor()) { editor_.reset(processor_->createEditorAndMakeActive()); }
    return editor_.get();
}
void JuceEditorSession::destroyEditor() {
    if (!editor_) { return; }
    // A host tells the processor first, as JUCE plug-in wrappers do.
    processor_->editorBeingDeleted(editor_.get());
    editor_.reset();
}
void JuceEditorSession::setState(const QString& state) {
    if (state == state_ || state.isEmpty()) { return; }
    const auto bytes = QByteArray::fromBase64(state.toLatin1());
    loading_ = true;
    processor_->setStateInformation(bytes.constData(), static_cast<int>(bytes.size()));
    loading_ = false;
    settle_.stop();
    gestures_ = 0;
    state_ = encode(*processor_);
    parameters_->reloadAll();
}
void JuceEditorSession::beginEdit(int index) {
    if (auto* p = parameter(index)) { p->beginChangeGesture(); }
}
void JuceEditorSession::setParameter(int index, double normalized) {
    auto* p = parameter(index);
    if (!p || !std::isfinite(normalized)) { return; }
    p->setValueNotifyingHost(static_cast<float>(std::clamp(normalized, 0.0, 1.0)));
}
void JuceEditorSession::endEdit(int index) {
    if (auto* p = parameter(index)) { p->endChangeGesture(); }
}
void JuceEditorSession::flush() {
    if (settle_.isActive()) { settle_.stop(); commit(); }
}
void JuceEditorSession::pumpMessages() {
#if JUCE_MAC
    while (CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0, true) == kCFRunLoopRunHandledSource) {}
#else
    for (int i = 0; i < 64 && juce::detail::dispatchNextMessageOnSystemQueue(true); ++i) {}
#endif
}
void JuceEditorSession::audioProcessorParameterChanged(juce::AudioProcessor*, int index, float value) {
    if (loading_) { return; }
    parameters_->changed(index);
    emit parameterChanged(index, static_cast<double>(value));
    if (gestures_ == 0) { settle_.start(); }
}
void JuceEditorSession::audioProcessorParameterChangeGestureBegin(juce::AudioProcessor*, int) {
    if (loading_) { return; }
    ++gestures_;
    settle_.stop();
}
void JuceEditorSession::audioProcessorParameterChangeGestureEnd(juce::AudioProcessor*, int) {
    if (loading_ || gestures_ == 0) { return; }
    if (--gestures_ == 0) { commit(); }
}
void JuceEditorSession::commit() {
    auto next = encode(*processor_);
    if (next == state_) { return; }
    state_ = std::move(next);
    emit stateCommitted(state_);
}

} // namespace nt::jucebridge
