#include "model/TrackListModel.h"

#include <algorithm>
#include <QJsonArray>
#include <map>

namespace {

QString trackTypeName(nt::TrackType type) {
    switch (type) {
    case nt::TrackType::Video: return QStringLiteral("video");
    case nt::TrackType::Audio: return QStringLiteral("audio");
    case nt::TrackType::Overlay: return QStringLiteral("overlay");
    case nt::TrackType::Subtitle: return QStringLiteral("subtitle");
    case nt::TrackType::Midi: return QStringLiteral("midi");
    case nt::TrackType::Chord: return QStringLiteral("chord");
    }
    return QStringLiteral("video");
}

}  // namespace

TrackListModel::TrackListModel(QObject* parent) : QAbstractListModel(parent) {}

namespace {

std::vector<const nt::Track*> sortedTracks(const nt::Timeline* timeline) {
    std::vector<const nt::Track*> rows;
    if (timeline) {
        for (const auto& t : timeline->tracks) {
            rows.push_back(&t);
        }
        std::stable_sort(rows.begin(), rows.end(),
                         [](const nt::Track* a, const nt::Track* b) { return a->index < b->index; });
    }
    return rows;
}

}  // namespace

void TrackListModel::reset(const nt::Timeline* timeline) {
    beginResetModel();
    m_timeline = timeline;
    m_rows = sortedTracks(timeline);
    // `buildTypedIndexMap` counts in document order, not row order.
    m_typedIndex.assign(m_rows.size(), 1);
    if (timeline) {
        std::map<nt::TrackType, int> counters;
        std::map<const nt::Track*, int> byTrack;
        for (const auto& t : timeline->tracks) {
            byTrack[&t] = ++counters[t.type];
        }
        for (size_t i = 0; i < m_rows.size(); ++i) {
            m_typedIndex[i] = byTrack[m_rows[i]];
        }
    }
    endResetModel();
    updateAnySolo();
}

void TrackListModel::updateAnySolo() {
    bool solo = false;
    for (const auto* track : m_rows) {
        if (track->raw.value(QStringLiteral("solo")).toBool(false)) { solo = true; break; }
    }
    if (solo == m_anySolo) { return; }
    m_anySolo = solo;
    emit anySoloChanged();
}

void TrackListModel::rebind(const nt::Timeline* timeline) {
    m_timeline = timeline;
    m_rows = sortedTracks(timeline);
    updateAnySolo();
}

bool TrackListModel::refresh(const nt::Timeline* timeline) {
    auto rows = sortedTracks(timeline);
    if (!timeline || !m_timeline || rows.size() != m_rows.size() ||
        timeline->tracks.size() != m_timeline->tracks.size()) {
        return false;
    }
    // The typed index counts in document order: the document order must stay too.
    for (size_t i = 0; i < timeline->tracks.size(); ++i) {
        const auto& a = timeline->tracks[i];
        const auto& b = m_timeline->tracks[i];
        if (a.id != b.id || a.type != b.type) return false;
    }
    std::vector<size_t> changed;
    for (size_t i = 0; i < rows.size(); ++i) {
        if (rows[i]->id != m_rows[i]->id) return false;
        if (rows[i]->raw != m_rows[i]->raw) changed.push_back(i);
    }
    QHash<int, QHash<int, QVariant>> before;
    const auto names = roleNames();
    for (const auto row : changed) {
        for (auto it = names.cbegin(); it != names.cend(); ++it) {
            before[static_cast<int>(row)].insert(it.key(), data(index(static_cast<int>(row)), it.key()));
        }
    }
    m_timeline = timeline;
    m_rows = std::move(rows);
    for (const size_t i : changed) {
        const auto at = index(static_cast<int>(i));
        QList<int> roles;
        const auto values = before.value(static_cast<int>(i));
        for (auto it = values.cbegin(); it != values.cend(); ++it) {
            if (it.value() != data(at, it.key())) { roles.append(it.key()); }
        }
        if (!roles.isEmpty()) { emit dataChanged(at, at, roles); }
        emit trackDocumentChanged(static_cast<int>(i));
    }
    updateAnySolo();
    return true;
}

const nt::Track* TrackListModel::trackAt(int row) const {
    return row >= 0 && row < rowCount() ? m_rows[static_cast<size_t>(row)] : nullptr;
}

int TrackListModel::rowCount(const QModelIndex& parent) const {
    return parent.isValid() ? 0 : static_cast<int>(m_rows.size());
}

QVariant TrackListModel::data(const QModelIndex& index, int role) const {
    if (!index.isValid() || index.row() < 0 || index.row() >= rowCount()) {
        return {};
    }
    const nt::Track& t = *m_rows[static_cast<size_t>(index.row())];
    switch (role) {
    case TrackIdRole: return QString::fromStdString(t.id);
    case NameRole: return QString::fromStdString(t.name);
    case TypeRole: return trackTypeName(t.type);
    case IndexRole: return t.index;
    case VisibleRole: return t.visible;
    case LockedRole: return t.locked;
    case MutedRole: return t.muted;
    case SoloRole: return t.raw.value(QStringLiteral("solo")).toBool(false);
    case HeightPxRole: return t.raw.value(QStringLiteral("heightPx")).toDouble(64.0);
    case ColorRole: return t.raw.value("color").toString();
    case VolumeRole: return t.raw.value("volumeDb").toDouble(0.0);
    case PanRole: return t.raw.value("pan").toDouble(0.0);
    case AutomationModeRole: return t.raw.value("automationMode").toString("read");
    case HasAutomationRole: return !t.raw.value("automation").toArray().isEmpty();
    case MusicRoleRole: return t.raw.value("musicRole").toString();
    case TypedIndexRole: return m_typedIndex[static_cast<size_t>(index.row())];
    default: return {};
    }
}

QHash<int, QByteArray> TrackListModel::roleNames() const {
    return {
        {TrackIdRole, "trackId"},  {NameRole, "name"},     {TypeRole, "trackType"},
        {IndexRole, "trackIndex"}, {VisibleRole, "trackVisible"}, {LockedRole, "locked"},
        {MutedRole, "muted"},      {SoloRole, "solo"},       {HeightPxRole, "heightPx"},
        {TypedIndexRole, "typedIndex"},
        {ColorRole, "trackColor"}, {VolumeRole, "volume"}, {PanRole, "pan"},
        {AutomationModeRole, "automationMode"}, {HasAutomationRole, "hasAutomation"},
        {MusicRoleRole, "musicRole"},
    };
}
