#pragma once
// The Harmony panel and the chord lanes (web daw/harmony/HarmonyPanel.tsx,
// ChordLaneBody.tsx, ChordEditor.tsx, CompBrowser.tsx, ProgressionBrowser.tsx
// and ScaleStrip.tsx). It reads the selected midi clip's harmony and the
// selected chord, and makes every change through the chord edits of
// midi/ChordEdits.h, so each change is one undo step.
//
// The selected chord lives in the timeline's ChordSelection, which the chord
// lanes (ChordLaneModel) share.
//
// Thread affinity: UI thread only.

#include "edit/ClipGestureController.h"
#include "model/TimelineModel.h"
#include "server/NamedRowsModel.h"

#include <QAbstractListModel>
#include <QObject>
#include <QPointer>
#include <QString>
#include <QtQmlIntegration/qqmlintegration.h>

namespace nt::midi {

// The chord a lane or the Harmony panel selected, one per timeline: a child of
// the timeline found by its object name, so the lanes and the panel share it.
// UI thread only.
class ChordSelection : public QObject {
    Q_OBJECT
public:
    static ChordSelection* of(TimelineModel* timeline);
    explicit ChordSelection(QObject* parent) : QObject(parent) {}
    Q_DISABLE_COPY_MOVE(ChordSelection)
    ~ChordSelection() override = default;
    QString trackId() const { return m_trackId; }
    QString chordId() const { return m_chordId; }
    void select(const QString& trackId, const QString& chordId);
signals:
    void changed();
private:
    QString m_trackId;
    QString m_chordId;
};

class HarmonyEditor : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY timelineChanged)
    Q_PROPERTY(ClipGestureController* gestures READ gestures WRITE setGestures NOTIFY gesturesChanged)
    Q_PROPERTY(bool editable READ editable NOTIFY changed)

    // The selected midi clip and its harmony, with every default filled in.
    Q_PROPERTY(QString clipId READ clipId NOTIFY changed)
    Q_PROPERTY(QString clipName READ clipName NOTIFY changed)
    Q_PROPERTY(QString firstMidiClipId READ firstMidiClipId NOTIFY changed)
    Q_PROPERTY(QString style READ style NOTIFY changed)
    Q_PROPERTY(QString input READ input NOTIFY changed)
    Q_PROPERTY(QString chordTrackId READ chordTrackId NOTIFY changed)
    Q_PROPERTY(int octave READ octave NOTIFY changed)
    Q_PROPERTY(QString order READ order NOTIFY changed)
    Q_PROPERTY(int octaves READ octaves NOTIFY changed)
    Q_PROPERTY(double rate READ rate NOTIFY changed)
    Q_PROPERTY(double gate READ gate NOTIFY changed)
    Q_PROPERTY(int seed READ seed NOTIFY changed)
    Q_PROPERTY(double strumMs READ strumMs NOTIFY changed)
    Q_PROPERTY(QString strumDirection READ strumDirection NOTIFY changed)
    Q_PROPERTY(QString voicing READ voicing NOTIFY changed)
    Q_PROPERTY(QString scale READ scale NOTIFY changed)
    Q_PROPERTY(QString scaleType READ scaleType NOTIFY changed)
    // The scale key: the clip's own, else the document key, else C.
    Q_PROPERTY(int scaleKey READ scaleKey NOTIFY changed)
    Q_PROPERTY(bool active READ active NOTIFY changed)
    // A line under the title: what the clip plays now, or what it needs.
    Q_PROPERTY(QString status READ status NOTIFY changed)
    // The chords under the clip ("Am · F · C"), or its written pitches.
    Q_PROPERTY(QString pool READ pool NOTIFY changed)
    Q_PROPERTY(bool hasChordTrack READ hasChordTrack NOTIFY changed)
    // The comp library entry the clip's pattern matches, or -1.
    Q_PROPERTY(int compIndex READ compIndex NOTIFY changed)
    Q_PROPERTY(QString compName READ compName NOTIFY changed)
    // Roles: step, comp, held, tied, accent, hit, beat, chord, chordRoot.
    Q_PROPERTY(nt::server::NamedRowsModel* steps READ steps CONSTANT)
    // Roles: trackId, name.
    Q_PROPERTY(nt::server::NamedRowsModel* chordTracks READ chordTracks CONSTANT)

    // The selected chord of a chord lane.
    Q_PROPERTY(QString chordId READ chordId NOTIFY chordChanged)
    Q_PROPERTY(QString chordTrack READ chordTrack NOTIFY chordChanged)
    Q_PROPERTY(bool hasChord READ hasChord NOTIFY chordChanged)
    Q_PROPERTY(int chordRoot READ chordRoot NOTIFY chordChanged)
    Q_PROPERTY(QString chordQuality READ chordQuality NOTIFY chordChanged)
    Q_PROPERTY(int chordInversion READ chordInversion NOTIFY chordChanged)
    Q_PROPERTY(int chordToneCount READ chordToneCount NOTIFY chordChanged)
    Q_PROPERTY(QString chordLabel READ chordLabel NOTIFY chordChanged)

    // The progression key: the document key, else the first chord's root.
    Q_PROPERTY(int progressionKey READ progressionKey WRITE setProgressionKey NOTIFY progressionKeyChanged)
    // The library progression the chords under the clip hold, or -1.
    Q_PROPERTY(int progressionIndex READ progressionIndex NOTIFY changed)
    // Roles: index, name, mood, family, numerals.
    Q_PROPERTY(nt::server::NamedRowsModel* progressions READ progressions CONSTANT)
    // Roles: index, name, family, detail.
    Q_PROPERTY(nt::server::NamedRowsModel* compLibrary READ compLibrary CONSTANT)
    // Roles: id, name. Roles of `pitches`: value, name.
    Q_PROPERTY(nt::server::NamedRowsModel* qualities READ qualities CONSTANT)
    Q_PROPERTY(nt::server::NamedRowsModel* pitches READ pitches CONSTANT)
public:
    explicit HarmonyEditor(QObject* parent = nullptr);
    ~HarmonyEditor() override;
    Q_DISABLE_COPY_MOVE(HarmonyEditor)

    TimelineModel* timeline() const { return m_timeline.data(); }
    void setTimeline(TimelineModel* timeline);
    ClipGestureController* gestures() const { return m_gestures.data(); }
    void setGestures(ClipGestureController* gestures);
    bool editable() const;

    QString clipId() const { return m_clipId; }
    QString clipName() const { return m_clipName; }
    QString firstMidiClipId() const { return m_firstMidiClipId; }
    QString style() const { return m_style; }
    QString input() const { return m_input; }
    QString chordTrackId() const { return m_chordTrackId; }
    int octave() const { return m_octave; }
    QString order() const { return m_order; }
    int octaves() const { return m_octaves; }
    double rate() const { return m_rate; }
    double gate() const { return m_gate; }
    int seed() const { return m_seed; }
    double strumMs() const { return m_strumMs; }
    QString strumDirection() const { return m_strumDirection; }
    QString voicing() const { return m_voicing; }
    QString scale() const { return m_scale; }
    QString scaleType() const { return m_scaleType; }
    int scaleKey() const { return m_scaleKey; }
    bool active() const { return m_active; }
    QString status() const { return m_status; }
    QString pool() const { return m_pool; }
    bool hasChordTrack() const { return !m_chordTrackId.isEmpty(); }
    int compIndex() const { return m_compIndex; }
    QString compName() const;
    nt::server::NamedRowsModel* steps() const { return m_steps; }
    nt::server::NamedRowsModel* chordTracks() const { return m_chordTracks; }

    QString chordId() const { return m_selectedChord; }
    QString chordTrack() const { return m_selectedTrack; }
    bool hasChord() const { return m_hasChord; }
    int chordRoot() const { return m_chordRoot; }
    QString chordQuality() const { return m_chordQuality; }
    int chordInversion() const { return m_chordInversion; }
    int chordToneCount() const { return m_chordToneCount; }
    QString chordLabel() const { return m_chordLabel; }

    int progressionKey() const { return m_progressionKey; }
    void setProgressionKey(int key);
    int progressionIndex() const { return m_progressionIndex; }
    nt::server::NamedRowsModel* progressions() const { return m_progressions; }
    nt::server::NamedRowsModel* compLibrary() const { return m_compLibrary; }
    nt::server::NamedRowsModel* qualities() const { return m_qualities; }
    nt::server::NamedRowsModel* pitches() const { return m_pitches; }

    // Clip harmony. Each is one edit of the selected clip.
    Q_INVOKABLE void setText(const QString& field, const QString& value);
    Q_INVOKABLE void setNumber(const QString& field, double value);
    Q_INVOKABLE void toggleVoice(int step, int voiceBit);
    // `lane` is "hits", "accents" or "ties".
    Q_INVOKABLE void toggleLane(const QString& lane, int step);
    Q_INVOKABLE void loadComp(int index);
    Q_INVOKABLE void stepComp(int delta);
    Q_INVOKABLE void addChordTrack();
    // Fills the chords under the clip with library progression `index` in the progression key.
    Q_INVOKABLE void loadProgression(int index);
    // Chord track tools: read the clip's notes into chords, fit its notes, transpose the chords.
    Q_INVOKABLE void detectChords(const QString& resolution);
    Q_INVOKABLE void fitNotes(const QString& mode);
    Q_INVOKABLE void transposeChords(int semitones);

    // The selected chord.
    Q_INVOKABLE void selectChord(const QString& trackId, const QString& chordId);
    Q_INVOKABLE void setChordRoot(int root);
    Q_INVOKABLE void setChordQuality(const QString& quality);
    Q_INVOKABLE void setChordInversion(int inversion);
    Q_INVOKABLE void deleteChord();

signals:
    void timelineChanged();
    void gesturesChanged();
    void changed();
    void chordChanged();
    void progressionKeyChanged();

private:
    void refresh();
    void refreshChord();
    void patchHarmony(const QJsonObject& patch);
    quint64 apply(const QString& edit, const QJsonObject& payload);

    QPointer<TimelineModel> m_timeline;
    QPointer<ClipGestureController> m_gestures;
    QString m_clipId;
    QString m_clipName;
    QString m_firstMidiClipId;
    QString m_style;
    QString m_input;
    QString m_chordTrackId;
    int m_octave = 3;
    QString m_order;
    int m_octaves = 1;
    double m_rate = 0.25;
    double m_gate = 0.65;
    int m_seed = 1;
    double m_strumMs = 0;
    QString m_strumDirection;
    QString m_voicing;
    QString m_scale;
    QString m_scaleType;
    int m_scaleKey = 0;
    bool m_active = false;
    QString m_status;
    QString m_pool;
    int m_compIndex = -1;
    std::array<int, 16> m_comp{};
    std::array<bool, 16> m_ties{};
    std::array<bool, 16> m_accents{};
    std::array<bool, 16> m_hits{};
    double m_clipStartMs = 0;
    double m_clipEndMs = 0;
    QString m_selectedTrack;
    QString m_selectedChord;
    bool m_hasChord = false;
    int m_chordRoot = 0;
    QString m_chordQuality;
    int m_chordInversion = 0;
    int m_chordToneCount = 3;
    QString m_chordLabel;
    int m_progressionKey = 0;
    bool m_progressionKeySet = false;
    int m_progressionIndex = -1;
    nt::server::NamedRowsModel* m_steps;
    nt::server::NamedRowsModel* m_chordTracks;
    nt::server::NamedRowsModel* m_progressions;
    nt::server::NamedRowsModel* m_compLibrary;
    nt::server::NamedRowsModel* m_qualities;
    nt::server::NamedRowsModel* m_pitches;
    QPointer<ChordSelection> m_selection;
};

// The chords of one chord track, for its lane: one row per chord, in time order.
// It follows the timeline's ChordSelection.
// UI thread only.
class ChordLaneModel : public QAbstractListModel {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY timelineChanged)
    Q_PROPERTY(QString trackId READ trackId WRITE setTrackId NOTIFY trackIdChanged)
    Q_PROPERTY(int count READ count NOTIFY countChanged)
    // Ticks to ms and back on the document grid, for drawing and snapping.
    Q_PROPERTY(double beatMs READ beatMs NOTIFY countChanged)
    Q_PROPERTY(double barMs READ barMs NOTIFY countChanged)
public:
    enum Role { ChordIdRole = Qt::UserRole + 1, StartMsRole, DurationMsRole, LabelRole, RootRole, SelectedRole };

    explicit ChordLaneModel(QObject* parent = nullptr);
    Q_DISABLE_COPY_MOVE(ChordLaneModel)
    ~ChordLaneModel() override = default;

    TimelineModel* timeline() const { return m_timeline.data(); }
    void setTimeline(TimelineModel* timeline);
    QString trackId() const { return m_trackId; }
    void setTrackId(const QString& trackId);
    int count() const { return static_cast<int>(m_rows.size()); }
    double beatMs() const;
    double barMs() const;

    int rowCount(const QModelIndex& parent = {}) const override;
    QVariant data(const QModelIndex& index, int role) const override;
    QHash<int, QByteArray> roleNames() const override;

    // A chord one bar long at the bar under `atMs` (web: a click on an empty spot),
    // with the root of the progression key. Selects it.
    Q_INVOKABLE void addAt(double atMs);
    // A chord over `[fromMs, toMs)` snapped to beats (web: a drag across empty space).
    Q_INVOKABLE void draw(double fromMs, double toMs);
    // Moves or resizes a chord to `[startMs, startMs + durationMs)`, snapped to beats.
    Q_INVOKABLE void place(const QString& chordId, double startMs, double durationMs);
    Q_INVOKABLE void select(const QString& chordId);
    Q_INVOKABLE void remove(const QString& chordId);

signals:
    void timelineChanged();
    void trackIdChanged();
    void countChanged();

private:
    struct Row {
        QString id;
        double startMs = 0;
        double durationMs = 0;
        QString label;
        int root = 0;
        std::int64_t startTick = 0;
        std::int64_t durationTick = 0;
        int inversion = 0;
        QString quality;
    };
    void reload();
    void placeTicks(const QString& id, std::int64_t startTick, std::int64_t durationTick, int root, const QString& quality,
                    int inversion);

    QPointer<TimelineModel> m_timeline;
    QString m_trackId;
    std::vector<Row> m_rows;
    QPointer<ChordSelection> m_selection;
};

}  // namespace nt::midi
