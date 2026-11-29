#pragma once

#include "JuceEditorSession.h"
#include "model/TimelineModel.h"
#include <QPointer>
#include <QQuickItem>
#include <QRect>
#include <memory>

// Shows the JUCE editor of a MIDI track's `juce` instrument inside a QML panel.
// UI thread only. Owns one JuceEditorSession for the current device. On macOS
// with the Cocoa platform, the editor joins the window's NSView through
// juce::Component::addToDesktop and follows this item's scene rectangle each
// frame. Elsewhere `embedded` stays false and QML shows the generic list.
// Parameter changes go to TimelineModel::sendInstrumentParameter. A finished
// gesture emits stateCommitted for one undoable document edit. The editor is
// removed from the desktop and destroyed before the session and its processor.
class JuceInstrumentEditor : public QQuickItem {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY timelineChanged)
    Q_PROPERTY(QString trackId MEMBER trackId_ NOTIFY trackIdChanged)
    Q_PROPERTY(QString device READ device WRITE setDevice NOTIFY deviceChanged)
    Q_PROPERTY(QString instrumentState READ instrumentState WRITE setInstrumentState NOTIFY instrumentStateChanged)
    Q_PROPERTY(bool readOnly READ readOnly WRITE setReadOnly NOTIFY readOnlyChanged)
    Q_PROPERTY(bool embed READ embed WRITE setEmbed NOTIFY embedChanged)
    Q_PROPERTY(QAbstractItemModel* parameters READ parameters NOTIFY sessionChanged)
    Q_PROPERTY(bool ready READ ready NOTIFY sessionChanged)
    Q_PROPERTY(bool hasEditor READ hasEditor NOTIFY sessionChanged)
    Q_PROPERTY(bool embedded READ embedded NOTIFY embeddedChanged)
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
    bool embed() const { return embed_; }
    void setEmbed(bool embed);
    QAbstractItemModel* parameters() const;
    bool ready() const { return session_ != nullptr; }
    bool hasEditor() const { return session_ && session_->hasEditor(); }
    bool embedded() const { return embedded_; }
    QString error() const { return error_; }
    // The generic panel's gesture: begin, any number of values, end.
    Q_INVOKABLE void beginEdit(int index);
    Q_INVOKABLE void setParameter(int index, double normalized);
    Q_INVOKABLE void endEdit(int index);

signals:
    void timelineChanged();
    void trackIdChanged();
    void deviceChanged();
    void instrumentStateChanged();
    void readOnlyChanged();
    void embedChanged();
    void sessionChanged();
    void embeddedChanged();
    void stateCommitted(const QString& state);

protected:
    void itemChange(ItemChange change, const ItemChangeData& value) override;

private:
    void rebuild();
    void releaseEditor();
    void updateEmbedding();
    void followGeometry();

    QPointer<TimelineModel> timeline_;
    QString trackId_, device_, state_, error_;
    bool readOnly_ = false;
    bool embed_ = true;
    bool embedded_ = false;
    QRect placed_;
    QMetaObject::Connection frame_;
    std::unique_ptr<nt::jucebridge::JuceEditorSession> session_;
};
