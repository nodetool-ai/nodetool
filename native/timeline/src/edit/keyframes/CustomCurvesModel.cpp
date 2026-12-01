#include "CustomCurvesModel.h"

#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonValue>
#include <QJSValue>
#include <QQmlEngine>
#include <QSet>
#include <QVariantMap>

#include <algorithm>
#include <cmath>

namespace {

const QStringList& allowedProperties() {
    static const QStringList kProps{
        QStringLiteral("offsetX"), QStringLiteral("offsetY"), QStringLiteral("scale"),
        QStringLiteral("scaleX"), QStringLiteral("scaleY"), QStringLiteral("rotation"),
        QStringLiteral("rotationX"), QStringLiteral("rotationY"), QStringLiteral("opacity"),
        QStringLiteral("wipeProgress"), QStringLiteral("blur"), QStringLiteral("brightness"),
        QStringLiteral("saturation"), QStringLiteral("contrast"), QStringLiteral("hue"),
        QStringLiteral("temperature"), QStringLiteral("tint"), QStringLiteral("positionX"),
        QStringLiteral("positionY"), QStringLiteral("anchorX"), QStringLiteral("anchorY"),
        QStringLiteral("trimStart"), QStringLiteral("trimEnd"), QStringLiteral("cameraAzimuth"),
        QStringLiteral("cameraElevation"), QStringLiteral("cameraZoom"), QStringLiteral("cameraFov"),
        QStringLiteral("cameraPosX"), QStringLiteral("cameraPosY"), QStringLiteral("cameraPosZ"),
        QStringLiteral("cameraTargetX"), QStringLiteral("cameraTargetY"), QStringLiteral("cameraTargetZ"),
        QStringLiteral("cameraRoll"),
    };
    return kProps;
}

const QSet<QString>& allowedPropertySet() {
    static const QSet<QString> kSet(allowedProperties().cbegin(), allowedProperties().cend());
    return kSet;
}

QVariant unwrapJs(const QVariant& value) {
    if (value.userType() == qMetaTypeId<QJSValue>()) {
        const QJSValue js = value.value<QJSValue>();
        if (js.isUndefined() || js.isNull()) {
            return {};
        }
        return js.toVariant();
    }
    return value;
}

bool isFiniteNumber(const QVariant& value, double* out = nullptr) {
    const int id = value.typeId();
    if (id != QMetaType::Double && id != QMetaType::Float &&
        id != QMetaType::Int && id != QMetaType::UInt &&
        id != QMetaType::LongLong && id != QMetaType::ULongLong) {
        return false;
    }
    const double number = value.toDouble();
    if (!std::isfinite(number)) {
        return false;
    }
    if (out) {
        *out = number;
    }
    return true;
}

QString jsonStringifyScalar(const QVariant& value) {
    if (!value.isValid() || value.isNull()) {
        return QStringLiteral("null");
    }
    const QJsonValue json = QJsonValue::fromVariant(value);
    if (json.isString()) {
        return QString::fromUtf8(QJsonDocument(QJsonArray{json}).toJson(QJsonDocument::Compact)).mid(1).chopped(1);
    }
    if (json.isBool()) {
        return json.toBool() ? QStringLiteral("true") : QStringLiteral("false");
    }
    if (json.isDouble()) {
        return QString::number(json.toDouble(), 'g', 15);
    }
    if (json.isArray()) {
        return QString::fromUtf8(QJsonDocument(json.toArray()).toJson(QJsonDocument::Compact));
    }
    if (json.isObject()) {
        return QString::fromUtf8(QJsonDocument(json.toObject()).toJson(QJsonDocument::Compact));
    }
    return QStringLiteral("null");
}

QString formatNumber(double value) {
    if (!std::isfinite(value)) {
        return QStringLiteral("0");
    }
    if (value == 0.0) {
        return QStringLiteral("0");
    }
    return QString::number(value, 'g', 15);
}

QString validateCustomData(const QVariant& raw) {
    const QVariant unwrapped = unwrapJs(raw);
    const QVariantMap data = unwrapped.typeId() == QMetaType::QVariantMap ? unwrapped.toMap() : QVariantMap{};
    const QVariant curvesVal = (data.contains(QStringLiteral("curves")) && !data.value(QStringLiteral("curves")).isNull())
        ? data.value(QStringLiteral("curves"))
        : QVariant(QVariantList{});
    const bool curvesIsList = curvesVal.typeId() == QMetaType::QVariantList;
    const QVariantList curves = curvesIsList ? curvesVal.toList() : QVariantList{};
    if (curvesIsList && curves.isEmpty()) {
        return {};
    }
    const bool hasBase = data.contains(QStringLiteral("timeBase")) && !data.value(QStringLiteral("timeBase")).isNull();
    const QVariant baseVal = hasBase ? data.value(QStringLiteral("timeBase")) : QVariant{};
    const QString base = baseVal.typeId() == QMetaType::QString ? baseVal.toString() : QString{};
    if (hasBase && base != u"clip" && base != u"source") {
        return QStringLiteral("timeBase is %1; expected clip or source").arg(jsonStringifyScalar(baseVal));
    }
    if (!curvesIsList) {
        return QStringLiteral("curves must be an array");
    }
    if (curves.size() > 16) {
        return QStringLiteral("%1 curves; the limit is 16").arg(curves.size());
    }
    const auto& props = allowedProperties();
    const auto& propSet = allowedPropertySet();
    QSet<QString> seen;
    for (int i = 0; i < curves.size(); ++i) {
        const QVariant& item = curves.at(i);
        if (item.typeId() != QMetaType::QVariantMap) {
            return QStringLiteral("curves[%1] is not an object").arg(i);
        }
        const QVariantMap curve = item.toMap();
        const QVariant propVal = curve.value(QStringLiteral("property"));
        if (propVal.typeId() != QMetaType::QString || !propSet.contains(propVal.toString())) {
            return QStringLiteral("curves[%1].property is %2; expected one of %3")
                .arg(i)
                .arg(propVal.isValid() ? jsonStringifyScalar(propVal) : QStringLiteral("undefined"))
                .arg(props.join(QStringLiteral(", ")));
        }
        const QString property = propVal.toString();
        const QString prefix = QStringLiteral("curves[%1] (%2)").arg(i).arg(property);
        const QVariant keysVal = curve.value(QStringLiteral("keyframes"));
        if (keysVal.typeId() != QMetaType::QVariantList || keysVal.toList().isEmpty()) {
            return prefix + QStringLiteral(" has no keyframes");
        }
        const QVariantList keys = keysVal.toList();
        if (keys.size() > 4096) {
            return QStringLiteral("%1 has %2 keyframes; the limit is 4096").arg(prefix).arg(keys.size());
        }
        for (int k = 0; k < keys.size(); ++k) {
            const QVariant& keyVal = keys.at(k);
            if (keyVal.typeId() != QMetaType::QVariantMap) {
                return QStringLiteral("%1 keyframe %2 needs finite numeric %3 and `value`")
                    .arg(prefix)
                    .arg(k)
                    .arg(base == u"source" ? QStringLiteral("`sourceMs`") : QStringLiteral("`t`"));
            }
            const QVariantMap key = keyVal.toMap();
            if ((base != u"source" && !isFiniteNumber(key.value(QStringLiteral("t")))) ||
                !isFiniteNumber(key.value(QStringLiteral("value")))) {
                return QStringLiteral("%1 keyframe %2 needs finite numeric %3 and `value`")
                    .arg(prefix)
                    .arg(k)
                    .arg(base == u"source" ? QStringLiteral("`sourceMs`") : QStringLiteral("`t`"));
            }
        }
        if (base == u"source") {
            double prevMs = 0.0;
            for (int k = 0; k < keys.size(); ++k) {
                const QVariantMap key = keys.at(k).toMap();
                double ms = 0.0;
                if (!isFiniteNumber(key.value(QStringLiteral("sourceMs")), &ms) || ms < 0.0) {
                    return QStringLiteral("%1 keyframe %2 needs a finite non-negative `sourceMs` \u2014 a source-anchored curve is placed by it")
                        .arg(prefix)
                        .arg(k);
                }
                if (k > 0 && ms < prevMs) {
                    return QStringLiteral("%1 keyframe %2 goes back in the source (%3ms after %4ms) \u2014 keyframes must ascend")
                        .arg(prefix)
                        .arg(k)
                        .arg(formatNumber(ms))
                        .arg(formatNumber(prevMs));
                }
                prevMs = ms;
            }
        }
        if (seen.contains(property)) {
            return QStringLiteral("two curves drive \"%1\" \u2014 one curve per property").arg(property);
        }
        seen.insert(property);
    }
    return {};
}

CustomKeyframesModel::Row parseKeyframeRow(const QVariant& item, bool sourceAnchored) {
    CustomKeyframesModel::Row row;
    if (item.typeId() == QMetaType::QVariantMap) {
        const QVariantMap map = item.toMap();
        double t = 0.0;
        if (isFiniteNumber(map.value(QStringLiteral("t")), &t)) {
            row.t = t;
        }
        double sourceMs = 0.0;
        if (isFiniteNumber(map.value(QStringLiteral("sourceMs")), &sourceMs)) {
            row.sourceMs = sourceMs;
        }
        double value = 0.0;
        if (isFiniteNumber(map.value(QStringLiteral("value")), &value)) {
            row.value = value;
        }
        row.easing = map.value(QStringLiteral("easing")).toString();
    }
    row.timeText = sourceAnchored
        ? formatNumber(row.sourceMs) + QStringLiteral("ms")
        : QString::number(row.t, 'f', 2);
    row.valueText = formatNumber(row.value);
    return row;
}

}  // namespace

CustomKeyframesModel::CustomKeyframesModel(QObject* parent) : QAbstractListModel(parent) {}

int CustomKeyframesModel::rowCount(const QModelIndex& parent) const {
    return parent.isValid() ? 0 : static_cast<int>(m_rows.size());
}

QVariant CustomKeyframesModel::data(const QModelIndex& index, int role) const {
    if (!index.isValid() || index.row() < 0 || index.row() >= static_cast<int>(m_rows.size())) {
        return {};
    }
    const auto& row = m_rows[static_cast<std::size_t>(index.row())];
    switch (role) {
    case TimeRole: return row.t;
    case TimeTextRole: return row.timeText;
    case SourceMsRole: return row.sourceMs;
    case ValueRole: return row.value;
    case ValueTextRole: return row.valueText;
    case EasingRole: return row.easing;
    case CanDeleteRole: return m_rows.size() > 1;
    default: return {};
    }
}

QHash<int, QByteArray> CustomKeyframesModel::roleNames() const {
    return {
        {TimeRole, "t"},
        {TimeTextRole, "timeText"},
        {SourceMsRole, "sourceMs"},
        {ValueRole, "value"},
        {ValueTextRole, "valueText"},
        {EasingRole, "easing"},
        {CanDeleteRole, "canDelete"},
    };
}

void CustomKeyframesModel::sync(const QVariantList& keyframes, bool sourceAnchored) {
    const int oldCount = static_cast<int>(m_rows.size());
    const int newCount = static_cast<int>(keyframes.size());
    const bool oldCanDelete = oldCount > 1;
    const bool newCanDelete = newCount > 1;

    if (newCount < oldCount) {
        beginRemoveRows({}, newCount, oldCount - 1);
        m_rows.resize(static_cast<std::size_t>(newCount));
        endRemoveRows();
    }

    const int common = std::min(oldCount, newCount);
    for (int i = 0; i < common; ++i) {
        Row next = parseKeyframeRow(keyframes.at(i), sourceAnchored);
        auto& current = m_rows[static_cast<std::size_t>(i)];
        QList<int> roles;
        if (current.t != next.t) { roles.append(TimeRole); }
        if (current.timeText != next.timeText) { roles.append(TimeTextRole); }
        if (current.sourceMs != next.sourceMs) { roles.append(SourceMsRole); }
        if (current.value != next.value) { roles.append(ValueRole); }
        if (current.valueText != next.valueText) { roles.append(ValueTextRole); }
        if (current.easing != next.easing) { roles.append(EasingRole); }
        if (oldCanDelete != newCanDelete) { roles.append(CanDeleteRole); }
        if (!roles.isEmpty()) {
            current = std::move(next);
            const QModelIndex idx = index(i);
            emit dataChanged(idx, idx, roles);
        }
    }

    if (newCount > oldCount) {
        beginInsertRows({}, oldCount, newCount - 1);
        m_rows.reserve(static_cast<std::size_t>(newCount));
        for (int i = oldCount; i < newCount; ++i) {
            m_rows.push_back(parseKeyframeRow(keyframes.at(i), sourceAnchored));
        }
        endInsertRows();
    }

    if (oldCount != newCount) {
        emit countChanged();
    }
}

CustomCurvesModel::CustomCurvesModel(QObject* parent) : QAbstractListModel(parent) {}

CustomCurvesModel::~CustomCurvesModel() = default;

int CustomCurvesModel::rowCount(const QModelIndex& parent) const {
    return parent.isValid() ? 0 : static_cast<int>(m_curves.size());
}

QVariant CustomCurvesModel::data(const QModelIndex& index, int role) const {
    if (!index.isValid() || index.row() < 0 || index.row() >= static_cast<int>(m_curves.size())) {
        return {};
    }
    const auto& entry = m_curves[static_cast<std::size_t>(index.row())];
    switch (role) {
    case PropertyRole: return entry.property;
    case KeyframesModelRole: return QVariant::fromValue(static_cast<QObject*>(entry.keyframes.get()));
    default: return {};
    }
}

QHash<int, QByteArray> CustomCurvesModel::roleNames() const {
    return {
        {PropertyRole, "property"},
        {KeyframesModelRole, "keyframesModel"},
    };
}

QStringList CustomCurvesModel::properties() const {
    return allowedProperties();
}

QVariantList CustomCurvesModel::propertyOptions() const {
    static const QVariantList kOptions = [] {
        QVariantList out;
        const auto& props = allowedProperties();
        out.reserve(props.size());
        for (const QString& prop : props) {
            out.append(QVariantMap{{QStringLiteral("value"), prop}, {QStringLiteral("label"), prop}});
        }
        return out;
    }();
    return kOptions;
}

void CustomCurvesModel::setCustom(const QVariant& custom) {
    m_custom = unwrapJs(custom);
    sync();
}

void CustomCurvesModel::setSourceAnchored(bool sourceAnchored) {
    if (m_sourceAnchored == sourceAnchored) {
        return;
    }
    m_sourceAnchored = sourceAnchored;
    emit sourceAnchoredChanged();
    sync();
}

QString CustomCurvesModel::curveError(const QVariant& input) const {
    if (!input.isValid() || (input.userType() == qMetaTypeId<QJSValue>() && input.value<QJSValue>().isUndefined())) {
        return m_validationError;
    }
    return validateCustomData(input);
}

QString CustomCurvesModel::firstUnusedProperty() const {
    QSet<QString> used;
    for (const auto& entry : m_curves) {
        used.insert(entry.property);
    }
    for (const QString& prop : allowedProperties()) {
        if (!used.contains(prop)) {
            return prop;
        }
    }
    return {};
}

void CustomCurvesModel::sync() {
    const QVariantMap map = m_custom.typeId() == QMetaType::QVariantMap ? m_custom.toMap() : QVariantMap{};
    const bool nextBaked = map.contains(QStringLiteral("code")) && map.value(QStringLiteral("code")).isValid() &&
                           !map.value(QStringLiteral("code")).isNull();
    const QString nextError = validateCustomData(m_custom);
    const QVariant curvesVal = map.value(QStringLiteral("curves"));
    const QVariantList curves = (!nextBaked && curvesVal.typeId() == QMetaType::QVariantList)
        ? curvesVal.toList()
        : QVariantList{};

    const int oldCount = static_cast<int>(m_curves.size());
    const int newCount = static_cast<int>(curves.size());

    if (newCount < oldCount) {
        std::vector<std::unique_ptr<CustomKeyframesModel>> retired;
        retired.reserve(static_cast<std::size_t>(oldCount - newCount));
        beginRemoveRows({}, newCount, oldCount - 1);
        for (int i = newCount; i < oldCount; ++i) {
            retired.push_back(std::move(m_curves[static_cast<std::size_t>(i)].keyframes));
        }
        m_curves.resize(static_cast<std::size_t>(newCount));
        endRemoveRows();
    }

    const int common = std::min(oldCount, newCount);
    for (int i = 0; i < common; ++i) {
        const QVariantMap c = curves.at(i).typeId() == QMetaType::QVariantMap ? curves.at(i).toMap() : QVariantMap{};
        const QString prop = c.value(QStringLiteral("property")).toString();
        const QVariantList keys = c.value(QStringLiteral("keyframes")).typeId() == QMetaType::QVariantList
            ? c.value(QStringLiteral("keyframes")).toList()
            : QVariantList{};
        auto& entry = m_curves[static_cast<std::size_t>(i)];
        if (entry.property != prop) {
            entry.property = prop;
            const QModelIndex idx = index(i);
            emit dataChanged(idx, idx, {PropertyRole});
        }
        entry.keyframes->sync(keys, m_sourceAnchored);
    }

    if (newCount > oldCount) {
        beginInsertRows({}, oldCount, newCount - 1);
        m_curves.reserve(static_cast<std::size_t>(newCount));
        for (int i = oldCount; i < newCount; ++i) {
            const QVariantMap c = curves.at(i).typeId() == QMetaType::QVariantMap ? curves.at(i).toMap() : QVariantMap{};
            const QString prop = c.value(QStringLiteral("property")).toString();
            const QVariantList keys = c.value(QStringLiteral("keyframes")).typeId() == QMetaType::QVariantList
                ? c.value(QStringLiteral("keyframes")).toList()
                : QVariantList{};
            auto model = std::make_unique<CustomKeyframesModel>();
            QQmlEngine::setObjectOwnership(model.get(), QQmlEngine::CppOwnership);
            model->sync(keys, m_sourceAnchored);
            m_curves.push_back(CurveEntry{prop, std::move(model)});
        }
        endInsertRows();
    }

    QSet<QString> used;
    for (const auto& entry : m_curves) {
        used.insert(entry.property);
    }
    const bool nextCanAdd = std::any_of(allowedProperties().cbegin(), allowedProperties().cend(),
                                        [&](const QString& p) { return !used.contains(p); });

    if (m_baked != nextBaked) {
        m_baked = nextBaked;
        emit bakedChanged();
    }
    if (m_validationError != nextError) {
        m_validationError = nextError;
        emit validationErrorChanged();
    }
    if (m_canAddCurve != nextCanAdd) {
        m_canAddCurve = nextCanAdd;
        emit canAddCurveChanged();
    }
}
