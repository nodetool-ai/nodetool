#include "model/TrackListModel.h"
#include "audio/NodeJson.h"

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

QString trackInstrumentLabel(nt::TrackType type, const nt::schema::TimelineTrack& node) {
    if (type != nt::TrackType::Midi) { return {}; }
    const QString instType = nt::audio::nodejson::instrumentType(node);
    if (instType == u"vst") {
        QString pluginName;
        if (!node.instrument) {
            pluginName = node.extras.value(u"instrument").toObject().value(u"plugin").toObject().value(u"name").toString();
        } else if (const auto* vst = std::get_if<nt::schema::VstMidiInstrument>(&node.instrument->get())) {
            pluginName = vst->plugin ? vst->plugin->get().nameOr()
                                     : vst->extras.value(u"plugin").toObject().value(u"name").toString();
        } else if (const auto* raw = std::get_if<QJsonValue>(&node.instrument->get())) {
            pluginName = raw->toObject().value(u"plugin").toObject().value(u"name").toString();
        }
        return pluginName.isEmpty() ? QStringLiteral("VST3 Instrument") : pluginName;
    }
    const QString effective = instType.isEmpty() ? QStringLiteral("subtractive") : instType;
    if (effective == u"subtractive") { return QStringLiteral("Synth"); }
    if (effective == u"wavetable") { return QStringLiteral("WT-1 Wavetable"); }
    if (effective == u"bass") { return QStringLiteral("BL-1 Bass"); }
    if (effective == u"drum") { return QStringLiteral("DR-1 Drums"); }
    if (effective == u"sampler") { return QStringLiteral("Sampler"); }
    return QStringLiteral("Instrument");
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
        if (track->node.get().soloOr()) { solo = true; break; }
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

bool TrackListModel::refresh(const nt::Timeline* timeline, const ChangeSet& changes) {
    if (!timeline || !m_timeline || changes.fullReplacement || changes.tracksStructural ||
        timeline->tracks.size() != m_timeline->tracks.size()) {
        return false;
    }
    auto rows = sortedTracks(timeline);
    if (rows.size() != m_rows.size()) { return false; }
    // The typed index counts in document order: the document order must stay too.
    for (size_t i = 0; i < timeline->tracks.size(); ++i) {
        const auto& a = timeline->tracks[i];
        const auto& b = m_timeline->tracks[i];
        if (a.id != b.id || a.type != b.type) return false;
    }
    std::vector<std::pair<size_t, QSet<QString>>> changed;
    for (size_t i = 0; i < rows.size(); ++i) {
        if (rows[i]->id != m_rows[i]->id) return false;
        const auto it = changes.tracks.constFind(QString::fromStdString(rows[i]->id));
        if (it != changes.tracks.cend() && !it.value().isEmpty()) {
            changed.emplace_back(i, it.value());
        }
    }
    const auto rolesForFields = [](const QSet<QString>& fields) {
        QList<int> roles;
        if (fields.contains(QStringLiteral("id"))) roles.append(TrackIdRole);
        if (fields.contains(QStringLiteral("name"))) roles.append(NameRole);
        if (fields.contains(QStringLiteral("type"))) { roles.append(TypeRole); roles.append(TypedIndexRole); roles.append(InstrumentLabelRole); }
        if (fields.contains(QStringLiteral("instrument"))) roles.append(InstrumentLabelRole);
        if (fields.contains(QStringLiteral("index"))) roles.append(IndexRole);
        if (fields.contains(QStringLiteral("visible"))) roles.append(VisibleRole);
        if (fields.contains(QStringLiteral("locked"))) roles.append(LockedRole);
        if (fields.contains(QStringLiteral("muted"))) roles.append(MutedRole);
        if (fields.contains(QStringLiteral("solo"))) roles.append(SoloRole);
        if (fields.contains(QStringLiteral("heightPx"))) roles.append(HeightPxRole);
        if (fields.contains(QStringLiteral("color"))) roles.append(ColorRole);
        if (fields.contains(QStringLiteral("volumeDb"))) roles.append(VolumeRole);
        if (fields.contains(QStringLiteral("pan"))) roles.append(PanRole);
        if (fields.contains(QStringLiteral("automationMode"))) roles.append(AutomationModeRole);
        if (fields.contains(QStringLiteral("automation"))) roles.append(HasAutomationRole);
        if (fields.contains(QStringLiteral("musicRole"))) roles.append(MusicRoleRole);
        return roles;
    };
    QHash<int, QHash<int, QVariant>> before;
    for (const auto& [row, fields] : changed) {
        for (const int role : rolesForFields(fields)) {
            before[static_cast<int>(row)].insert(role, data(index(static_cast<int>(row)), role));
        }
    }
    m_timeline = timeline;
    m_rows = std::move(rows);
    for (const auto& [i, fields] : changed) {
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
    const auto& node = t.node.get();
    switch (role) {
    case TrackIdRole: return QString::fromStdString(t.id);
    case NameRole: return QString::fromStdString(t.name);
    case TypeRole: return trackTypeName(t.type);
    case IndexRole: return t.index;
    case VisibleRole: return t.visible;
    case LockedRole: return t.locked;
    case MutedRole: return t.muted;
    case SoloRole: return node.soloOr();
    case HeightPxRole: return node.heightPxOr(64.0);
    case ColorRole: return node.extras.value(u"color").toString();
    case VolumeRole: return node.volumeDbOr(0.0);
    case PanRole: return node.panOr(0.0);
    case AutomationModeRole: return node.automationModeOr(QStringLiteral("read"));
    case HasAutomationRole: return node.automation && !node.automation->empty();
    case MusicRoleRole: return node.musicRoleOr();
    case InstrumentLabelRole: return trackInstrumentLabel(t.type, node);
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
        {MusicRoleRole, "musicRole"}, {InstrumentLabelRole, "instrumentLabel"},
    };
}
