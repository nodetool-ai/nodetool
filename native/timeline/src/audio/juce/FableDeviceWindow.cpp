#include "FableDeviceWindow.h"
#include "audio/NodeJson.h"

namespace {
QJsonObject trackInstrument(const TimelineModel& timeline, const QString& trackId) {
    const auto* track = timeline.timeline().findTrack(trackId.toStdString());
    return track ? nt::audio::nodejson::instrumentJson(track->node.get()) : QJsonObject{};  // json-boundary: the instrument is a QML property
}
QString trackInstrumentType(const TimelineModel& timeline, const QString& trackId) {
    const auto* track = timeline.timeline().findTrack(trackId.toStdString());
    return track ? nt::audio::nodejson::instrumentType(track->node.get()) : QString{};
}
} // namespace

std::unique_ptr<FableDeviceWindow> FableDeviceWindow::create(TimelineModel& timeline, const QString& trackId) {
    const auto* device = nt::fable::fableDevice(trackInstrumentType(timeline, trackId));
    if (!device) { return nullptr; }
    return std::make_unique<FableDeviceWindow>(Key{}, timeline, trackId, *device);
}

FableDeviceWindow::FableDeviceWindow(Key, TimelineModel& timeline, QString trackId, const nt::fable::FableDevice& device)
    : timeline_(&timeline), trackId_(std::move(trackId)), device_(&device),
      bank_(std::make_unique<fui::DeviceParameterBank>(device.catalog())), context_(std::make_unique<QObject>()) {
    bank_->load(nt::fable::readValues(*device_, instrument()));
    bank_->onValue = [this](fui::Parameter& p, bool inGesture) { inGesture ? preview(p) : commit(p); };
    bank_->onGesture = [this](fui::Parameter& p, bool starting) { if (!starting) { commit(p); } };
    // The pad names follow the kit at construction.
    const auto current = instrument();
    editor_ = fui::createDeviceEditor(juce::String(device.type.toStdString()), bank_->source(),
                                      [current](int pad) { return juce::String(nt::fable::drumPadName(current, pad).toStdString()); });
    addAndMakeVisible(*editor_);
    setSize(editor_->getWidth(), editor_->getHeight());
    QObject::connect(&timeline, &TimelineModel::changed, context_.get(), [this] { reload(); });
    QObject::connect(&timeline, &TimelineModel::documentReplaced, context_.get(), [this] { reload(); });
}

FableDeviceWindow::~FableDeviceWindow() {
    context_.reset();
    if (previewing_ && timeline_) { timeline_->setDeviceOverride(trackId_, QStringLiteral("instrument"), {}); }
    editor_.reset();
    bank_.reset();
}

void FableDeviceWindow::resized() { editor_->setBounds(getLocalBounds()); }

QJsonObject FableDeviceWindow::instrument() const {
    return timeline_ ? trackInstrument(*timeline_, trackId_) : QJsonObject{};
}

void FableDeviceWindow::reload() {
    const auto current = instrument();
    if (current.value(u"type").toString() != device_->type) { return; }
    bank_->load(nt::fable::readValues(*device_, current));
}

void FableDeviceWindow::preview(fui::Parameter& parameter) {
    const auto* param = device_->find(parameter.pid());
    if (!timeline_ || timeline_->readOnly() || !param) { return; }
    const auto edit = nt::fable::fableEdit(*device_, trackId_, instrument(), *param, parameter.real());
    if (edit.preview.isEmpty()) { return; }
    timeline_->setDeviceOverride(trackId_, QStringLiteral("instrument"), edit.preview);
    previewing_ = true;
}

void FableDeviceWindow::commit(fui::Parameter& parameter) {
    const auto* param = device_->find(parameter.pid());
    if (!timeline_ || !param) { return; }
    const auto instrumentNow = instrument();
    const auto edit = nt::fable::fableEdit(*device_, trackId_, instrumentNow, *param, parameter.real());
    const auto override = QStringLiteral("instrument");
    if (timeline_->readOnly()) {
        if (previewing_) { timeline_->setDeviceOverride(trackId_, override, {}); }
        previewing_ = false;
        reload();
        return;
    }
    // Hold the live value until the next audio plan carries the edit.
    if (previewing_ && !edit.preview.isEmpty()) { timeline_->setDeviceOverride(trackId_, override, edit.preview, true); }
    const bool applied = timeline_->applyEdit(edit.action, edit.payload) != 0;
    if (previewing_ && (!applied || edit.preview.isEmpty())) { timeline_->setDeviceOverride(trackId_, override, {}); }
    previewing_ = false;
    if (!applied) { reload(); }
}
