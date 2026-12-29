#include "StoryboardMarkdownBridge.h"

#include <QMetaObject>

namespace {

bool warningsEqual(const QVector<nt::storyboard::MarkdownWarning>& a,
                   const QVector<nt::storyboard::MarkdownWarning>& b) {
    if (a.size() != b.size()) {
        return false;
    }
    for (qsizetype i = 0; i < a.size(); ++i) {
        if (a.at(i).line != b.at(i).line || a.at(i).code != b.at(i).code ||
            a.at(i).message != b.at(i).message || a.at(i).params != b.at(i).params) {
            return false;
        }
    }
    return true;
}

QString extractHeadingTitle(const QString& lineText, const nt::storyboard::MarkdownLine& meta) {
    const int start = qBound(0, meta.bodyStart, static_cast<int>(lineText.size()));
    const int end = meta.bodyEnd.has_value()
        ? qBound(start, *meta.bodyEnd, static_cast<int>(lineText.size()))
        : static_cast<int>(lineText.size());
    return lineText.mid(start, end - start).trimmed();
}

}  // namespace

/* ── StoryboardMarkdownDiagnosticsModel ───────────────────────────────── */

StoryboardMarkdownDiagnosticsModel::StoryboardMarkdownDiagnosticsModel(QObject* parent)
    : QAbstractListModel(parent) {}

int StoryboardMarkdownDiagnosticsModel::rowCount(const QModelIndex& parent) const {
    return parent.isValid() ? 0 : static_cast<int>(m_entries.size());
}

QVariant StoryboardMarkdownDiagnosticsModel::data(const QModelIndex& index, int role) const {
    if (!index.isValid() || index.row() < 0 || index.row() >= m_entries.size()) {
        return {};
    }
    const auto& entry = m_entries.at(index.row());
    switch (role) {
    case LineRole: return entry.line;
    case DisplayLineRole: return entry.line + 1;
    case CodeRole: return entry.code;
    case MessageRole: return entry.message;
    default: return {};
    }
}

QHash<int, QByteArray> StoryboardMarkdownDiagnosticsModel::roleNames() const {
    return {
        {LineRole, "line"},
        {DisplayLineRole, "displayLine"},
        {CodeRole, "code"},
        {MessageRole, "message"}
    };
}

void StoryboardMarkdownDiagnosticsModel::setEntries(QVector<nt::storyboard::MarkdownWarning> next) {
    if (warningsEqual(m_entries, next)) {
        return;
    }
    const bool sameSize = m_entries.size() == next.size();
    if (sameSize && !next.isEmpty()) {
        m_entries = std::move(next);
        emit dataChanged(index(0), index(static_cast<int>(m_entries.size()) - 1));
        return;
    }
    beginResetModel();
    m_entries = std::move(next);
    endResetModel();
    emit countChanged();
}

/* ── StoryboardMarkdownOutlineModel ───────────────────────────────────── */

StoryboardMarkdownOutlineModel::StoryboardMarkdownOutlineModel(QObject* parent)
    : QAbstractListModel(parent) {}

int StoryboardMarkdownOutlineModel::rowCount(const QModelIndex& parent) const {
    return parent.isValid() ? 0 : static_cast<int>(m_entries.size());
}

QVariant StoryboardMarkdownOutlineModel::data(const QModelIndex& index, int role) const {
    if (!index.isValid() || index.row() < 0 || index.row() >= m_entries.size()) {
        return {};
    }
    const auto& entry = m_entries.at(index.row());
    switch (role) {
    case LineRole: return entry.line;
    case DisplayLineRole: return entry.line + 1;
    case EntryRoleRole: return entry.role;
    case TitleRole: return entry.title;
    case ShotNumberRole: return entry.shotNumber;
    case ShotIdRole: return entry.shotId;
    case StatusRole: return entry.status;
    case HasWarningRole: return entry.hasWarning;
    case WarningMessageRole: return entry.warningMessage;
    default: return {};
    }
}

QHash<int, QByteArray> StoryboardMarkdownOutlineModel::roleNames() const {
    return {
        {LineRole, "line"},
        {DisplayLineRole, "displayLine"},
        {EntryRoleRole, "entryRole"},
        {TitleRole, "title"},
        {ShotNumberRole, "shotNumber"},
        {ShotIdRole, "shotId"},
        {StatusRole, "status"},
        {HasWarningRole, "hasWarning"},
        {WarningMessageRole, "warningMessage"}
    };
}

void StoryboardMarkdownOutlineModel::setEntries(QVector<Entry> next) {
    if (m_entries == next) {
        return;
    }
    if (m_entries.size() == next.size() && !next.isEmpty()) {
        m_entries = std::move(next);
        emit dataChanged(index(0), index(static_cast<int>(m_entries.size()) - 1));
        return;
    }
    beginResetModel();
    m_entries = std::move(next);
    endResetModel();
    emit countChanged();
}

/* ── StoryboardMarkdownBridge ─────────────────────────────────────────── */

StoryboardMarkdownBridge::StoryboardMarkdownBridge(QObject* parent)
    : QObject(parent) {}

void StoryboardMarkdownBridge::setMarkdown(const QString& text) {
    if (m_markdown == text) {
        return;
    }
    m_markdown = text;
    emit markdownChanged();
    setDirty(m_markdown != m_syncedMarkdown);
}

QString StoryboardMarkdownBridge::firstDiagnostic() const {
    if (m_diagnosticsModel.entries().isEmpty()) {
        return {};
    }
    const auto& first = m_diagnosticsModel.entries().first();
    return QStringLiteral("Line %1: %2").arg(first.line + 1).arg(first.message);
}

nt::storyboard::MarkdownEntities StoryboardMarkdownBridge::toMarkdownEntities(const QVariantMap& entities) {
    nt::storyboard::MarkdownEntities out;
    out.reserve(entities.size());
    for (auto it = entities.cbegin(); it != entities.cend(); ++it) {
        const QVariantMap record = it.value().toMap();
        nt::storyboard::MarkdownEntity item;
        item.name = record.value(QStringLiteral("name")).toString();
        item.kind = record.value(QStringLiteral("kind")).toString();
        item.descriptor = record.value(QStringLiteral("descriptor")).toString();
        out.insert(it.key(), item);
    }
    return out;
}

QVector<StoryboardMarkdownOutlineModel::Entry> StoryboardMarkdownBridge::buildOutline(
    const QStringList& lines, const nt::storyboard::MarkdownParse& parsed) {
    QVector<StoryboardMarkdownOutlineModel::Entry> out;
    for (const auto& meta : parsed.lines) {
        if (meta.role != QLatin1String("title") && meta.role != QLatin1String("act") &&
            meta.role != QLatin1String("scene") && meta.role != QLatin1String("shot")) {
            continue;
        }
        StoryboardMarkdownOutlineModel::Entry entry;
        entry.line = meta.line;
        entry.role = meta.role;
        const QString lineText = (meta.line >= 0 && meta.line < lines.size()) ? lines.at(meta.line) : QString();
        entry.title = extractHeadingTitle(lineText, meta);
        if (entry.title.isEmpty()) {
            if (meta.role == QLatin1String("shot") && meta.shotNumber.has_value()) {
                entry.title = QStringLiteral("Shot %1").arg(*meta.shotNumber);
            } else if (meta.role == QLatin1String("scene")) {
                entry.title = QStringLiteral("Untitled scene");
            } else if (meta.role == QLatin1String("act")) {
                entry.title = QStringLiteral("Untitled act");
            } else {
                entry.title = QStringLiteral("Untitled board");
            }
        }
        entry.shotNumber = meta.shotNumber.value_or(0);
        entry.shotId = meta.shotId;
        entry.status = meta.status;
        if (meta.warning.has_value()) {
            entry.hasWarning = true;
            entry.warningMessage = meta.warning->message;
        }
        out.append(entry);
    }
    return out;
}

void StoryboardMarkdownBridge::setDirty(bool next) {
    if (m_dirty == next) {
        return;
    }
    m_dirty = next;
    emit dirtyChanged();
}

QString StoryboardMarkdownBridge::serialize(const QVariantMap& document, const QVariantMap& entities) const {
    const QJsonObject doc = QJsonObject::fromVariantMap(document);
    const nt::storyboard::MarkdownEntities map = entities.isEmpty() ? m_entities : toMarkdownEntities(entities);
    return nt::storyboard::storyboardToMarkdown(doc, map);
}

void StoryboardMarkdownBridge::loadDocument(const QVariantMap& document, const QVariantMap& entities) {
    m_baseDocument = QJsonObject::fromVariantMap(document);
    m_hasBaseDocument = !m_baseDocument.isEmpty();
    if (!entities.isEmpty()) {
        m_entities = toMarkdownEntities(entities);
    }
    const QString serialized = nt::storyboard::storyboardToMarkdown(m_baseDocument, m_entities);
    m_syncedMarkdown = serialized;
    const bool textChanged = m_markdown != serialized;
    m_markdown = serialized;
    if (textChanged) {
        emit markdownChanged();
    }
    runParse(m_markdown, m_hasBaseDocument ? &m_baseDocument : nullptr, m_entities);
    setDirty(false);
}

bool StoryboardMarkdownBridge::parse(const QString& markdown, const QVariantMap& currentDoc, const QVariantMap& entities) {
    if (!entities.isEmpty()) {
        m_entities = toMarkdownEntities(entities);
    }
    const bool textChanged = m_markdown != markdown;
    m_markdown = markdown;
    if (textChanged) {
        emit markdownChanged();
    }

    QJsonObject suppliedBase;
    const QJsonObject* basePtr = nullptr;
    if (!currentDoc.isEmpty()) {
        suppliedBase = QJsonObject::fromVariantMap(currentDoc);
        m_baseDocument = suppliedBase;
        m_hasBaseDocument = true;
        basePtr = &m_baseDocument;
    } else if (m_hasBaseDocument) {
        basePtr = &m_baseDocument;
    }

    const bool clean = runParse(m_markdown, basePtr, m_entities);
    setDirty(m_markdown != m_syncedMarkdown);
    return clean;
}

bool StoryboardMarkdownBridge::runParse(const QString& markdown, const QJsonObject* base,
                                        const nt::storyboard::MarkdownEntities& entities) {
    const QStringList lines = nt::storyboard::markdownLines(markdown);
    const nt::storyboard::MarkdownParse parsed = nt::storyboard::parseStoryboardMarkdown(lines, base, entities);

    m_parsedDocument = parsed.document;
    m_hasParsedDocument = true;

    const QString previousFirst = firstDiagnostic();
    const int previousWarnings = m_diagnosticsModel.count();
    m_diagnosticsModel.setEntries(parsed.warnings);
    if (previousWarnings != m_diagnosticsModel.count() || previousFirst != firstDiagnostic()) {
        emit diagnosticsChanged();
    }

    QVector<StoryboardMarkdownOutlineModel::Entry> outline = buildOutline(lines, parsed);
    int shots = 0;
    int scenes = 0;
    for (const auto& entry : outline) {
        if (entry.role == QLatin1String("shot")) {
            ++shots;
        } else if (entry.role == QLatin1String("scene")) {
            ++scenes;
        }
    }
    m_outlineModel.setEntries(std::move(outline));

    if (m_shotCount != shots || m_sceneCount != scenes || m_shotOrder != parsed.shotOrder) {
        m_shotCount = shots;
        m_sceneCount = scenes;
        m_shotOrder = parsed.shotOrder;
        emit outlineChanged();
    }

    return parsed.warnings.isEmpty();
}

QVariant StoryboardMarkdownBridge::parsedDocument() const {
    return QVariant::fromValue(m_parsedDocument.toVariantMap());
}

QVariant StoryboardMarkdownBridge::diagnosticAt(int index) const {
    const auto& list = m_diagnosticsModel.entries();
    if (index < 0 || index >= list.size()) {
        return {};
    }
    const auto& entry = list.at(index);
    QVariantMap out;
    out.insert(QStringLiteral("line"), entry.line);
    out.insert(QStringLiteral("displayLine"), entry.line + 1);
    out.insert(QStringLiteral("code"), entry.code);
    out.insert(QStringLiteral("message"), entry.message);
    return QVariant::fromValue(out);
}

int StoryboardMarkdownBridge::lineOffsetForLine(int line) const {
    if (line <= 0 || m_markdown.isEmpty()) {
        return 0;
    }
    int currentLine = 0;
    for (qsizetype i = 0; i < m_markdown.size(); ++i) {
        if (m_markdown.at(i) == QLatin1Char('\n')) {
            ++currentLine;
            if (currentLine == line) {
                return static_cast<int>(i + 1);
            }
        }
    }
    return static_cast<int>(m_markdown.size());
}

bool StoryboardMarkdownBridge::apply() {
    if (!m_hasParsedDocument) {
        runParse(m_markdown, m_hasBaseDocument ? &m_baseDocument : nullptr, m_entities);
    }
    m_baseDocument = m_parsedDocument;
    m_hasBaseDocument = true;
    m_syncedMarkdown = m_markdown;
    setDirty(false);
    emit documentApplied(m_parsedDocument.toVariantMap());
    return true;
}

bool StoryboardMarkdownBridge::applyToWorkspace(QObject* workspace) {
    runParse(m_markdown, m_hasBaseDocument ? &m_baseDocument : nullptr, m_entities);
    if (!workspace) {
        return apply();
    }

    QJsonObject edited;
    if (!QMetaObject::invokeMethod(workspace, "activeResourceJson", Qt::DirectConnection,
                                   Q_RETURN_ARG(QJsonObject, edited))) { return false; }
    if (edited.value(QStringLiteral("id")).toString().isEmpty()) {
        return false;
    }
    edited.insert(QStringLiteral("document"), m_parsedDocument);

    bool replaced = false;
    const bool invoked = QMetaObject::invokeMethod(
        workspace, "replaceResource", Qt::DirectConnection,
        Q_RETURN_ARG(bool, replaced), Q_ARG(QJsonObject, edited));
    if (!invoked || !replaced) {
        return false;
    }

    const bool serviceMode = workspace->property("serviceMode").toBool();
    if (!serviceMode) {
        bool saved = false;
        const bool saveInvoked = QMetaObject::invokeMethod(
            workspace, "save", Qt::DirectConnection, Q_RETURN_ARG(bool, saved));
        if (!saveInvoked || !saved) {
            return false;
        }
    }

    m_baseDocument = m_parsedDocument;
    m_hasBaseDocument = true;
    m_syncedMarkdown = m_markdown;
    setDirty(false);
    emit documentApplied(m_parsedDocument.toVariantMap());
    return true;
}

void StoryboardMarkdownBridge::reset() {
    const bool textChanged = m_markdown != m_syncedMarkdown;
    m_markdown = m_syncedMarkdown;
    if (textChanged) {
        emit markdownChanged();
    }
    runParse(m_markdown, m_hasBaseDocument ? &m_baseDocument : nullptr, m_entities);
    setDirty(false);
}

void StoryboardMarkdownBridge::markClean() {
    m_syncedMarkdown = m_markdown;
    if (m_hasParsedDocument) {
        m_baseDocument = m_parsedDocument;
        m_hasBaseDocument = true;
    }
    setDirty(false);
}

void StoryboardMarkdownBridge::confirmBaseline(const QString& syncedMarkdown, const QJsonObject& baseDocument) {
    m_syncedMarkdown = syncedMarkdown;
    m_baseDocument = baseDocument;
    m_hasBaseDocument = !m_baseDocument.isEmpty();
    setDirty(m_markdown != m_syncedMarkdown);
}
