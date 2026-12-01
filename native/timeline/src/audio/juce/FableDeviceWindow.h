#pragma once

#include "DeviceEditors.h"
#include "FableDevices.h"
#include "model/TimelineModel.h"

#include <QObject>
#include <QPointer>
#include <memory>

// The content of a native fable instrument's editor window: the FableSynth
// device editor over a parameter bank that mirrors one track's instrument.
// UI thread only, which is also the JUCE message thread.
// A control gesture previews through TimelineModel::setDeviceOverride, the
// live path of the native instrument panels, and its end applies one
// undoable `bass.setParams`, `wavetable.setParams` or `setTrackInstrument`
// edit. A change outside a gesture applies one edit at once. Document changes
// (undo, redo, agent edits) load into the bank, except for a parameter in a
// gesture. Owns the bank and the editor. The timeline connections die with
// `context_`, before the bank.
class FableDeviceWindow final : public juce::Component {
public:
    // Null when the track is missing or its instrument has no FableSynth editor.
    static std::unique_ptr<FableDeviceWindow> create(TimelineModel& timeline, const QString& trackId);
    ~FableDeviceWindow() override;
    FableDeviceWindow(const FableDeviceWindow&) = delete;
    FableDeviceWindow& operator=(const FableDeviceWindow&) = delete;

    [[nodiscard]] fui::DeviceEditor& editor() { return *editor_; }
    [[nodiscard]] fui::DeviceParameterBank& bank() { return *bank_; }
    [[nodiscard]] const nt::fable::FableDevice& device() const { return *device_; }
    void reload();
    void resized() override;

    struct Key { explicit Key() = default; };
    FableDeviceWindow(Key, TimelineModel& timeline, QString trackId, const nt::fable::FableDevice& device);

private:
    [[nodiscard]] QJsonObject instrument() const;
    void preview(fui::Parameter& parameter);
    void commit(fui::Parameter& parameter);

    QPointer<TimelineModel> timeline_;
    QString trackId_;
    const nt::fable::FableDevice* device_;
    std::unique_ptr<fui::DeviceParameterBank> bank_;
    std::unique_ptr<fui::DeviceEditor> editor_;
    bool previewing_ = false;
    std::unique_ptr<QObject> context_;
};
