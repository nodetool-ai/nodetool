#include "InspectorPreferences.h"

#include "qt-json/QmlJson.h"

#include <QMetaType>
#include <QSet>

namespace {

const QStringList& validScopeIds() {
    static const QStringList ids{
        QStringLiteral("waveform"),
        QStringLiteral("parade"),
        QStringLiteral("vectorscope"),
        QStringLiteral("histogram"),
    };
    return ids;
}

const QStringList& defaultVisibleScopes() {
    return validScopeIds();
}

const QStringList& defaultReferenceScopes() {
    static const QStringList ids{
        QStringLiteral("waveform"),
        QStringLiteral("vectorscope"),
    };
    return ids;
}

constexpr QLatin1StringView kFoldsKey("inspector/folds");
constexpr QLatin1StringView kActiveSectionKey("inspector/activeSection");
constexpr QLatin1StringView kRefDisplayKey("reference.display");
constexpr QLatin1StringView kRefScopesKey("reference.scopes");
constexpr QLatin1StringView kVisibleScopesKey("scopes.shown");

} // namespace

InspectorPreferences::InspectorPreferences(std::unique_ptr<QSettings> settings, QObject* parent)
    : QObject(parent), m_settings(std::move(settings)) {
    if (m_settings) {
        const QVariant rawFolds = m_settings->value(kFoldsKey);
        if (rawFolds.metaType().id() == QMetaType::QVariantMap) {
            m_folds = rawFolds.toMap();
        }
        const QVariant rawActive = m_settings->value(kActiveSectionKey);
        if (rawActive.metaType().id() == QMetaType::QString) {
            m_activeInspectorSection = rawActive.toString();
        }
    }

    m_referenceDisplay = sanitizeReferenceDisplay(m_folds.value(kRefDisplayKey));
    m_visibleScopes = sanitizeScopeList(m_folds.value(kVisibleScopesKey), defaultVisibleScopes());
    m_referenceScopes = sanitizeScopeList(m_folds.value(kRefScopesKey), defaultReferenceScopes());

    // Keep the legacy map synchronized with validated typed values in memory.
    m_folds.insert(kRefDisplayKey, m_referenceDisplay);
    m_folds.insert(kVisibleScopesKey, m_visibleScopes);
    m_folds.insert(kRefScopesKey, m_referenceScopes);
}

QStringList InspectorPreferences::sanitizeScopeList(const QVariant& raw, const QStringList& fallback) {
    QStringList candidate;
    const int typeId = raw.metaType().id();
    if (typeId == QMetaType::QStringList) {
        candidate = raw.toStringList();
    } else if (typeId == QMetaType::QVariantList) {
        for (const QVariant& entry : raw.toList()) {
            if (entry.metaType().id() == QMetaType::QString) {
                candidate.append(entry.toString());
            }
        }
    } else {
        // Reject corrupted booleans, strings, ints, etc. and fall back cleanly.
        return fallback;
    }

    const QSet<QString> allowed(validScopeIds().cbegin(), validScopeIds().cend());
    QStringList out;
    QSet<QString> seen;
    for (const QString& scope : validScopeIds()) {
        if (candidate.contains(scope) && allowed.contains(scope) && !seen.contains(scope)) {
            seen.insert(scope);
            out.append(scope);
        }
    }
    return out.isEmpty() ? fallback : out;
}

QString InspectorPreferences::sanitizeReferenceDisplay(const QVariant& raw) {
    if (raw.metaType().id() == QMetaType::QString && raw.toString() == QLatin1String("scopes")) {
        return QStringLiteral("scopes");
    }
    return QStringLiteral("picture");
}

bool InspectorPreferences::folded(const QString& section, bool defaultValue) const {
    if (!m_folds.contains(section)) {
        return defaultValue;
    }
    const QVariant v = m_folds.value(section);
    if (v.metaType().id() == QMetaType::Bool) {
        return v.toBool();
    }
    return defaultValue;
}

void InspectorPreferences::setFolded(const QString& section, bool folded) {
    if (section.isEmpty()) {
        return;
    }
    if (m_folds.contains(section) &&
        m_folds.value(section).metaType().id() == QMetaType::Bool &&
        m_folds.value(section).toBool() == folded) {
        return;
    }
    m_folds.insert(section, folded);
    persist();
    emit changed();
}

void InspectorPreferences::setActiveInspectorSection(const QString& section) {
    if (m_activeInspectorSection == section) {
        return;
    }
    m_activeInspectorSection = section;
    persist();
    emit changed();
}

void InspectorPreferences::setReferenceDisplay(const QString& mode) {
    const QString sanitized = sanitizeReferenceDisplay(mode);
    if (m_referenceDisplay == sanitized) {
        return;
    }
    m_referenceDisplay = sanitized;
    m_folds.insert(kRefDisplayKey, m_referenceDisplay);
    persist();
    emit changed();
}

void InspectorPreferences::setVisibleScopes(const QStringList& scopes) {
    const QStringList sanitized = sanitizeScopeList(scopes, m_visibleScopes);
    if (m_visibleScopes == sanitized) {
        return;
    }
    m_visibleScopes = sanitized;
    m_folds.insert(kVisibleScopesKey, m_visibleScopes);
    persist();
    emit changed();
}

void InspectorPreferences::toggleVisibleScope(const QString& scopeId) {
    QStringList next = m_visibleScopes;
    if (next.contains(scopeId)) {
        if (next.size() <= 1) { return; }
        next.removeAll(scopeId);
    } else {
        next.append(scopeId);
    }
    setVisibleScopes(next);
}

void InspectorPreferences::setReferenceScopes(const QStringList& scopes) {
    const QStringList sanitized = sanitizeScopeList(scopes, m_referenceScopes);
    if (m_referenceScopes == sanitized) {
        return;
    }
    m_referenceScopes = sanitized;
    m_folds.insert(kRefScopesKey, m_referenceScopes);
    persist();
    emit changed();
}

void InspectorPreferences::toggleReferenceScope(const QString& scopeId) {
    QStringList next = m_referenceScopes;
    if (next.contains(scopeId)) {
        if (next.size() <= 1) { return; }
        next.removeAll(scopeId);
    } else {
        next.append(scopeId);
    }
    setReferenceScopes(next);
}

void InspectorPreferences::setLegacyFold(const QString& key, const QVariant& value) {
    const auto unwrapped = nt::qtjson::unwrapQmlVariant(value);
    if (!unwrapped) {
        return;
    }
    if (key == kRefDisplayKey) {
        setReferenceDisplay(unwrapped.value.toString());
        return;
    }
    if (key == kVisibleScopesKey) {
        setVisibleScopes(sanitizeScopeList(unwrapped.value, m_visibleScopes));
        return;
    }
    if (key == kRefScopesKey) {
        setReferenceScopes(sanitizeScopeList(unwrapped.value, m_referenceScopes));
        return;
    }
    if (m_folds.contains(key) && m_folds.value(key) == unwrapped.value) {
        return;
    }
    m_folds.insert(key, unwrapped.value);
    persist();
    emit changed();
}

void InspectorPreferences::persist() {
    if (!m_settings) {
        return;
    }
    m_settings->setValue(kFoldsKey, m_folds);
    m_settings->setValue(kActiveSectionKey, m_activeInspectorSection);
    m_settings->sync();
}
