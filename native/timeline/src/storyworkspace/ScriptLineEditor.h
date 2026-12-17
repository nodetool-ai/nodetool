#pragma once
#include "aiassist/AssistController.h"
#include <QJsonObject>
#include <QObject>
#include <QPointer>
#include <QtQmlIntegration/qqmlintegration.h>
#include <optional>
#include <vector>

// UI thread only. Applies the web script editor's line, section and speaker
// edits to the script that an AssistController holds open, and keeps the undo
// and redo history of the edits it saved. Each edit is one compare-and-swap
// save through AssistController::saveScript. Undo saves the document from
// before the edit, so it is refused when the server document no longer
// matches the document that the edit produced. Any save that this object did
// not make clears the history.
class ScriptLineEditor : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(AssistController* controller READ controller WRITE setController NOTIFY controllerChanged)
    Q_PROPERTY(bool canUndo READ canUndo NOTIFY historyChanged)
    Q_PROPERTY(bool canRedo READ canRedo NOTIFY historyChanged)
    Q_PROPERTY(bool saving READ saving NOTIFY historyChanged)
    Q_PROPERTY(QString error READ error NOTIFY historyChanged)
public:
    using QObject::QObject;
    AssistController* controller() const { return m_controller; }
    void setController(AssistController* controller);
    bool canUndo() const { return !m_undo.empty(); }
    bool canRedo() const { return !m_redo.empty(); }
    bool saving() const { return m_pending.has_value(); }
    QString error() const { return m_error; }

    Q_INVOKABLE bool removeLine(const QString& lineId);
    // Each returns the new line's id, or an empty string when nothing saved.
    Q_INVOKABLE QString insertLine(const QString& anchorLineId, bool above);
    Q_INVOKABLE QString appendLineToSection(const QString& sectionId);
    Q_INVOKABLE QString duplicateLine(const QString& lineId);
    // Keeps `before` on the line and moves `after` to a new line below it.
    Q_INVOKABLE QString splitLine(const QString& lineId, const QString& before, const QString& after);
    Q_INVOKABLE bool moveLine(const QString& lineId, int delta);
    Q_INVOKABLE bool canMoveLine(const QString& lineId, int delta) const;
    // Appends a section with one empty line and returns the line's id.
    Q_INVOKABLE QString addSection(const QString& title);
    Q_INVOKABLE bool setSectionTitle(const QString& sectionId, const QString& title);
    Q_INVOKABLE bool removeSection(const QString& sectionId);
    // Adds a speaker named "Speaker N", assigns it to the line, if given, and
    // returns the speaker's id.
    Q_INVOKABLE QString addSpeaker(const QString& lineId);
    Q_INVOKABLE bool removeSpeaker(const QString& speakerId);
    // AssistController::updateScriptLine and saveScriptLineDraft, with history.
    Q_INVOKABLE bool updateLine(const QString& lineId, const QJsonObject& fields);
    Q_INVOKABLE bool saveLine(const QString& lineId);
    Q_INVOKABLE bool undo();
    Q_INVOKABLE bool redo();
signals:
    void controllerChanged();
    void historyChanged();
private:
    enum class Kind { Edit, Undo, Redo };
    // `expected` is the document a step leaves on the server, and `target` the
    // document that reverting the step saves.
    struct Step { QJsonObject expected; QJsonObject target; };
    struct Pending {
        Kind kind = Kind::Edit;
        QString scriptId;
        QJsonObject before;
        // A line draft to put back when the save fails.
        QString draftLineId;
        QString draftText;
    };
    QJsonObject script() const;
    bool canEdit() const;
    bool begin(Kind kind, const QJsonObject& source);
    QString draftText(const QString& lineId) const;
    bool save(const QJsonObject& source, const QJsonObject& updated, const QString& draftLineId = {}, const QString& text = {});
    bool restore(Kind kind);
    void abandon();
    void observe();
    void clearHistory(const QString& error = {});
    QPointer<AssistController> m_controller;
    QMetaObject::Connection m_changedConnection;
    std::vector<Step> m_undo;
    std::vector<Step> m_redo;
    std::optional<Pending> m_pending;
    QString m_scriptId;
    QString m_error;
};
