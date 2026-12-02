#pragma once
#include "model/TimelineModel.h"
#include "Keyframes.h"
#include <map>
#include "playback/PlaybackClock.h"
#include <QPointer>
#include <QUuid>
#include <QVariantMap>
#include <QtQmlIntegration/qqmlintegration.h>

// GUI-thread presentation value. The row owns its key times.
class EffectControlRowDocument {
    Q_GADGET
    QML_VALUE_TYPE(effectControlRowDocument)
    Q_PROPERTY(QList<double> times MEMBER times)
public:
    QList<double> times;
};
// GUI-thread presentation value. The row owns its input values.
class EffectControlRowValues {
    Q_GADGET
    QML_VALUE_TYPE(effectControlRowValues)
    Q_PROPERTY(QList<double> values MEMBER values)
public:
    QList<double> values;
};

class ClipInspectorController;

// GUI thread only. Owned by its inspector, stable across edits and seeks.
class EffectControlRowState : public QObject {
    Q_OBJECT
    QML_ELEMENT
    QML_UNCREATABLE("Owned by ClipInspectorController")
    Q_PROPERTY(bool keyframed READ keyframed NOTIFY documentChanged)
    Q_PROPERTY(bool blocked READ blocked NOTIFY documentChanged)
    Q_PROPERTY(EffectControlRowDocument document READ document NOTIFY documentChanged)
    Q_PROPERTY(EffectControlRowValues live READ live NOTIFY liveChanged)
    Q_PROPERTY(bool here READ here NOTIFY liveChanged)
    Q_PROPERTY(bool hasPrev READ hasPrev NOTIFY liveChanged)
    Q_PROPERTY(bool hasNext READ hasNext NOTIFY liveChanged)
public:
    EffectControlRowState(ClipInspectorController* controller, QString id);
    EffectControlRowDocument document() const { return {m_times}; }
    EffectControlRowValues live() const { return {m_values}; }
    bool keyframed() const { return m_keyframed; }
    bool blocked() const { return m_blocked; }
    const QList<double>& times() const { return m_times; }
    const QList<double>& values() const { return m_values; }
    bool here() const { return m_here; }
    bool hasPrev() const { return m_hasPrev; }
    bool hasNext() const { return m_hasNext; }
signals:
    void documentChanged();
    void liveChanged();
private:
    void refreshDocument();
    void refreshLive();
    void refreshPlayhead();
    ClipInspectorController* m_controller;
    QString m_id;
    quint64 m_documentGeneration = 0;
    QList<double> m_times, m_values;
    bool m_keyframed = false, m_blocked = false;
    bool m_here = false, m_hasPrev = false, m_hasNext = false;
};

// UI thread only. Document state changes on edits only. The separate playhead notification
// feeds inspector values, never TimelineModel or a lane delegate.
class ClipInspectorController : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY changed)
    Q_PROPERTY(PlaybackClock* clock READ clock WRITE setClock NOTIFY playheadChanged)
    Q_PROPERTY(QString clipId READ clipId WRITE setClipId NOTIFY changed)
    Q_PROPERTY(QString selectedClipId READ selectedClipId NOTIFY identityChanged)
    Q_PROPERTY(QString clipName READ clipName NOTIFY identityChanged)
    Q_PROPERTY(QString mediaType READ mediaType NOTIFY identityChanged)
    Q_PROPERTY(QString workflowId READ workflowId NOTIFY identityChanged)
    Q_PROPERTY(QString selectedOutputNodeId READ selectedOutputNodeId NOTIFY identityChanged)
    Q_PROPERTY(QString scriptId READ scriptId NOTIFY identityChanged)
    Q_PROPERTY(QString scriptLineId READ scriptLineId NOTIFY identityChanged)
    Q_PROPERTY(QString bindingKind READ bindingKind NOTIFY identityChanged)
    Q_PROPERTY(QString currentAssetId READ currentAssetId NOTIFY identityChanged)
    Q_PROPERTY(QString sourceClipId READ sourceClipId NOTIFY identityChanged)
    // A move changes only startMs and trackId. It notifies timingChanged, not changed, so the
    // panels keep their bindings during a drag. `clip` holds the new values on its next read.
    Q_PROPERTY(double startMs READ startMs NOTIFY timingChanged)
    Q_PROPERTY(double durationMs READ durationMs NOTIFY changed)
    Q_PROPERTY(double clipWidth READ clipWidth NOTIFY changed)
    Q_PROPERTY(double clipHeight READ clipHeight NOTIFY changed)
    Q_PROPERTY(EffectControlRowDocument animationTimes READ animationTimes NOTIFY changed)
    Q_PROPERTY(bool hasAnimations READ hasAnimations NOTIFY changed)
    Q_PROPERTY(QVariantMap clip READ clip NOTIFY changed)
    // Changes with `clip`, for a binding that must rerun on an edit but needs no copy of the clip.
    Q_PROPERTY(int revision READ revision NOTIFY changed)
    Q_PROPERTY(bool locked READ locked NOTIFY changed)
    // While false, `clip` and `locked` hold their last value and no model change reaches them.
    Q_PROPERTY(bool active READ active WRITE setActive NOTIFY activeChanged)
    Q_PROPERTY(double playheadMs READ playheadMs NOTIFY playheadChanged)
    Q_PROPERTY(bool playheadOnClip READ playheadOnClip NOTIFY playheadOnClipChanged)
    Q_PROPERTY(QVariantList rows READ rows CONSTANT)
  public:
    explicit ClipInspectorController(QObject* parent = nullptr) : QObject(parent) {
        connect(this, &ClipInspectorController::changed, this, [this] { ++m_revision; m_playbackRows.clear(); m_documentRows.clear(); m_graphRows.clear(); }, Qt::DirectConnection);
    }
    TimelineModel* timeline() const { return m_timeline; }
    PlaybackClock* clock() const { return m_clock; }
    QString clipId() const { return m_clipId; }
    void setTimeline(TimelineModel* model);
    void setClock(PlaybackClock* clock);
    void setClipId(const QString& id);
    QString selectedClipId() const { return m_clip.value("id").toString(); }
    QString clipName() const { return m_clip.value("name").toString(); }
    QString mediaType() const { return m_clip.value("mediaType").toString(); }
    QString workflowId() const { return m_clip.value("workflowId").toString(); }
    QString selectedOutputNodeId() const { return m_clip.value("selectedOutputNodeId").toString(); }
    QString scriptId() const { return m_clip.value("scriptId").toString(); }
    QString scriptLineId() const { return m_clip.value("scriptLineId").toString(); }
    QString bindingKind() const { return m_clip.value("bindingKind").toString(); }
    QString currentAssetId() const { return m_clip.value("currentAssetId").toString(); }
    QString sourceClipId() const { return m_clip.value("sourceClipId").toString(); }
    double startMs() const { return m_clip.value("startMs").toDouble(); }
    double durationMs() const { return m_clip.value("durationMs").toDouble(); }
    double clipWidth() const { return m_clip.value("width").toDouble(); }
    double clipHeight() const { return m_clip.value("height").toDouble(); }
    bool hasAnimations() const { return !m_clip.value("animations").toArray().isEmpty(); }
    EffectControlRowDocument animationTimes() const;
    QVariantMap clip() const;
    int revision() const { return m_revision; }
    int preparedRowCount() const { return m_preparedRowCount; }
    // Changes when a row read finds a different clip and drops the row caches.
    quint64 rowGeneration() const { return m_rowGeneration; }
    int graphBuildCount() const { return m_graphBuildCount; }
    bool locked() const { return m_locked; }
    bool active() const { return m_active; }
    void setActive(bool active);
    double playheadMs() const;
    bool playheadOnClip() const { return m_playheadOnClip; }
    QVariantList rows() const;
    Q_INVOKABLE EffectControlRowState* row(const QString& id);
    QVariantMap rowState(const QString& row) const;
    // The Effect Controls rows split rowState so a seek reads no keyframe list: `rowDocument`
    // changes on edits only and `rowLive` on the playhead. Both read a switched-off group too.
    QVariantMap rowDocument(const QString& row) const;
    QVariantMap rowLive(const QString& row) const;
    Q_INVOKABLE QVariantMap rowGraph(const QString& row, double fromMs, double toMs, int samples) const;
    Q_INVOKABLE QVariantMap rowGraphKeys(const QString& row) const;
    Q_INVOKABLE QString bezierEasing(double x1, double y1, double x2, double y2) const;
    // False while the Motion, Opacity or Volume group is switched off.
    Q_INVOKABLE bool groupEnabled(const QString& group) const;
    Q_INVOKABLE double fieldValue(const QString& field) const;
    Q_INVOKABLE bool write(const QVariantMap& payload);
    Q_INVOKABLE void beginGesture();
    Q_INVOKABLE void preview(const QVariantMap& payload);
    Q_INVOKABLE void commit(const QVariantMap& payload);
    Q_INVOKABLE void cancelGesture();
    Q_INVOKABLE void seek(double relativeMs);
    Q_INVOKABLE void step(const QString& row, int direction);
    Q_INVOKABLE QString newAnimationId() const { return QUuid::createUuid().toString(QUuid::WithoutBraces); }
    Q_INVOKABLE QString easingAt(const QString& row, double atMs) const;
    Q_INVOKABLE bool validEasing(const QString& easing) const;
    Q_INVOKABLE QVariantMap effectParamSpec(const QString& type, const QString& key) const;
  signals:
    void changed();
    void identityChanged();
    void timingChanged();
    void playheadChanged();
    void playheadOnClipChanged();
    void activeChanged();
    // The user changed this row: the keyframe key now keys it.
    void rowEdited(const QString& row);

  private:
    QHash<QString, EffectControlRowState*> m_rows; // Parent-owned by this inspector.
    QJsonObject selected() const;
    QJsonObject rowClip() const;
    mutable QJsonObject m_rowClip;
    mutable quint64 m_rowGeneration = 0;
    // Re-reads the selected clip and its lock. Emits `changed` only when either differs, or when forced.
    void refresh(bool force = false);
    void updatePlayhead(bool forcePlayheadSignal = false);
    // Connects to the notifiers of the selected clip and its track while active, and to
    // beforeCommand only during a gesture, so an edit elsewhere never reaches this inspector.
    void updateConnections();
    void setGesturing(bool gesturing);
    void keyChanged(const ChangeSet& changes);
    QMetaObject::Connection m_clipConnection, m_trackConnection, m_beforeCommand;
    QString m_connectedClipId, m_connectedTrackId;
    bool computeLocked(const QJsonObject& clip) const;
    QJsonObject payload(const QVariantMap& value) const;
    QPointer<TimelineModel> m_timeline;
    QPointer<PlaybackClock> m_clock;
    QString m_clipId;
    int m_revision = 0;
    QJsonObject m_clip;
    mutable QVariantMap m_clipMap;
    mutable std::map<QString, std::unique_ptr<nt::keyframes::RowPlayback>> m_playbackRows;
    mutable QHash<QString, QVariantMap> m_documentRows;
    mutable QHash<QString, QVariantMap> m_graphRows;
    mutable int m_preparedRowCount = 0;
    mutable int m_graphBuildCount = 0;
    mutable bool m_clipMapValid = false;
    bool m_locked = true;
    bool m_active = true;
    double m_lastPlayheadMs = -1.0;
    bool m_playheadOnClip = false;
    bool m_gesturing = false;
    bool m_ignoreCommit = false;
    quint64 m_generation = 0;
    QJsonArray m_before;
    // The document at the gesture's start, in the same order as `m_before`.
    nt::schema::Root m_beforeRoot;
    QJsonArray m_preview;
};
