#pragma once
#include "model/TimelineModel.h"
#include "playback/PlaybackClock.h"
#include <QElapsedTimer>
#include <QHash>
#include <QPointer>
#include <QVariantList>
#include <QtQmlIntegration/qqmlintegration.h>
#include <array>
#include <optional>
#include <string>
#include <vector>

// GUI-thread presentation value. No QObject or resource ownership.
class MixerPluginRow {
    Q_GADGET
    QML_VALUE_TYPE(mixerPluginRow)
    Q_PROPERTY(QString name READ name CONSTANT)
public:
    MixerPluginRow() = default;
    explicit MixerPluginRow(QString value) : m_name(std::move(value)) {}
    QString name() const { return m_name; }
private:
    QString m_name;
};
// GUI-thread presentation value. No QObject or resource ownership.
class MixerInstrumentRow {
    Q_GADGET
    QML_VALUE_TYPE(mixerInstrumentRow)
    Q_PROPERTY(QString type READ type CONSTANT)
    Q_PROPERTY(MixerPluginRow plugin READ plugin CONSTANT)
public:
    MixerInstrumentRow() = default;
    MixerInstrumentRow(QString type, QString pluginName) : m_type(std::move(type)), m_pluginName(std::move(pluginName)) {}
    QString type() const { return m_type; }
    MixerPluginRow plugin() const { return MixerPluginRow(m_pluginName); }
private:
    QString m_type;
    QString m_pluginName;
};
// GUI-thread presentation value. No QObject or resource ownership.
class MixerEffectRow {
    Q_GADGET
    QML_VALUE_TYPE(mixerEffectRow)
    Q_PROPERTY(QString id READ id CONSTANT)
    Q_PROPERTY(QString type READ type CONSTANT)
    Q_PROPERTY(QString kind READ kind CONSTANT)
    Q_PROPERTY(bool enabled READ enabled CONSTANT)
    Q_PROPERTY(MixerPluginRow plugin READ plugin CONSTANT)
public:
    MixerEffectRow() = default;
    MixerEffectRow(QString id, QString type, QString kind, bool enabled, QString pluginName)
        : m_id(std::move(id)), m_type(std::move(type)), m_kind(std::move(kind)),
          m_enabled(enabled), m_pluginName(std::move(pluginName)) {}
    QString id() const { return m_id; }
    QString type() const { return m_type; }
    QString kind() const { return m_kind; }
    bool enabled() const { return m_enabled; }
    MixerPluginRow plugin() const { return MixerPluginRow(m_pluginName); }
private:
    QString m_id;
    QString m_type;
    QString m_kind;
    bool m_enabled = false;
    QString m_pluginName;
};

// GUI thread only. A small immutable channel record built from typed schema nodes.
class MixerChannelRow {
    Q_GADGET
    QML_VALUE_TYPE(mixerChannelRow)
    Q_PROPERTY(QString id READ id CONSTANT)
    Q_PROPERTY(QString name READ name CONSTANT)
    Q_PROPERTY(QString type READ type CONSTANT)
    // The track color from the document, or empty when the track has none.
    Q_PROPERTY(QString color READ color CONSTANT)
    Q_PROPERTY(double volumeDb READ volumeDb CONSTANT)
    Q_PROPERTY(double pan READ pan CONSTANT)
    Q_PROPERTY(bool muted READ muted CONSTANT)
    Q_PROPERTY(bool solo READ solo CONSTANT)
    Q_PROPERTY(bool locked READ locked CONSTANT)
    Q_PROPERTY(QString automationMode READ automationMode CONSTANT)
    Q_PROPERTY(bool hasAutomation READ hasAutomation CONSTANT)
    Q_PROPERTY(QString instrumentLabel READ instrumentLabel CONSTANT)
    Q_PROPERTY(int effectCount READ effectCount CONSTANT)
    Q_PROPERTY(bool hasEnabledEffects READ hasEnabledEffects CONSTANT)
    Q_PROPERTY(MixerInstrumentRow instrument READ instrument CONSTANT)
    Q_PROPERTY(QList<MixerEffectRow> effects READ effects CONSTANT)
public:
    MixerChannelRow() = default;
    static MixerChannelRow fromTrack(const nt::schema::TimelineTrack& track);
    static MixerChannelRow fromMaster(const nt::schema::Document& doc);
    QString id() const { return m_id; }
    QString name() const { return m_name; }
    QString type() const { return m_type; }
    QString color() const { return m_color; }
    double volumeDb() const { return m_volumeDb; }
    double pan() const { return m_pan; }
    bool muted() const { return m_muted; }
    bool solo() const { return m_solo; }
    bool locked() const { return m_locked; }
    QString automationMode() const { return m_automationMode; }
    bool hasAutomation() const { return m_hasAutomation; }
    QString instrumentLabel() const { return m_instrumentLabel; }
    int effectCount() const { return static_cast<int>(m_effects.size()); }
    bool hasEnabledEffects() const { return m_hasEnabledEffects; }
    MixerInstrumentRow instrument() const { return m_instrument; }
    QList<MixerEffectRow> effects() const { return m_effects; }
private:
    QString m_id;
    QString m_name;
    QString m_type;
    QString m_color;
    double m_volumeDb = 0.0;
    double m_pan = 0.0;
    bool m_muted = false;
    bool m_solo = false;
    bool m_locked = false;
    QString m_automationMode = QStringLiteral("read");
    bool m_hasAutomation = false;
    QString m_instrumentLabel;
    bool m_hasEnabledEffects = false;
    MixerInstrumentRow m_instrument;
    QList<MixerEffectRow> m_effects;
};

// UI thread only. Owned as a member by the mixer controller.
class MixerChannelModel : public QAbstractListModel {
    Q_OBJECT
    QML_ANONYMOUS
public:
    explicit MixerChannelModel(QObject* parent=nullptr) : QAbstractListModel(parent) {}
    int rowCount(const QModelIndex& parent={}) const override { return parent.isValid() ? 0 : static_cast<int>(m_ids.size()); }
    QVariant data(const QModelIndex& index,int role) const override {
        return index.isValid() && index.row()>=0 && index.row()<m_ids.size() && role==Qt::UserRole ? m_ids[index.row()] : QVariant{};
    }
    QHash<int,QByteArray> roleNames() const override { return {{Qt::UserRole,"channelTrackId"}}; }
    void apply(const nt::schema::Rows<nt::schema::TimelineTrack>& tracks);
private:
    QStringList m_ids;
};

// UI thread only. QML parent owns this controller, timeline is a guarded borrow.
class AutomationController : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY changed)
    Q_PROPERTY(QString trackId MEMBER trackId WRITE setTrackId NOTIFY changed)
    Q_PROPERTY(bool master MEMBER master WRITE setMaster NOTIFY changed)
    Q_PROPERTY(QVariantMap channel READ channel NOTIFY channelChanged)
    Q_PROPERTY(MixerChannelRow channelRow READ channelRow NOTIFY channelChanged)
    Q_PROPERTY(bool hasChannel READ hasChannel NOTIFY channelChanged)
    Q_PROPERTY(int pointMoveCalls READ pointMoveCalls)
    Q_PROPERTY(QVariantList tracks READ tracks NOTIFY tracksChanged)
    Q_PROPERTY(MixerChannelModel* channels READ channels CONSTANT)
public:
    explicit AutomationController(QObject* parent = nullptr);
    ~AutomationController() override;
    TimelineModel* timeline() const { return timeline_; }
    void setTimeline(TimelineModel* timeline);
    void setTrackId(const QString& value);
    void setMaster(bool value);
    QString trackId;
    bool master = false;
    QVariantMap channel() const;
    MixerChannelRow channelRow() const;
    bool hasChannel() const;
    int pointMoveCalls() const { return pointMoveCalls_; }
    // The mixer channels fill on first use. A track header controller never reads them.
    MixerChannelModel* channels();
    QVariantList tracks() const;
    Q_INVOKABLE bool hasLane(const QString& laneId) const;
    Q_INVOKABLE QVariant call(const QString& name, const QJsonArray& args) const;
    Q_INVOKABLE QString newId() const;
    // Legacy document tokens can be shared across controllers on the same timeline.
    Q_INVOKABLE quint64 generation() const;
    // Delayed UI edits use controller/target-scoped tokens instead.
    Q_INVOKABLE quint64 gestureGeneration();
    Q_INVOKABLE void setGesturePoints(const QString& laneId, const QJsonArray& points, quint64 token);
    Q_INVOKABLE void createWithGesturePoints(const QJsonObject& target, const QJsonArray& points, quint64 token);
    Q_INVOKABLE void setPoints(const QString& laneId, const QJsonArray& points, quint64 generation);
    Q_INVOKABLE double laneValueAt(const QString& laneId, double timeMs, double fallback) const;
    Q_INVOKABLE bool clipNameAt(double timeMs, double minimumDurationMs = 0) const;
    Q_INVOKABLE void createWithPoints(const QJsonObject& target, const QJsonArray& points, quint64 generation);
    Q_INVOKABLE void addLane(const QJsonObject& target);
    Q_INVOKABLE void patchLane(const QString& laneId, const QJsonObject& patch, bool remove = false);
    Q_INVOKABLE void edit(const QString& action, QJsonObject payload);
    // Live mixer value during a drag: the audio and the readout hear it, the document does not. NaN releases it.
    Q_INVOKABLE void previewDevice(const QString& deviceId, const QJsonObject& patch);
    Q_INVOKABLE void cancelDevice(const QString& deviceId);
    Q_INVOKABLE void commitDevice(const QString& deviceId, const QJsonObject& patch, const QString& action, QJsonObject payload);
    Q_INVOKABLE void previewMixer(const QString& param, double value);
    Q_INVOKABLE void commitMixer(const QString& param, double value);
signals:
    void changed();
    void channelChanged();
    void tracksChanged();
protected:
    void connectNotify(const QMetaMethod& signal) override;
private:
    mutable int pointMoveCalls_=0;
    QSet<QString> previewDevices_;
    QHash<QString,QSet<QString>> recordingDeviceParams_;
    QSet<QString> previewMixerParams_;
    void cancelDevices();
    // Connects externalEdit while a device or mixer preview is open, so an
    // external edit cancels the preview, and disconnects it otherwise.
    void syncExternalEditConnection();
    void syncTrackConnection();
    QMetaObject::Connection externalEditConnection_;
    QMetaObject::Connection trackChangedConnection_;
    QMetaObject::Connection trackPreviewedConnection_;
    // The model's externalEditGeneration() that the gesture generation saw.
    quint64 seenExternalEdit_ = 0;
    quint64 gestureGeneration_ = 0;
    QString gestureTrackId_;
    bool gestureMaster_ = false;
    QPointer<QUndoStack> history_;
    QPointer<TimelineModel> timeline_;
    std::optional<nt::schema::Box<nt::schema::TimelineTrack>> trackNode_;
    std::optional<nt::schema::Box<nt::schema::TimelineMasterChannel>> masterNode_;
    QJsonObject masterExtras_;
    bool hasMasterChannel_ = false;
    QString cachedTrackId_;
    bool cachedMaster_ = false;
    mutable std::optional<QVariantMap> channelMapCache_;
    mutable std::optional<MixerChannelRow> channelRowCache_;
    nt::schema::Rows<nt::schema::TimelineTrack> tracksState_;
    bool hasTracksState_ = false;
    MixerChannelModel m_channels;
    bool m_channelsUsed = false;
    bool m_tracksConnected = false;
    void refresh();
    void refreshTracks();
};

// UI thread only. The QML engine owns the singleton and its reading cache.
class AutomationMeters : public QObject {
    Q_OBJECT
    QML_ELEMENT
    QML_SINGLETON
public:
    explicit AutomationMeters(QObject* parent = nullptr) : QObject(parent) {}
    // The peaks since the last read. The read resets them, so two meters of
    // one channel (the mixer strip and the track header) would split the
    // peaks. A read within one meter frame returns the previous reading.
    // UI thread only.
    Q_INVOKABLE bool hasSignal() const;
    Q_INVOKABLE QVariantList take(const QString& channelId) const;
    Q_INVOKABLE double peak(const QString& channelId, int channel) const;
  private:
    const std::array<float,2>& read(const QString& channelId) const;
    struct Reading { qint64 atMs = -1000; std::array<float,2> peaks{}; };
    mutable QHash<QString, Reading> readings_;
    mutable qint64 lastPrunedMs_=-1000;
    QElapsedTimer clock_ = [] { QElapsedTimer t; t.start(); return t; }();
};

// UI thread only, QML parent-owned. Curves compile on document/target changes.
// A transport tick binary-searches immutable samples without copying the lane.
class AutomationReadout : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY sourceChanged)
    Q_PROPERTY(PlaybackClock* clock READ clock WRITE setClock NOTIFY sourceChanged)
    Q_PROPERTY(QString trackId READ trackId WRITE setTrackId NOTIFY sourceChanged)
    Q_PROPERTY(QJsonObject target READ target WRITE setTarget NOTIFY sourceChanged)
    Q_PROPERTY(double value READ value NOTIFY valueChanged)
public:
    explicit AutomationReadout(QObject* parent = nullptr) : QObject(parent) {}
    TimelineModel* timeline() const { return timeline_; }
    PlaybackClock* clock() const { return clock_; }
    QString trackId() const { return trackId_; }
    QJsonObject target() const { return target_; }
    double value() const { return value_; }
    void setTimeline(TimelineModel* value);
    void setClock(PlaybackClock* value);
    void setTrackId(const QString& value);
    void setTarget(const QJsonObject& value);
signals:
    void sourceChanged();
    void valueChanged();
private:
    struct Point { double time, value; std::string easing; };
    QPointer<TimelineModel> timeline_;
    QPointer<PlaybackClock> clock_;
    QString trackId_;
    QJsonObject target_;
    std::optional<nt::schema::Box<nt::schema::TimelineTrack>> trackNode_;
    std::vector<Point> points_;
    double base_ = 0, value_ = 0;
    // The connections to the keyed notifier of trackId_. The notifier belongs
    // to the model, so they are disconnected explicitly on a change.
    QMetaObject::Connection trackChanged_, trackPreviewed_;
    void connectTrack();
    void compile();
    void update();
    void overrideChanged(const QString& trackId, const QString& param);
};

// UI thread only. The QML engine owns this immutable parameter-schema interface.
class AutomationParameters : public QObject {
    Q_OBJECT
    QML_ELEMENT
    QML_SINGLETON
public:
    explicit AutomationParameters(QObject* parent=nullptr) : QObject(parent) {}
    Q_INVOKABLE QJsonArray instrumentTargets(const QJsonObject& instrument) const;
    Q_INVOKABLE QJsonObject effectDefaults(const QString& type) const;
};
