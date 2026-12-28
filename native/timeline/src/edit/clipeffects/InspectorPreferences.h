#pragma once

// Typed preference store for timeline inspector sections, active section,
// reference monitor display mode, and visible scopes. Reads legacy
// `inspector/folds` QSettings entries with strict type validation so
// previously corrupted booleans fall back to defaults without losing other keys.
//
// Thread affinity: UI thread only.

#include <QObject>
#include <QSettings>
#include <QString>
#include <QStringList>
#include <QVariantMap>
#include <QtQmlIntegration/qqmlintegration.h>

#include <memory>

class InspectorPreferences final : public QObject {
    Q_OBJECT
    QML_ELEMENT
    QML_UNCREATABLE("Owned by ClipEffectsUi")
    Q_PROPERTY(QString activeInspectorSection READ activeInspectorSection WRITE setActiveInspectorSection NOTIFY changed)
    Q_PROPERTY(QString referenceDisplay READ referenceDisplay WRITE setReferenceDisplay NOTIFY changed)
    Q_PROPERTY(QStringList visibleScopes READ visibleScopes WRITE setVisibleScopes NOTIFY changed)
    Q_PROPERTY(QStringList referenceScopes READ referenceScopes WRITE setReferenceScopes NOTIFY changed)
public:
    explicit InspectorPreferences(std::unique_ptr<QSettings> settings, QObject* parent = nullptr);
    ~InspectorPreferences() override = default;

    Q_INVOKABLE bool folded(const QString& section, bool defaultValue = false) const;
    Q_INVOKABLE void setFolded(const QString& section, bool folded);

    QString activeInspectorSection() const { return m_activeInspectorSection; }
    void setActiveInspectorSection(const QString& section);

    QString referenceDisplay() const { return m_referenceDisplay; }
    void setReferenceDisplay(const QString& mode);

    QStringList visibleScopes() const { return m_visibleScopes; }
    void setVisibleScopes(const QStringList& scopes);
    Q_INVOKABLE bool isScopeVisible(const QString& scopeId) const { return m_visibleScopes.contains(scopeId); }
    Q_INVOKABLE void toggleVisibleScope(const QString& scopeId);

    QStringList referenceScopes() const { return m_referenceScopes; }
    void setReferenceScopes(const QStringList& scopes);
    Q_INVOKABLE bool isReferenceScopeVisible(const QString& scopeId) const { return m_referenceScopes.contains(scopeId); }
    Q_INVOKABLE void toggleReferenceScope(const QString& scopeId);

    // Legacy compatibility read/write for existing QML folds bindings.
    QVariantMap legacyFolds() const { return m_folds; }
    void setLegacyFold(const QString& key, const QVariant& value);

signals:
    void changed();

private:
    static QStringList sanitizeScopeList(const QVariant& raw, const QStringList& fallback);
    static QString sanitizeReferenceDisplay(const QVariant& raw);
    void persist();

    std::unique_ptr<QSettings> m_settings;
    QVariantMap m_folds;
    QString m_activeInspectorSection;
    QString m_referenceDisplay;
    QStringList m_visibleScopes;
    QStringList m_referenceScopes;
};
