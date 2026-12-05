#include "ActivityModel.h"

#include <QDateTime>
#include <QStringList>
#include <algorithm>
#include <array>
#include <string_view>

namespace {
constexpr std::array<std::u16string_view, 12> kActive{u"running", u"scheduled", u"queued", u"pending", u"submitted",
    u"processing", u"cancelling", u"recovering", u"needs_attention", u"accepted", u"submitting", u"submission_unknown"};
constexpr std::array<std::u16string_view, 6> kFailed{u"failed", u"error", u"interrupted", u"unobserved", u"needs_attention", u"unavailable"};
constexpr std::array<std::u16string_view, 6> kSucceeded{u"done", u"completed", u"complete", u"succeeded", u"success", u"ready"};
template <std::size_t N>
bool contains(const std::array<std::u16string_view, N>& values, const QString& status) {
    const std::u16string_view view(reinterpret_cast<const char16_t*>(status.utf16()), static_cast<std::size_t>(status.size()));  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): QString stores UTF-16 code units
    return std::ranges::find(values, view) != values.end();
}
}  // namespace

// The source connections end with this object, so a source outliving it calls nothing.
ActivityModel::ActivityModel(QObject* parent) : QAbstractListModel(parent) {}

bool ActivityModel::isActiveStatus(const QString& status) { return contains(kActive, status); }
bool ActivityModel::isFailedStatus(const QString& status) { return contains(kFailed, status); }
bool ActivityModel::isSucceededStatus(const QString& status) { return contains(kSucceeded, status); }
QString ActivityModel::statusLabel(const QString& status) {
    auto text = status;
    text.replace('_', ' ');
    if (!text.isEmpty()) { text[0] = text[0].toUpper(); }
    return text;
}

QString ActivityModel::clock(const QString& iso) {
    if (iso.isEmpty()) { return {}; }
    const auto when = QDateTime::fromString(iso, Qt::ISODateWithMs);
    if (!when.isValid()) { return iso; }
    const auto local = when.toLocalTime();
    return local.date() == QDate::currentDate() ? local.toString(QStringLiteral("HH:mm:ss")) : local.toString(QStringLiteral("d MMM HH:mm"));
}

int ActivityModel::rowCount(const QModelIndex& parent) const { return parent.isValid() ? 0 : count(); }

QVariant ActivityModel::data(const QModelIndex& index, int role) const {
    if (!index.isValid() || index.row() < 0 || index.row() >= m_rows.size()) { return {}; }
    const auto& entry = m_rows.at(index.row());
    const auto& row = entry.row;
    const auto status = row.value(QStringLiteral("status")).toString();
    switch (role) {
    case IdRole: return row.value(QStringLiteral("id")).toString();
    case SourceRole: return row.value(QStringLiteral("source")).toString();
    case KindRole: return row.value(QStringLiteral("kind")).toString();
    case TitleRole: return row.value(QStringLiteral("title")).toString();
    case StatusRole: return status;
    case StatusLabelRole: return statusLabel(status);
    case DetailRole: return row.value(QStringLiteral("detail")).toString();
    case ProgressRole: {
        bool ok = false;
        const double progress = row.value(QStringLiteral("progress")).toDouble(&ok);
        return ok ? progress : -1.0;
    }
    case CostRole: return row.value(QStringLiteral("cost")).toString();
    case CancellableRole: return row.value(QStringLiteral("cancellable")).toBool();
    case StaleRole: return row.value(QStringLiteral("stale")).toBool();
    case UpdatedAtRole: return row.value(QStringLiteral("updatedAt")).toString();
    case UpdatedClockRole: return clock(row.value(QStringLiteral("updatedAt")).toString());
    case RunningRole: return isActiveStatus(status);
    case FailedRole: return isFailedStatus(status);
    case SucceededRole: return isSucceededStatus(status);
    case CancelEnabledRole: return entry.source && !entry.source->busy() && entry.source->connected();
    case CancelReasonRole:
        return entry.source && !entry.source->connected() ? QStringLiteral("Reconnect to the server to cancel this job.")
                                                          : QStringLiteral("Wait for the refresh to finish.");
    default: return {};
    }
}

QHash<int, QByteArray> ActivityModel::roleNames() const {
    return {{IdRole, "activityId"}, {SourceRole, "source"}, {KindRole, "kind"}, {TitleRole, "title"}, {StatusRole, "status"},
        {StatusLabelRole, "statusLabel"}, {DetailRole, "detail"}, {ProgressRole, "progress"}, {CostRole, "cost"},
        {CancellableRole, "cancellable"}, {StaleRole, "stale"}, {UpdatedAtRole, "updatedAt"}, {RunningRole, "running"},
        {FailedRole, "failed"}, {SucceededRole, "succeeded"}, {CancelEnabledRole, "cancelEnabled"},
        {CancelReasonRole, "cancelReason"}, {UpdatedClockRole, "updatedClock"}};
}

QList<ActivitySource*> ActivityModel::sources() const {
    QList<ActivitySource*> result;
    for (const auto& source : m_sources) {
        if (source) { result.append(source.data()); }
    }
    return result;
}

void ActivityModel::attach(ActivitySource* source) {
    m_sources.append(source);
    connect(source, &ActivitySource::changed, this, &ActivityModel::rebuild);
    // A destroyed source drops out at once, so no row refers to it.
    connect(source, &QObject::destroyed, this, [this] { rebuild(); emit sourcesChanged(); });
    source->setActive(m_active);
}

void ActivityModel::detachAll() {
    for (const auto& source : std::as_const(m_sources)) {
        if (source) { disconnect(source, nullptr, this, nullptr); }
    }
    m_sources.clear();
}

void ActivityModel::setSources(const QList<ActivitySource*>& sources) {
    if (sources == this->sources()) { return; }
    detachAll();
    for (auto* source : sources) {
        if (source) { attach(source); }
    }
    rebuild();
    emit sourcesChanged();
}

QQmlListProperty<ActivitySource> ActivityModel::sourceList() {
    const auto append = [](QQmlListProperty<ActivitySource>* list, ActivitySource* source) {
        auto* model = static_cast<ActivityModel*>(list->object);
        if (!source) { return; }
        model->attach(source);
        model->rebuild();
        emit model->sourcesChanged();
    };
    const auto count = [](QQmlListProperty<ActivitySource>* list) -> qsizetype {
        return static_cast<ActivityModel*>(list->object)->sources().size();
    };
    const auto at = [](QQmlListProperty<ActivitySource>* list, qsizetype index) -> ActivitySource* {
        return static_cast<ActivityModel*>(list->object)->sources().value(index);
    };
    const auto clear = [](QQmlListProperty<ActivitySource>* list) {
        auto* model = static_cast<ActivityModel*>(list->object);
        model->detachAll();
        model->rebuild();
        emit model->sourcesChanged();
    };
    return {this, nullptr, append, count, at, clear};
}

void ActivityModel::setActive(bool value) {
    if (m_active == value) { return; }
    m_active = value;
    for (const auto& source : std::as_const(m_sources)) {
        if (source) { source->setActive(value); }
    }
    emit activeChanged();
}

void ActivityModel::setSearchText(const QString& value) {
    if (m_searchText == value) { return; }
    m_searchText = value;
    emit filterChanged();
    rebuild();
}

void ActivityModel::setFilterState(const QString& value) {
    if (m_filterState == value) { return; }
    m_filterState = value;
    emit filterChanged();
    rebuild();
}

void ActivityModel::clearFilters() {
    const bool changed = !m_searchText.isEmpty() || m_filterState != u"All";
    m_searchText.clear();
    m_filterState = QStringLiteral("All");
    if (changed) {
        emit filterChanged();
        rebuild();
    }
}

bool ActivityModel::matches(const QVariantMap& row) const {
    const auto query = m_searchText.trimmed().toLower();
    if (!query.isEmpty()) {
        QStringList fields;
        for (const auto* key : {"title", "id", "detail", "kind", "status", "source"}) {
            fields.append(row.value(QLatin1String(key)).toString());
        }
        if (!fields.join(' ').toLower().contains(query)) { return false; }
    }
    const auto status = row.value(QStringLiteral("status")).toString();
    if (m_filterState == u"Active") { return isActiveStatus(status); }
    if (m_filterState == u"Failures") { return isFailedStatus(status); }
    return true;
}

void ActivityModel::rebuild() {
    QList<Entry> next;
    int total = 0;
    for (const auto& source : std::as_const(m_sources)) {
        if (!source) { continue; }
        for (const auto& value : source->rows()) {
            ++total;
            auto row = value.toMap();
            if (!matches(row)) { continue; }
            auto key = row.value(QStringLiteral("source")).toString() + QChar(0) + row.value(QStringLiteral("id")).toString();
            next.append({std::move(row), source, std::move(key)});
        }
    }
    m_totalCount = total;
    const bool sameRows = next.size() == m_rows.size()
        && std::ranges::equal(next, m_rows, [](const Entry& a, const Entry& b) { return a.key == b.key && a.source == b.source; });
    if (sameRows) {
        // The same rows in the same order: update them in place, so the view keeps its delegates.
        m_rows = std::move(next);
        if (!m_rows.isEmpty()) { emit dataChanged(index(0), index(static_cast<int>(m_rows.size()) - 1)); }
    } else {
        beginResetModel();
        m_rows = std::move(next);
        endResetModel();
    }
    emit summaryChanged();
}

bool ActivityModel::busy() const {
    return std::ranges::any_of(m_sources, [](const QPointer<ActivitySource>& source) { return source && source->busy(); });
}
bool ActivityModel::hasMore() const {
    return std::ranges::any_of(m_sources, [](const QPointer<ActivitySource>& source) { return source && source->hasMore(); });
}
QString ActivityModel::error() const {
    QStringList errors;
    for (const auto& source : m_sources) {
        if (source && !source->error().isEmpty()) { errors.append(source->error()); }
    }
    return errors.join('\n');
}
bool ActivityModel::retryable() const {
    return std::ranges::any_of(m_sources, [](const QPointer<ActivitySource>& source) {
        return source && !source->error().isEmpty() && !source->busy();
    });
}
QString ActivityModel::scopeLabel() const {
    for (const auto& source : m_sources) {
        if (source && !source->scopeLabel().isEmpty()) { return source->scopeLabel(); }
    }
    return {};
}
QString ActivityModel::lastUpdated() const {
    QString latest;
    for (const auto& source : m_sources) {
        if (source && source->lastUpdated() > latest) { latest = source->lastUpdated(); }
    }
    return latest;
}

void ActivityModel::refresh() {
    for (const auto& source : sources()) { source->refresh(); }
}
void ActivityModel::loadMore() {
    for (const auto& source : sources()) {
        if (source->hasMore()) { source->loadMore(); }
    }
}
ActivitySource* ActivityModel::sourceAt(int row) const {
    return row >= 0 && row < m_rows.size() ? m_rows.at(row).source.data() : nullptr;
}
QVariantMap ActivityModel::rowAt(int row) const { return row >= 0 && row < m_rows.size() ? m_rows.at(row).row : QVariantMap{}; }
void ActivityModel::cancel(int row) {
    auto* source = sourceAt(row);
    if (!source) { return; }
    const auto values = rowAt(row);
    if (!values.value(QStringLiteral("cancellable")).toBool()) { return; }
    source->cancel(values.value(QStringLiteral("id")).toString(), values.value(QStringLiteral("source")).toString());
}
