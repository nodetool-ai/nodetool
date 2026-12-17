#pragma once
// The Assistant's edits as proposals (issue #8146). While a tool call runs in staged mode, each
// document commit lands here instead of the undo stack: the live document stays as it was until
// the person keeps an edit. One tool call is one group. Filler removal is split into one edit per
// cut, so the person can keep 7 of 10. Keep and Reject follow Scarlet's review queue
// (github.com/Forward-Future/scarlet, MIT), reimplemented on the typed document.
#include "model/TimelineModel.h"
#include <QJsonObject>
#include <QAbstractListModel>
#include <QObject>
#include <QSet>
#include <QPointer>
#include <QVariantList>
#include <functional>
#include <memory>
#include <optional>
#include <QtQmlIntegration/qqmlintegration.h>

#include "aiassist/CandidatePreview.h"

namespace nt::aiassist {
// Why an edit was proposed: the tool call and what the model said about it.
struct ReviewOrigin {
    QString tool;
    QString command;
    bool needsReview = false;
    QString reason;
    QString summary;
};
// A time span in sequence time, start inclusive, end exclusive.
struct ReviewSpan {
    double startMs = 0;
    double endMs = 0;
};
}

// The review panel's rows: one QVariantHash per row, keyed by role name. Reset as a whole when the
// queue changes, which happens on a tool call or a decision, never on a playback tick.
// GUI thread only.
class ReviewRows : public QAbstractListModel {
    Q_OBJECT
    QML_ELEMENT
    QML_UNCREATABLE("AssistantReview owns its rows")
    Q_PROPERTY(int count READ rowCount NOTIFY countChanged)
public:
    ReviewRows(QList<QByteArray> roles, QObject* parent);
    int rowCount(const QModelIndex& parent = {}) const override { return parent.isValid() ? 0 : int(m_rows.size()); }
    QVariant data(const QModelIndex& index, int role) const override;
    QHash<int, QByteArray> roleNames() const override;
    void setRows(QList<QVariantHash> rows);
    const QList<QVariantHash>& rows() const { return m_rows; }
signals:
    void countChanged();
private:
    QList<QByteArray> m_roles;
    QList<QVariantHash> m_rows;
};

// GUI thread only. Owned by its timeline (forTimeline), or by the caller in a test.
class AssistantReview : public QObject {
    Q_OBJECT
    QML_ELEMENT
    QML_UNCREATABLE("Use AssistantReviewRegistry.forTimeline")
    // Edits the model flagged, then edits that can no longer apply.
    Q_PROPERTY(ReviewRows* flagged READ flagged CONSTANT)
    // Each group with an open routine edit: a header row, then its edits when the group is open.
    Q_PROPERTY(ReviewRows* routine READ routine CONSTANT)
    Q_PROPERTY(int pendingCount READ pendingCount NOTIFY changed)
    Q_PROPERTY(QString focusedId READ focusedId NOTIFY changed)
    Q_PROPERTY(QString focusedSummary READ focusedSummary NOTIFY changed)
    Q_PROPERTY(QString focusedReason READ focusedReason NOTIFY changed)
    Q_PROPERTY(QString focusedState READ focusedState NOTIFY changed)
    Q_PROPERTY(int focusedAttempt READ focusedAttempt NOTIFY changed)
    // Earlier attempts of the focused edit, one line each.
    Q_PROPERTY(QString focusedHistory READ focusedHistory NOTIFY changed)
    Q_PROPERTY(bool showingBefore READ showingBefore NOTIFY changed)
    // "staged" (default): the Assistant proposes. "direct": its edits apply at once, as before.
    Q_PROPERTY(QString editMode READ editMode WRITE setEditMode NOTIFY settingsChanged)
    // "less", "balanced" (default) or "more": how often the model flags an edit for review.
    Q_PROPERTY(QString checkLevel READ checkLevel WRITE setCheckLevel NOTIFY settingsChanged)
public:
    enum class State { Proposed, Kept, Rejected, Stale, Revising, Revised };
    struct Edit {
        QString id;
        QString kind;
        QString summary;
        QString reason;
        bool needsReview = false;
        State state = State::Proposed;
        QString staleReason;
        QList<nt::aiassist::ReviewSpan> ranges;  // base time
        QStringList clipIds;
        int attempt = 1;
        QVariantList attempts;  // earlier attempts, oldest first
    };
    struct Proposal {
        QString id;
        QString title;
        QString kind;
        QString label;
        QString editName;
        QJsonObject payload;
        nt::schema::Root base;
        nt::schema::Root after;
        // The document as this proposal last saw it. A change from it is the person's or another
        // proposal's, and stales the edits it overlaps.
        nt::schema::Root expected;
        bool splitCuts = false;
        QList<nt::aiassist::ReviewSpan> keptCuts;  // base time
        nt::aiassist::ReviewOrigin origin;
        QList<Edit> edits;
    };

    explicit AssistantReview(QObject* parent = nullptr);
    Q_DISABLE_COPY_MOVE(AssistantReview)
    ~AssistantReview() override;
    // The review of a timeline, created on first use as its child.
    static AssistantReview* forTimeline(TimelineModel* timeline);
    TimelineModel* timeline() const { return m_timeline; }
    void setTimeline(TimelineModel* model);
    CandidatePreview* preview() const { return m_preview; }
    Q_INVOKABLE void setPreview(CandidatePreview* preview);
    ReviewRows* flagged() const { return m_flagged; }
    ReviewRows* routine() const { return m_routine; }
    // The rows as maps, for tests and the tool result.
    QVariantList needsReview() const;
    QVariantList groups() const;
    int pendingCount() const;
    QString focusedId() const { return m_focused; }
    QVariantMap focused() const;
    QString focusedSummary() const { return focused().value("summary").toString(); }
    QString focusedReason() const { return focused().value("reason").toString(); }
    QString focusedState() const { return focused().value("state").toString(); }
    int focusedAttempt() const { return focused().value("attempt", 1).toInt(); }
    QString focusedHistory() const;
    bool showingBefore() const { return m_showingBefore; }
    QString editMode() const;
    void setEditMode(const QString& mode);
    QString checkLevel() const;
    void setCheckLevel(const QString& level);
    bool staged() const { return editMode() == u"staged"; }

    // One tool call. Commits made while it is open become one group. end() returns what the
    // Assistant is told: {staged, groupId, edits, summary, note}, or empty when nothing was staged.
    void begin(const nt::aiassist::ReviewOrigin& origin);
    QJsonObject end();
    // Runs one Assistant tool call. In staged mode the edit tools propose instead of editing, and
    // the result gains `review` (see end()). Other tools and direct mode run as they are.
    QVariantMap run(const QString& tool, const QVariantMap& args, const std::function<QVariantMap()>& call);
    static bool stagesTool(const QString& tool);
    // An edit that lands after its call returned, such as filler removal after the analysis.
    void expectLater(const QString& editName, const nt::aiassist::ReviewOrigin& origin);

    Q_INVOKABLE bool keep(const QString& editId);
    Q_INVOKABLE bool reject(const QString& editId);
    Q_INVOKABLE bool keepGroup(const QString& groupId);
    Q_INVOKABLE bool rejectGroup(const QString& groupId);
    Q_INVOKABLE bool focus(const QString& editId);
    // Moves the focus to the next (+1) or previous (-1) open edit, in panel order.
    Q_INVOKABLE bool step(int delta);
    // Plays the focused edit with handles: the document before it, or with it.
    Q_INVOKABLE bool showBefore(bool before);
    // Sends the note and the edit to the Assistant. Its next proposal replaces this card.
    Q_INVOKABLE bool sendBack(const QString& editId, const QString& note);
    Q_INVOKABLE void toggleGroup(const QString& groupId);
    Q_INVOKABLE void clear();

    const QList<Proposal>& proposals() const { return m_proposals; }
    // The sentence of the run_command description that says when to set needs_review.
    static QString checkSentence(const QString& level);
    static QString storedCheckLevel();
    static QString stateName(State state);
    // Seconds of picture on each side of an edit in the before/after preview.
    static constexpr double HANDLE_MS = 2000;

signals:
    void changed();
    void settingsChanged();
    // A tool call staged a new group.
    void proposed();
    void sendBackRequested(QString message);
    // The live time the playhead moves to for the focused edit.
    void focusRequested(double timeMs);

private:
    void onCommit(const TimelineModel::StagedCommit& commit);
    void refreshStale();
    bool keepEdits(qsizetype proposal, const QStringList& ids);
    double mapped(const Proposal& proposal, double baseMs) const;
    nt::aiassist::ReviewSpan mapped(const Proposal& proposal, const nt::aiassist::ReviewSpan& span) const;
    std::optional<std::pair<qsizetype, qsizetype>> find(const QString& editId) const;
    QVariantMap editMap(const Proposal& proposal, const Edit& edit) const;
    QStringList order() const;
    bool playFocused();
    void publish();
    ReviewRows* m_flagged;
    ReviewRows* m_routine;
    QSet<QString> m_openGroups;
    QPointer<TimelineModel> m_timeline;
    QPointer<CandidatePreview> m_preview;
    QList<Proposal> m_proposals;
    std::unique_ptr<TimelineModel::StagingScope> m_scope;
    std::optional<nt::aiassist::ReviewOrigin> m_turn;
    QStringList m_turnGroups;
    QHash<QString, nt::aiassist::ReviewOrigin> m_later;
    QString m_revising;
    QString m_focused;
    bool m_showingBefore = false;
    bool m_applying = false;
    quint64 m_serial = 0;
};

// GUI thread only.
class AssistantReviewRegistry : public QObject {
    Q_OBJECT
    QML_ELEMENT
    QML_SINGLETON
public:
    using QObject::QObject;
    Q_INVOKABLE AssistantReview* forTimeline(TimelineModel* timeline) const { return AssistantReview::forTimeline(timeline); }
};
