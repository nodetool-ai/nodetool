#pragma once

#include "JuceEditorSession.h"
#include "JuceEditorWindows.h"
#include "model/TimelineModel.h"
#include <QPointer>
#include <QQuickItem>
#include <memory>

// The generic parameter list of a MIDI track's `juce` instrument, and the
// control of its editor window. UI thread only. Owns one JuceEditorSession for
// the current device, without an editor. The synth's own editor opens in a
// top-level JUCE window from the timeline's JuceEditorWindows, which outlives
// this panel. The timeline closes it on track delete, device change, project
// change and app quit. Parameter changes go to
// TimelineModel::sendInstrumentParameter. A finished gesture emits
// stateCommitted for one undoable document edit.
class JuceInstrumentEditor : public QQuickItem {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY timelineChanged)
    Q_PROPERTY(QString trackId MEMBER trackId_ NOTIFY trackIdChanged)
    Q_PROPERTY(QString device READ device WRITE setDevice NOTIFY deviceChanged)
    Q_PROPERTY(QString instrumentState READ instrumentState WRITE setInstrumentState NOTIFY instrumentStateChanged)
    Q_PROPERTY(bool readOnly READ readOnly WRITE setReadOnly NOTIFY readOnlyChanged)
    Q_PROPERTY(QAbstractItemModel* parameters READ parameters NOTIFY sessionChanged)
    Q_PROPERTY(bool ready READ ready NOTIFY sessionChanged)
    Q_PROPERTY(bool hasEditor READ hasEditor NOTIFY sessionChanged)
    Q_PROPERTY(bool windowOpen READ windowOpen NOTIFY windowOpenChanged)
    Q_PROPERTY(QString error READ error NOTIFY sessionChanged)
public:
    explicit JuceInstrumentEditor(QQuickItem* parent = nullptr);
    ~JuceInstrumentEditor() override;
    TimelineModel* timeline() const { return timeline_; }
    void setTimeline(TimelineModel* timeline);
    QString device() const { return device_; }
    void setDevice(const QString& device);
    QString instrumentState() const { return state_; }
    void setInstrumentState(const QString& state);
    bool readOnly() const { return readOnly_; }
    void setReadOnly(bool readOnly);
    QAbstractItemModel* parameters() const;
    bool ready() const { return session_ != nullptr; }
    bool hasEditor() const { return session_ && session_->hasEditor(); }
    bool windowOpen() const;
    QString error() const { return error_; }
    // The generic panel's gesture: begin, any number of values, end.
    Q_INVOKABLE void beginEdit(int index);
    Q_INVOKABLE void setParameter(int index, double normalized);
    Q_INVOKABLE void endEdit(int index);
    // Opens the track's editor window, or raises it. False without an editor.
    Q_INVOKABLE bool openEditor(const QString& title);
    Q_INVOKABLE void closeEditor();

signals:
    void timelineChanged();
    void trackIdChanged();
    void deviceChanged();
    void instrumentStateChanged();
    void readOnlyChanged();
    void sessionChanged();
    void windowOpenChanged();
    void stateCommitted(const QString& state);

private:
    void rebuild();
    nt::jucebridge::JuceEditorWindows* windows(bool create);
    void watchWindows();

    QPointer<TimelineModel> timeline_;
    QString trackId_, device_, state_, error_;
    bool readOnly_ = false;
    QMetaObject::Connection windowsWatch_;
    std::unique_ptr<nt::jucebridge::JuceEditorSession> session_;
};
