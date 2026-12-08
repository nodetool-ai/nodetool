#pragma once

#include <QObject>
#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QPointer>
#include <QSet>
#include <memory>
#include <QVariantList>
#include <QtQmlIntegration/qqmlintegration.h>

#include "model/TimelineTypes.h"
#include "model/generated/TimelineSchema.h"
#include <cstddef>
#include <vector>

struct ChangeSet;
class TimelineModel;
Q_MOC_INCLUDE("model/TimelineModel.h")

// UI-thread drag value. The renderer reads it only during scene-graph sync.
struct NoteDragValue {
    Q_GADGET
    QML_VALUE_TYPE(noteDragValue)
    Q_PROPERTY(double startTick MEMBER startTick)
    Q_PROPERTY(double durationTick MEMBER durationTick)
    Q_PROPERTY(int pitch MEMBER pitch)
    Q_PROPERTY(int velocity MEMBER velocity)
public:
    double startTick = 0;
    double durationTick = 1;
    int pitch = -1;
    int velocity = 100;
};

struct PianoRollNote {
    Q_GADGET
    QML_VALUE_TYPE(pianoRollNote)
    Q_PROPERTY(QString id MEMBER id)
    Q_PROPERTY(int pitch MEMBER pitch)
    Q_PROPERTY(int velocity MEMBER velocity)
    Q_PROPERTY(double startTick MEMBER startTick)
    Q_PROPERTY(double durationTick MEMBER durationTick)
    Q_PROPERTY(bool muted MEMBER muted)
    Q_PROPERTY(int channel MEMBER channel)
    Q_PROPERTY(int releaseVelocity MEMBER releaseVelocity)
public:
    QString id;
    int pitch = -1;
    int velocity = 100;
    double startTick = 0;
    double durationTick = 1;
    bool muted = false;
    int channel = 0;
    int releaseVelocity = 0;
    bool operator==(const PianoRollNote&) const = default;
};

struct PianoRollNoteSummary {
    Q_GADGET
    QML_VALUE_TYPE(pianoRollNoteSummary)
    Q_PROPERTY(int low MEMBER low)
    Q_PROPERTY(int high MEMBER high)
    Q_PROPERTY(double from MEMBER from)
    Q_PROPERTY(double to MEMBER to)
    Q_PROPERTY(QList<int> pitches MEMBER pitches)
public:
    int low = 48;
    int high = 72;
    double from = 0;
    double to = 0;
    QList<int> pitches;
    bool operator==(const PianoRollNoteSummary&) const = default;
};

struct SelectionFieldState {
    Q_GADGET
    QML_VALUE_TYPE(selectionFieldState)
    Q_PROPERTY(bool mixed MEMBER mixed)
    Q_PROPERTY(int value MEMBER value)
public:
    bool mixed = false;
    int value = 0;
    bool operator==(const SelectionFieldState&) const = default;
};

struct NoteSelectionSummary {
    Q_GADGET
    QML_VALUE_TYPE(noteSelectionSummary)
    Q_PROPERTY(int count MEMBER count)
    Q_PROPERTY(SelectionFieldState channel MEMBER channel)
    Q_PROPERTY(SelectionFieldState releaseVelocity MEMBER releaseVelocity)
    Q_PROPERTY(int velocity MEMBER velocity)
    Q_PROPERTY(int pitch MEMBER pitch)
    Q_PROPERTY(double startTick MEMBER startTick)
public:
    int count = 0;
    SelectionFieldState channel;
    SelectionFieldState releaseVelocity;
    int velocity = 100;
    int pitch = -1;
    double startTick = 0;
    bool operator==(const NoteSelectionSummary&) const = default;
};

// The piano roll's view of one midi clip (web PianoRoll.tsx): its notes, its
// window and the tempo, with tick <-> timeline-ms math. Notes are measured in
// ticks (960 per quarter) from the clip's content start, so a trimmed window
// hides notes and does not delete them. Gestures keep a typed overlay and
// commit one named MIDI patch. Controller lanes use `midi.setControllers`.
// UI thread only.
class PianoRollController : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY timelineChanged)
    Q_PROPERTY(QString clipId READ clipId WRITE setClipId NOTIFY clipIdChanged)
    Q_PROPERTY(bool valid READ valid NOTIFY clipChanged)
    Q_PROPERTY(bool editable READ editable NOTIFY clipChanged)
    Q_PROPERTY(QVariantMap regionParams READ regionParams NOTIFY clipChanged)
    Q_PROPERTY(QString clipName READ clipName NOTIFY clipChanged)
    // The clip's own color and its track's, as stored ("" when none), and the track's name.
    Q_PROPERTY(QString clipColor READ clipColor NOTIFY clipChanged)
    Q_PROPERTY(QString trackColor READ trackColor NOTIFY clipChanged)
    Q_PROPERTY(QString trackName READ trackName NOTIFY clipChanged)
    // The tonic of the document key ("C", "Eb", ...), or "" when the document has none.
    Q_PROPERTY(QString keyTonic READ keyTonic NOTIFY clipChanged)
    // Legacy list access remains for the step editor and the frozen Canvas oracle.
    Q_PROPERTY(QVariantList notes READ notes NOTIFY notesChanged)
    Q_PROPERTY(int noteRevision READ noteRevision NOTIFY notesChanged)
    Q_PROPERTY(PianoRollNoteSummary noteSummary READ noteSummary NOTIFY noteSummaryChanged)
    Q_PROPERTY(bool toolActive READ toolActive NOTIFY toolChanged)
    Q_PROPERTY(bool noteDragActive READ noteDragActive NOTIFY noteDragChanged)
    // The controller lanes of the clip (cc, pitch bend, pressure), as stored.
    Q_PROPERTY(QVariantList controllers READ controllers NOTIFY controllersChanged)
    Q_PROPERTY(double startMs READ startMs NOTIFY positionChanged)
    Q_PROPERTY(double inPointMs READ inPointMs NOTIFY windowChanged)
    Q_PROPERTY(double durationMs READ durationMs NOTIFY windowChanged)
    Q_PROPERTY(double bpm READ bpm NOTIFY tempoChanged)
    Q_PROPERTY(double offsetMs READ offsetMs NOTIFY tempoChanged)
    Q_PROPERTY(double beatsPerBar READ beatsPerBar NOTIFY tempoChanged)
    Q_PROPERTY(double beatUnit READ beatUnit NOTIFY tempoChanged)
    // The clip window, in content ticks.
    Q_PROPERTY(double windowFromTick READ windowFromTick NOTIFY windowChanged)
    Q_PROPERTY(double windowToTick READ windowToTick NOTIFY windowChanged)
    Q_PROPERTY(int maxNotes READ maxNotes CONSTANT)

  public:
    using QObject::QObject;

    TimelineModel* timeline() const;
    void setTimeline(TimelineModel* timeline);
    QString clipId() const { return m_clipId; }
    void setClipId(const QString& clipId);

    const nt::schema::List<nt::schema::MidiNote>& typedNotes() const;
    // Immutable persistent note list shared with TimelineModel and NoteLayerItem (D3, D8).
    nt::schema::List<nt::schema::MidiNote> noteStorage() const;
    bool valid() const { return m_valid; }
    bool editable() const;
    QVariantMap regionParams() const { return m_regionParams; }
    QString clipName() const { return m_clipName; }
    QString clipColor() const { return m_clipColor; }
    QString trackColor() const { return m_trackColor; }
    QString trackName() const { return m_trackName; }
    QString keyTonic() const { return m_keyTonic; }
    QVariantList notes() const;
    QVariantList controllers() const { return m_controllers; }
    double startMs() const { return m_startMs; }
    double inPointMs() const { return m_inPointMs; }
    double durationMs() const { return m_durationMs; }
    double bpm() const { return m_bpm; }
    double offsetMs() const { return m_offsetMs; }
    double beatsPerBar() const { return m_beatsPerBar; }
    double beatUnit() const { return m_beatUnit; }
    double windowFromTick() const { return msToTicks(m_inPointMs); }
    double windowToTick() const { return msToTicks(m_inPointMs + m_durationMs); }
    int maxNotes() const;

    // Content ticks <-> timeline milliseconds, through the clip's start and in-point.
    Q_INVOKABLE double tickToTimelineMs(double tick) const;
    Q_INVOKABLE double timelineMsToTick(double ms) const;
    // Ticks of one grid step: "bar", "beat" or a note division such as "1/16".
    Q_INVOKABLE double gridStepTicks(const QString& division) const;
    // The drawn grid in content ticks between two content ticks (at most 2048 lines).
    Q_INVOKABLE QVariantList gridTicks(const QString& division, double fromTick, double toTick) const;
    // Writes the notes as one undo entry. False when nothing was written.
    Q_INVOKABLE bool setNotes(const QVariantList& notes);
    Q_INVOKABLE bool patchNotes(const QVariantList& notes);
    Q_INVOKABLE bool beginNoteDrag(const QStringList& ids, const QString& kind);
    Q_INVOKABLE void updateNoteDrag(double ticks, double pitch, double minimum = 1, const QList<int>& rows = {}, const QList<int>& scale = {});
    Q_INVOKABLE bool commitNoteDrag(bool noOverlap = false);
    Q_INVOKABLE void cancelNoteDrag();
    bool noteDragActive() const { return !m_dragKind.isEmpty(); }
    Q_INVOKABLE QStringList noteDragIds() const;
    Q_INVOKABLE int noteDragRow(const QString& id) const;
    Q_INVOKABLE NoteDragValue previewNote(const QString& id) const;
    // Writes the controller lanes as one `midi.setControllers` undo entry.
    Q_INVOKABLE bool setControllers(const QVariantList& controllers);
    // Writes a mixed note/controller selection as one undo entry.
    Q_INVOKABLE bool setEvents(const QVariantList& notes, const QVariantList& controllers);
    Q_INVOKABLE QString newNoteId() const;
    int noteRevision() const { return m_noteRevision; }
    PianoRollNoteSummary noteSummary() const { return m_noteSummary; }
    Q_INVOKABLE PianoRollNote noteAtRow(int row) const;
    Q_INVOKABLE PianoRollNote noteById(const QString& id) const;
    Q_INVOKABLE int expressionPointCount(const QString& id, const QString& key) const;
    Q_INVOKABLE QString selectedNotesJson(const QStringList& ids) const;
    Q_INVOKABLE QStringList selectNotes(const QString& action, const QStringList& ids = {}, double tick = 0) const;
    Q_INVOKABLE bool patchSelection(const QVariantList& values, const QStringList& replacedIds);
    // Moves the notes `ids` by one shared tick and semitone delta as one undo entry. The delta is
    // clamped so that no note leaves tick 0 or the pitch range. False when nothing moves.
    Q_INVOKABLE bool moveSelection(const QStringList& ids, double deltaTick, double deltaPitch);
    // Changes the length of the notes `ids` by `deltaTick`, never below `minTick`, as one undo entry.
    Q_INVOKABLE bool resizeSelection(const QStringList& ids, double deltaTick, double minTick = 1);
    // The inspector values of the notes `ids`, including the tool preview, read without a note
    // conversion: {count, channel: {mixed, value}, releaseVelocity: {mixed, value}, and the
    // velocity, pitch and startTick of the earliest note}. The pitch is -1 when no note is found.
    Q_INVOKABLE NoteSelectionSummary selectionSummary(const QStringList& ids) const;
    Q_INVOKABLE QStringList splitNotes(const QStringList& ids, double tick);
    Q_INVOKABLE bool glueNotes(const QStringList& ids);
    Q_INVOKABLE bool finishNotes(const QString& action, const QStringList& ids);
    Q_INVOKABLE bool removeNotes(const QStringList& ids);
    Q_INVOKABLE bool beginTool(const QString& kind);
    Q_INVOKABLE QString previewAdd(int pitch, double tick, double duration, bool unique = false);
    Q_INVOKABLE void previewLength(const QString& id, double duration);
    Q_INVOKABLE void previewErase(const QString& id);
    Q_INVOKABLE void previewExpression(const QString& id, const QString& key, const QVariantList& points);
    Q_INVOKABLE bool commitTool();
    Q_INVOKABLE void cancelTool();
    bool toolActive() const { return !m_toolKind.isEmpty(); }
    const std::vector<nt::schema::MidiNote>& toolNotes() const { return m_toolNotes; }
    QStringList toolHiddenIds() const;


  signals:
    void timelineChanged();
    void clipIdChanged();
    void clipChanged();
    void positionChanged();
    void windowChanged();
    void tempoChanged();
    void notesChanged();
    void noteSummaryChanged();
    void notesReset();
    void notesPatched(const QStringList& ids);
    void noteDragChanged();
    void controllersChanged();
    void toolChanged();

  private:
    PianoRollNoteSummary computeNoteSummary() const;
    QJsonArray selectedNotesArray(const QStringList& ids) const;
    PianoRollNoteSummary m_noteSummary;
    mutable QSet<QPair<int, double>> m_noteOnsets;
    mutable bool m_noteOnsetsValid = false;
    QSet<QPair<int, double>> m_toolOnsets;
    // Shares the immutable persistent note list with TimelineModel roots so
    // note-only updates inspect only changed ranges instead of rescanning all notes.
    nt::schema::List<nt::schema::MidiNote> m_previousNotes;
    bool m_hasPreviousNotes = false;
    bool applyNotesOnlyChange(const ChangeSet& changes);
    int m_noteRevision = 0;
    QString m_toolKind;
    std::vector<nt::schema::MidiNote> m_toolNotes;
    QSet<QString> m_toolRemoved;
    bool applyPatch(const QString& name, QJsonObject payload);
    // The note that the piano roll shows for `id`: the tool preview first, then the clip note.
    const nt::schema::MidiNote* shownNote(const QString& id) const;
    struct DragNote {
        QString id;
        int row = 0;
        double start = 0;
        double duration = 1;
        int pitch = 60;
        int velocity = 100;
    };
    QString m_dragKind;
    std::vector<DragNote> m_dragNotes;
    QHash<QString, std::size_t> m_dragIndex;
    double m_dragTicks = 0;
    double m_dragPitch = 0;
    double m_dragMinimum = 1;
    QList<int> m_dragRows;
    QList<int> m_dragScale;
    QJsonArray dragPatch() const;
    double msToTicks(double ms) const;
    void reload();

    QPointer<TimelineModel> m_timeline;
    QString m_clipId;
    bool m_valid = false;
    bool m_locked = false;
    QVariantMap m_regionParams;
    QString m_clipName;
    QString m_clipColor;
    QString m_trackColor;
    QString m_trackName;
    QString m_keyTonic;
    QJsonArray m_controllerData;
    QJsonObject m_reloadInputs;
    mutable QVariantList m_notes;
    mutable bool m_notesValid = true;
    QHash<QString, std::size_t> m_noteIndex;
    QVariantList m_controllers;
    double m_startMs = 0;
    double m_inPointMs = 0;
    double m_durationMs = 0;
    double m_bpm = 120;
    double m_offsetMs = 0;
    double m_beatsPerBar = 4;
    double m_beatUnit = 4;
};
