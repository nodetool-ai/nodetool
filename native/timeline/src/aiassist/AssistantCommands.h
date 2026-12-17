#pragma once
// The editor's commands as Assistant tools: ui_timeline_list_commands, ui_timeline_run_command,
// ui_timeline_read_scopes and ui_timeline_capture_frame, and the three music operations of
// src/music/MusicAssistant.h. Commands come from the registries the keys
// and menus use. The tables in AssistantCommandTable.cpp say which ones the Assistant may run, so a
// new registration fails `nodetool-timeline --audit-assistant-commands` until someone decides.
// The id, enabled state and undo model follow FilmCraft's crates/engine/src/commands.rs at 8c171a0
// (MIT OR Apache-2.0, see licenses/FilmCraft-MIT.txt).
#include "model/TimelineModel.h"
#include "playback/PlaybackClock.h"
#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>
#include <QHash>
#include <QJsonObject>
#include <QObject>
#include <QPointer>
#include <QSet>
#include <QStringList>
#include <QThreadPool>
#include <QVariantMap>
#include <optional>
#include <stop_token>

class ClipGestureController;
class FrameCapture;
class ScopesController;

namespace nt::aiassist {
// What a check of the tables against the registries found. Each list is sorted.
struct CommandAudit {
    QStringList unlisted;    // registered, and neither allowed nor denied
    QStringList stale;       // in a table, and registered nowhere
    QStringList conflicting; // both allowed and denied
    QStringList unrunnable;  // allowed, with no key action, menu entry or edit to run
    int allowed = 0;
    int denied = 0;
    bool clean() const { return unlisted.isEmpty() && stale.isEmpty() && conflicting.isEmpty() && unrunnable.isEmpty(); }
};
// Every id in the key action, built-in action, menu bar, context menu and edit registries.
QSet<QString> registeredCommandIds();
CommandAudit auditCommands(const QSet<QString>& registered = registeredCommandIds());
// Folds the commands pushed since `indexBefore` into one undo entry. A command that pushes
// more than one would otherwise take several undos to reverse.
void foldUndoEntries(TimelineModel& model, int indexBefore, const QString& label);
// The edit a background command applies when its job finishes, or empty.
QString backgroundEditName(const QString& commandId);

// GUI thread only. Worker jobs receive snapshots and post results through queued invocations.
class AssistantCommands : public QObject {
    Q_OBJECT
public:
    AssistantCommands(TimelineModel& model, PlaybackClock& clock, QObject* parent = nullptr);
    ~AssistantCommands() override;
    // The window's TimelineEditor, which holds the gesture controller and the frame capture.
    void setEditor(QObject* editor);
    static QVariantList tools();
    static bool handles(const QString& name);
    // A result with `deferred` set arrives later through toolCompleted, with this call id.
    QVariantMap execute(const QString& name, const QVariantMap& args, const QString& callId = {});
signals:
    void toolCompleted(QString callId, QVariantMap result);

private:
    ClipGestureController* gestures() const;
    FrameCapture* capture() const;
    QString timelineId() const;
    // The reply state as the Assistant reads it. It reuses the summary of each clip node and
    // the marker list while they stay the same, so a reply re-encodes only the rows that changed.
    QVariantMap state(ClipGestureController& gestures) const;
    QJsonObject listCommands(const QJsonObject& args);
    QJsonObject runCommand(const QJsonObject& args);
    QJsonObject readScopes(const QJsonObject& args, const QString& callId);
    QJsonObject captureFrame(const QJsonObject& args, const QString& callId);
    // A shared ui_timeline_* tool run on the server's ops engine (SharedTools.h). Replies later.
    QJsonObject runSharedTool(const QString& name, const QJsonObject& args, const QString& callId);
    // Applies the server's answer as one undo step when the document is still `before`.
    QVariantMap finishSharedTool(const QString& name, const nt::schema::Root& before, const QJsonObject& answer);
    TimelineModel& m_model;
    PlaybackClock& m_clock;
    QPointer<QObject> m_editor;
    ScopesController* m_scopes = nullptr;
    std::stop_source m_pluginStop;
    QThreadPool m_encoder;
    // state() caches, by clip id: the clip node a summary was built from, and the summary.
    struct ClipSummary {
        nt::schema::Box<nt::schema::TimelineClip> node;
        QVariant value;
    };
    mutable QHash<QString, ClipSummary> m_clipSummaries;
    // The clip and marker rows the cached lists were built from.
    mutable nt::schema::Rows<nt::schema::TimelineClip> m_summaryClipRows;
    mutable QVariantList m_summaryClips;
    mutable std::optional<nt::schema::List<nt::schema::TimelineMarker>> m_summaryMarkerRows;
    mutable QVariantList m_summaryMarkers;
    // The marker summaries by marker id, with the marker each was built from.
    mutable QHash<QString, std::pair<nt::schema::TimelineMarker, QVariant>> m_markerSummaries;
    // runCommand's reply state. execute adds it to the reply map, so the clip list is
    // not converted from JSON on each reply.
    std::optional<QVariantMap> m_replyState;
    // The shared tool call in flight, one at a time. Its reply lands on this object's thread.
    std::shared_ptr<nodetool::qt::Receiver> m_receiver;
    nodetool::Task m_sharedTask;
    bool m_sharedBusy = false;
};
}
