#pragma once

#include "JuceEditorWindows.h"
#include "model/TimelineModel.h"
#include <QPointer>
#include <QQuickItem>

// The "Open editor" control of a native fable instrument panel (bass,
// wavetable, drum). UI thread only. The FableSynth device editor opens in a
// top-level JUCE window from the timeline's second JuceEditorWindows, which
// outlives this panel. The timeline closes it on track delete, instrument
// type change, project change and app quit.
class FableInstrumentEditor : public QQuickItem {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY timelineChanged)
    Q_PROPERTY(QString trackId MEMBER trackId_ NOTIFY trackIdChanged)
    Q_PROPERTY(bool windowOpen READ windowOpen NOTIFY windowOpenChanged)
public:
    explicit FableInstrumentEditor(QQuickItem* parent = nullptr);
    ~FableInstrumentEditor() override;
    TimelineModel* timeline() const { return timeline_; }
    void setTimeline(TimelineModel* timeline);
    bool windowOpen() const;
    // Opens the track's editor window, or raises it. False for a track
    // without a FableSynth editor.
    Q_INVOKABLE bool openEditor(const QString& title);
    Q_INVOKABLE void closeEditor();
    // The timeline's fable editor windows. Created on demand when `create`.
    static nt::jucebridge::JuceEditorWindows* windows(TimelineModel& timeline, bool create, bool onDesktop = true);

signals:
    void timelineChanged();
    void trackIdChanged();
    void windowOpenChanged();

private:
    void watchWindows();
    QPointer<TimelineModel> timeline_;
    QString trackId_;
    QMetaObject::Connection windowsWatch_;
};
