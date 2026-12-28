#pragma once
// QML bridge over StoryboardMarkdown: exposes serialize, parse, live
// diagnostics, outline entries, dirty tracking, and safe workspace updates
// without copying JSON/QVariant documents on hot paths.
//
// Thread affinity: UI thread only.

#include "StoryboardMarkdown.h"

#include <QAbstractListModel>
#include <QJsonObject>
#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariant>
#include <QVariantMap>
#include <QVector>
#include <QtQmlIntegration/qqmlintegration.h>

// Row-level list model of StoryboardMarkdown parse diagnostics.
// Thread affinity: UI thread only.
class StoryboardMarkdownDiagnosticsModel : public QAbstractListModel {
    Q_OBJECT
    Q_PROPERTY(int count READ count NOTIFY countChanged)
public:
    enum Role {
        LineRole = Qt::UserRole + 1,
        DisplayLineRole,
        CodeRole,
        MessageRole
    };

    explicit StoryboardMarkdownDiagnosticsModel(QObject* parent = nullptr);

    int rowCount(const QModelIndex& parent = {}) const override;
    QVariant data(const QModelIndex& index, int role) const override;
    QHash<int, QByteArray> roleNames() const override;

    int count() const { return static_cast<int>(m_entries.size()); }
    const QVector<nt::storyboard::MarkdownWarning>& entries() const { return m_entries; }
    void setEntries(QVector<nt::storyboard::MarkdownWarning> next);

signals:
    void countChanged();

private:
    QVector<nt::storyboard::MarkdownWarning> m_entries;
};

// Row-level list model of heading entries (board title, acts, scenes, shots)
// extracted from StoryboardMarkdown parse lines.
// Thread affinity: UI thread only.
class StoryboardMarkdownOutlineModel : public QAbstractListModel {
    Q_OBJECT
    Q_PROPERTY(int count READ count NOTIFY countChanged)
public:
    struct Entry {
        int line = 0;
        QString role;
        QString title;
        int shotNumber = 0;
        QString shotId;
        QString status;
        bool hasWarning = false;
        QString warningMessage;

        bool operator==(const Entry& other) const = default;
    };

    enum Role {
        LineRole = Qt::UserRole + 1,
        DisplayLineRole,
        EntryRoleRole,
        TitleRole,
        ShotNumberRole,
        ShotIdRole,
        StatusRole,
        HasWarningRole,
        WarningMessageRole
    };

    explicit StoryboardMarkdownOutlineModel(QObject* parent = nullptr);

    int rowCount(const QModelIndex& parent = {}) const override;
    QVariant data(const QModelIndex& index, int role) const override;
    QHash<int, QByteArray> roleNames() const override;

    int count() const { return static_cast<int>(m_entries.size()); }
    const QVector<Entry>& entries() const { return m_entries; }
    void setEntries(QVector<Entry> next);

signals:
    void countChanged();

private:
    QVector<Entry> m_entries;
};

// QML-facing controller for StoryboardTextView.
// Owns its diagnostics and outline models directly as value members.
// Thread affinity: UI thread only.
class StoryboardMarkdownBridge : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(QString markdown READ markdown WRITE setMarkdown NOTIFY markdownChanged)
    Q_PROPERTY(bool dirty READ dirty NOTIFY dirtyChanged)
    Q_PROPERTY(bool hasWarnings READ hasWarnings NOTIFY diagnosticsChanged)
    Q_PROPERTY(int warningCount READ warningCount NOTIFY diagnosticsChanged)
    Q_PROPERTY(QString firstDiagnostic READ firstDiagnostic NOTIFY diagnosticsChanged)
    Q_PROPERTY(int shotCount READ shotCount NOTIFY outlineChanged)
    Q_PROPERTY(int sceneCount READ sceneCount NOTIFY outlineChanged)
    Q_PROPERTY(QStringList shotOrder READ shotOrder NOTIFY outlineChanged)
    Q_PROPERTY(QAbstractListModel* diagnosticsModel READ diagnosticsModel CONSTANT)
    Q_PROPERTY(QAbstractListModel* outlineModel READ outlineModel CONSTANT)
public:
    explicit StoryboardMarkdownBridge(QObject* parent = nullptr);
    ~StoryboardMarkdownBridge() override = default;

    QString markdown() const { return m_markdown; }
    void setMarkdown(const QString& text);

    bool dirty() const { return m_dirty; }
    bool hasWarnings() const { return m_diagnosticsModel.count() > 0; }
    int warningCount() const { return m_diagnosticsModel.count(); }
    QString firstDiagnostic() const;

    int shotCount() const { return m_shotCount; }
    int sceneCount() const { return m_sceneCount; }
    QStringList shotOrder() const { return m_shotOrder; }

    QAbstractListModel* diagnosticsModel() { return &m_diagnosticsModel; }
    const StoryboardMarkdownDiagnosticsModel& diagnostics() const { return m_diagnosticsModel; }
    QAbstractListModel* outlineModel() { return &m_outlineModel; }

    // Serialize a storyboard document map (and optional entities map keyed by id) to Markdown.
    Q_INVOKABLE QString serialize(const QVariantMap& document, const QVariantMap& entities = {}) const;

    // Load a storyboard document as the clean baseline, serialize it, and parse outline/diagnostics.
    Q_INVOKABLE void loadDocument(const QVariantMap& document, const QVariantMap& entities = {});

    // Parse Markdown against currentDoc (or the loaded baseline when currentDoc is empty).
    // Returns true when parsed with zero warnings. Always updates diagnostics, outline, and dirty state.
    Q_INVOKABLE bool parse(const QString& markdown, const QVariantMap& currentDoc = {}, const QVariantMap& entities = {});

    // One-shot boundary accessor returning the last parsed storyboard document as a QVariant(QVariantMap).
    Q_INVOKABLE QVariant parsedDocument() const;

    // One-shot accessor returning {line, displayLine, code, message} as QVariant(QVariantMap).
    Q_INVOKABLE QVariant diagnosticAt(int index) const;

    // UTF-16 character offset in markdown() for the start of a 0-based line number.
    Q_INVOKABLE int lineOffsetForLine(int line) const;

    // Commit the current parsed document to a StoryWorkspace-compatible QObject safely
    // (calls replaceResource + save when not in serviceMode), marks clean, and emits documentApplied.
    Q_INVOKABLE bool applyToWorkspace(QObject* workspace);

    // Emit documentApplied with the latest parsed document and mark the current markdown clean.
    Q_INVOKABLE bool apply();

    // Revert markdown back to the last loaded/applied baseline and re-parse.
    Q_INVOKABLE void reset();

    // Mark current markdown as synced with the board.
    Q_INVOKABLE void markClean();

    // Confirm a specific synced baseline (markdown + document) without overwriting
    // a newer in-progress editing buffer in m_markdown.
    void confirmBaseline(const QString& syncedMarkdown, const QJsonObject& baseDocument);

signals:
    void markdownChanged();
    void dirtyChanged();
    void diagnosticsChanged();
    void outlineChanged();
    void documentApplied(const QVariantMap& patch);

private:
    static nt::storyboard::MarkdownEntities toMarkdownEntities(const QVariantMap& entities);
    static QVector<StoryboardMarkdownOutlineModel::Entry> buildOutline(
        const QStringList& lines, const nt::storyboard::MarkdownParse& parsed);

    void setDirty(bool next);
    bool runParse(const QString& markdown, const QJsonObject* base, const nt::storyboard::MarkdownEntities& entities);

    StoryboardMarkdownDiagnosticsModel m_diagnosticsModel;
    StoryboardMarkdownOutlineModel m_outlineModel;
    QString m_markdown;
    QString m_syncedMarkdown;
    QJsonObject m_baseDocument;
    bool m_hasBaseDocument = false;
    QJsonObject m_parsedDocument;
    bool m_hasParsedDocument = false;
    nt::storyboard::MarkdownEntities m_entities;
    QStringList m_shotOrder;
    int m_shotCount = 0;
    int m_sceneCount = 0;
    bool m_dirty = false;
};
