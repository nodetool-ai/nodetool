#pragma once
// Workspace-owned Markdown draft state machine for a storyboard document.
// Outlives StoryboardTextView / Loader destruction, tracks base document
// identity and revision/generation, guards manual Apply and auto-sync against
// stale bases, and waits for real save confirmation before marking Clean.
//
// Thread affinity: UI thread only.

#include "StoryboardMarkdownBridge.h"

#include <QHash>
#include <QJsonObject>
#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariant>
#include <QVariantMap>
#include <QtQmlIntegration/qqmlintegration.h>

class StoryWorkspace;

class StoryboardTextDraft final : public QObject {
    Q_OBJECT
    QML_ELEMENT
    QML_UNCREATABLE("Owned by StoryWorkspace")
    Q_PROPERTY(State state READ state NOTIFY stateChanged)
    Q_PROPERTY(QString stateName READ stateName NOTIFY stateChanged)
    Q_PROPERTY(QString markdown READ markdown WRITE setMarkdown NOTIFY markdownChanged)
    Q_PROPERTY(bool dirty READ dirty NOTIFY stateChanged)
    Q_PROPERTY(bool conflict READ conflict NOTIFY stateChanged)
    Q_PROPERTY(bool canApply READ canApply NOTIFY stateChanged)
    Q_PROPERTY(bool canRetrySave READ canRetrySave NOTIFY stateChanged)
    Q_PROPERTY(bool busy READ busy NOTIFY stateChanged)
    Q_PROPERTY(QString statusError READ statusError NOTIFY stateChanged)
    Q_PROPERTY(bool hasWarnings READ hasWarnings NOTIFY diagnosticsChanged)
    Q_PROPERTY(int warningCount READ warningCount NOTIFY diagnosticsChanged)
    Q_PROPERTY(QString firstDiagnostic READ firstDiagnostic NOTIFY diagnosticsChanged)
    Q_PROPERTY(int shotCount READ shotCount NOTIFY outlineChanged)
    Q_PROPERTY(int sceneCount READ sceneCount NOTIFY outlineChanged)
    Q_PROPERTY(QStringList shotOrder READ shotOrder NOTIFY outlineChanged)
    Q_PROPERTY(QAbstractListModel* diagnosticsModel READ diagnosticsModel CONSTANT)
    Q_PROPERTY(QAbstractListModel* outlineModel READ outlineModel CONSTANT)
    Q_PROPERTY(StoryboardMarkdownBridge* bridge READ bridge CONSTANT)
    Q_PROPERTY(quint64 draftGeneration READ draftGeneration NOTIFY markdownChanged)
public:
    enum class State {
        Clean,
        Dirty,
        Invalid,
        Conflict,
        Applying,
        Saving,
        SaveFailed
    };
    Q_ENUM(State)

    explicit StoryboardTextDraft(StoryWorkspace* workspace);
    ~StoryboardTextDraft() override = default;

    State state() const { return m_state; }
    QString stateName() const;
    QString markdown() const { return m_markdown; }
    bool dirty() const { return m_state != State::Clean || m_markdown != m_confirmedMarkdown || m_mutationAccepted; }
    bool hasAnyDirtyDraft() const { return dirty() || !m_parkedDrafts.isEmpty(); }
    bool conflict() const { return m_hasConflict || m_state == State::Conflict; }
    bool busy() const { return m_state == State::Applying || m_state == State::Saving; }
    bool canApply() const;
    bool canRetrySave() const;
    QString statusError() const { return m_statusError; }

    bool hasWarnings() const { return m_bridge.hasWarnings(); }
    int warningCount() const { return m_bridge.warningCount(); }
    QString firstDiagnostic() const { return m_bridge.firstDiagnostic(); }
    int shotCount() const { return m_bridge.shotCount(); }
    int sceneCount() const { return m_bridge.sceneCount(); }
    QStringList shotOrder() const { return m_bridge.shotOrder(); }

    QAbstractListModel* diagnosticsModel() { return m_bridge.diagnosticsModel(); }
    QAbstractListModel* outlineModel() { return m_bridge.outlineModel(); }
    StoryboardMarkdownBridge* bridge() { return &m_bridge; }
    quint64 draftGeneration() const { return m_draftGeneration; }

    Q_INVOKABLE void setMarkdown(const QString& text);
    Q_INVOKABLE void setEntities(const QVariantMap& entities);
    Q_INVOKABLE bool parseNow();
    Q_INVOKABLE bool apply();
    Q_INVOKABLE bool retrySave();
    Q_INVOKABLE void reloadFromWorkspace();
    Q_INVOKABLE void discard();
    Q_INVOKABLE int lineOffsetForLine(int line) const;
    Q_INVOKABLE QVariant diagnosticAt(int index) const;

signals:
    void stateChanged();
    void markdownChanged();
    void diagnosticsChanged();
    void outlineChanged();
    void documentApplied(const QVariantMap& patch);

private slots:
    void onWorkspaceResourceChanged();
    void onWorkspaceChanged();
    void onWorkspaceSaveFinished(bool ok, const QString& error);

private:
    struct ParkedDraft {
        QJsonObject baseDocument;
        qint64 baseServiceRevision = -1;
        quint64 baseLocalGeneration = 0;
        QString markdown;
        QString confirmedMarkdown;
        QString submittedMarkdown;
        QJsonObject submittedDocument;
        quint64 draftGeneration = 0;
        quint64 submittedGeneration = 0;
        State state = State::Dirty;
        bool hasConflict = false;
        bool mutationAccepted = false;
        bool retainedServiceEdit = false;
        QString statusError;
    };

    void parkActiveDraft();
    bool restoreParkedDraft(const QString& documentId, const QJsonObject& resource);
    void resetToWorkspace(const QJsonObject& resource);
    bool parseAgainstBase();
    bool hasBlockingWarnings() const;
    void setState(State next);
    bool isBaseCurrent(const QJsonObject& activeResource) const;

    StoryWorkspace* m_workspace = nullptr;
    StoryboardMarkdownBridge m_bridge;
    QVariantMap m_entities;
    QString m_documentId;
    QJsonObject m_baseDocument;
    qint64 m_baseServiceRevision = -1;
    quint64 m_baseLocalGeneration = 0;

    QString m_markdown;
    QString m_confirmedMarkdown;
    QJsonObject m_parsedDocument;
    bool m_hasParsedDocument = false;

    quint64 m_draftGeneration = 0;
    quint64 m_submittedGeneration = 0;
    QString m_submittedMarkdown;
    QJsonObject m_submittedDocument;

    State m_state = State::Clean;
    bool m_hasConflict = false;
    bool m_mutationAccepted = false;
    bool m_inLocalApply = false;
    bool m_saveHandledSync = false;
    bool m_serviceApplied = false;
    bool m_retainedServiceEdit = false;
    QString m_statusError;
    QHash<QString, ParkedDraft> m_parkedDrafts;
};
