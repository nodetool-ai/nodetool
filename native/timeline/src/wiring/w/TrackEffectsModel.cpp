#include "TrackEffectsModel.h"
#include "SceneItems.h"
#include <QFile>
#include <QJsonDocument>
#include <QUuid>
#include <algorithm>
#include <vector>

const QJsonObject& nt::wiring::w::effectReference() {
    static const auto reference = [] {
        QFile file(":/qt/qml/NodeTool/Timeline/src/wiring/w/TrackEffectsReference.json");
        if (!file.open(QIODevice::ReadOnly)) { qFatal("Missing track effects reference resource"); }
        return QJsonDocument::fromJson(file.readAll()).object();
    }();
    return reference;
}
QVariantMap TrackEffectsReference::data() const { return nt::wiring::w::effectReference().toVariantMap(); }
QVariantMap TrackEffectsReference::makeFableEffect(const QString& kind) const {
    auto effect = nt::wiring::w::effectReference().value("fableDefaults").toObject().value(kind).toObject();
    if (effect.isEmpty()) { return {}; }
    effect.insert("id", QUuid::createUuid().toString(QUuid::Id128));
    return effect.toVariantMap();
}
QQuickItem* TrackEffectsReference::windowItem(QQuickItem* anchor, const QString& name) const {
    return nt::wiring::w::windowItem(anchor, name);
}
void TrackEffectsModel::setTimeline(TimelineModel* timeline) {
    if (m_timeline == timeline) { return; }
    if (m_timeline) { disconnect(m_timeline, nullptr, this, nullptr); }
    m_timeline = timeline;
    if (timeline) {
        connect(timeline, &QObject::destroyed, this, &TrackEffectsModel::refresh);
        connect(timeline, &TimelineModel::changed, this, [this](const ChangeSet& changes) {
            if (changes.trackChanged(m_trackId)) { refresh(); }
        });
    }
    refresh();
}
void TrackEffectsModel::setTrackId(const QString& id) {
    if (m_trackId == id) { return; }
    m_trackId = id;
    refresh();
}
QVariantMap TrackEffectsModel::track() const {
    if (!m_timeline) { return {}; }
    const auto& tracks = m_timeline->timeline().tracks;
    const auto found = std::ranges::find_if(tracks, [this](const auto& track) {
        return QString::fromStdString(track.id) == m_trackId;
    });
    return found == tracks.end() ? QVariantMap{} : found->node.get().toJson().toVariantMap();  // json-boundary: the QML track map
}

void TrackEffectsModel::refresh() {
    QJsonArray effects;
    QString type;
    if (m_timeline) {
        for (const auto& track : m_timeline->timeline().tracks) {
            if (QString::fromStdString(track.id) == m_trackId) {
                const auto& node = track.node.get();
                if (node.effects) {
                    for (const auto& effect : *node.effects) { effects.append(std::visit([](const auto& value) -> QJsonValue {
                        if constexpr (std::is_same_v<std::decay_t<decltype(value)>, QJsonValue>) { return value; }
                        else { return value.toJson(); }
                    }, effect));
                }  // json-boundary: effect rows go to QML as JSON
                }
                type = node.typeOr();
                break;
            }
        }
    }
    if (type == "video") {
        std::vector<QJsonObject> rows;
        rows.reserve(effects.size());
        for (const auto& effect : effects) { rows.push_back(effect.toObject()); }
        const QStringList stages{"chromaKey", "colorCorrection", "videoBlur", "sharpen", "vignette"};
        const auto stage = [&stages](const QJsonObject& value) {
            const int index = stages.indexOf(value.value("type").toString());
            return index < 0 ? 5 : index;
        };
        std::stable_sort(rows.begin(), rows.end(), [&](const auto& a, const auto& b) { return stage(a) < stage(b); });
        effects = {};
        for (const auto& row : rows) { effects.append(row); }
    }
    bool sameRows = effects.size() == m_effects.size();
    for (int i = 0; sameRows && i < effects.size(); ++i) {
        sameRows = effects[i].toObject().value("id") == m_effects[i].toObject().value("id");
    }
    if (!sameRows) {
        beginResetModel();
        m_effects = effects;
        endResetModel();
    } else {
        const auto before = m_effects;
        m_effects = effects;
        for (int i = 0; i < effects.size(); ++i) {
            if (before[i] != effects[i]) {
                QList<int> roles{EffectRole};
                const auto old = before[i].toObject();
                const auto next = effects[i].toObject();
                if (old.value("type") != next.value("type")) { roles.append(EffectTypeRole); }
                if (old.value("enabled") != next.value("enabled")) { roles.append(EnabledRole); }
                emit dataChanged(index(i), index(i), roles);
            }
        }
    }
    emit changed();
}
bool TrackEffectsModel::hasEnabledEffects() const {
    return std::ranges::any_of(m_effects, [](const auto& effect) { return effect.toObject().value("enabled").toBool(); });
}
int TrackEffectsModel::rowCount(const QModelIndex& parent) const {
    return parent.isValid() ? 0 : count();
}
QVariant TrackEffectsModel::data(const QModelIndex& at, int role) const {
    if (!at.isValid() || at.row() < 0 || at.row() >= count()) { return {}; }
    const auto effect = m_effects[at.row()].toObject();
    switch (role) {
    case EffectRole: return effect.toVariantMap();
    case EffectIdRole: return effect.value("id").toString();
    case EffectTypeRole: return effect.value("type").toString();
    case EnabledRole: return effect.value("enabled").toBool();
    default: return {};
    }
}
QHash<int, QByteArray> TrackEffectsModel::roleNames() const {
    return {{EffectRole, "effectData"}, {EffectIdRole, "effectId"}, {EffectTypeRole, "effectType"}, {EnabledRole, "effectEnabled"}};
}
