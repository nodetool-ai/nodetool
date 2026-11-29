#pragma once

#include "JuceInstrument.h"
#include <juce_audio_processors/juce_audio_processors.h>
#include <QAbstractListModel>
#include <QObject>
#include <QString>
#include <QTimer>
#include <memory>

namespace nt::jucebridge {

class JuceEditorSession;

// The generic parameter list of one editor session, for the QML fallback panel.
// UI thread only. Owned by its session as a Qt child.
class JuceParameterModel final : public QAbstractListModel {
    Q_OBJECT
public:
    enum Role { NameRole = Qt::UserRole + 1, ValueRole, TextRole, StepsRole, IndexRole };
    explicit JuceParameterModel(JuceEditorSession& session);
    [[nodiscard]] int rowCount(const QModelIndex& parent = {}) const override;
    [[nodiscard]] QVariant data(const QModelIndex& index, int role) const override;
    [[nodiscard]] QHash<int, QByteArray> roleNames() const override;
    void changed(int row);
    void reloadAll();
private:
    JuceEditorSession& session_;  // Owner. Outlives this model.
};

// The GUI copy of a track's JUCE instrument: a processor that the audio thread
// never touches, its optional editor, and the generic parameter list.
// UI thread only. The session makes the UI thread the JUCE message thread.
// Every editor or panel change emits parameterChanged for the audio queue. A
// gesture emits stateCommitted once at its end. A change outside a gesture,
// such as a preset menu, emits stateCommitted after a short pause.
// Destruction removes the editor before the processor, then releases JUCE.
class JuceEditorSession final : public QObject, private juce::AudioProcessorListener {
    Q_OBJECT
public:
    // Throws std::invalid_argument for an unknown device.
    JuceEditorSession(const QString& device, const QString& state, QObject* parent = nullptr);
    ~JuceEditorSession() override;
    JuceEditorSession(const JuceEditorSession&) = delete;
    JuceEditorSession& operator=(const JuceEditorSession&) = delete;

    [[nodiscard]] QString device() const { return device_; }
    [[nodiscard]] QString state() const { return state_; }
    [[nodiscard]] JuceParameterModel* parameters() { return parameters_; }
    [[nodiscard]] int parameterCount() const;
    [[nodiscard]] juce::RangedAudioParameter* parameter(int index) const;
    [[nodiscard]] bool hasEditor() const;
    // Creates the editor without a native peer. Null when the synth has none.
    // The session keeps ownership. Returns the existing editor on a repeat call.
    juce::AudioProcessorEditor* createEditor();
    void destroyEditor();
    [[nodiscard]] juce::AudioProcessorEditor* editor() const { return editor_.get(); }

    // Loads a document state, for example after undo. No signals are emitted.
    void setState(const QString& state);
    // The generic panel edits through the same gesture path as the editor.
    void beginEdit(int index);
    void setParameter(int index, double normalized);
    void endEdit(int index);
    // Commits a pending change outside a gesture now.
    void flush();
    // Runs pending JUCE messages when the Qt event loop does not run them.
    static void pumpMessages();

signals:
    void parameterChanged(int index, double normalized);
    void stateCommitted(const QString& state);

private:
    void audioProcessorParameterChanged(juce::AudioProcessor*, int index, float value) override;
    void audioProcessorChanged(juce::AudioProcessor*, const ChangeDetails&) override {}
    void audioProcessorParameterChangeGestureBegin(juce::AudioProcessor*, int index) override;
    void audioProcessorParameterChangeGestureEnd(juce::AudioProcessor*, int index) override;
    void commit();

    JuceRuntimeLease juce_;
    QString device_;
    QString state_;
    std::unique_ptr<juce::AudioProcessor> processor_;
    std::unique_ptr<juce::AudioProcessorEditor> editor_;  // Destroyed before processor_.
    JuceParameterModel* parameters_ = nullptr;  // Qt child of this session.
    QTimer settle_;
    QTimer pump_;
    int gestures_ = 0;
    bool loading_ = false;
};

} // namespace nt::jucebridge
