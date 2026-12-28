#include "OrderedJson.h"

#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonParseError>
#include <QMetaType>
#include <QVariant>

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <string>

namespace nt::qtjson {
namespace {

using nodetool::document_cores::savejson::kMaxJsonDepth;
using nodetool::document_cores::savejson::Ordered;

constexpr double kMaxSafeInt = 9007199254740991.0;

JsonResult<QJsonValue> toQJsonDepth(const Ordered& value, std::size_t depth) {
    if (depth > kMaxJsonDepth) {
        return JsonResult<QJsonValue>::failure(QStringLiteral("JSON nesting depth exceeds maximum."));
    }
    switch (value.type()) {
    case Ordered::value_t::null:
        return JsonResult<QJsonValue>::success(QJsonValue::Null);
    case Ordered::value_t::boolean:
        return JsonResult<QJsonValue>::success(QJsonValue(value.get<bool>()));
    case Ordered::value_t::number_integer:
        return JsonResult<QJsonValue>::success(QJsonValue(static_cast<qint64>(value.get<std::int64_t>())));
    case Ordered::value_t::number_unsigned: {
        const auto u = value.get<std::uint64_t>();
        if (u > static_cast<std::uint64_t>(std::numeric_limits<std::int64_t>::max())) {
            return JsonResult<QJsonValue>::failure(
                QStringLiteral("Unsigned 64-bit integer exceeds QJsonValue signed 64-bit range."));
        }
        return JsonResult<QJsonValue>::success(QJsonValue(static_cast<qint64>(u)));
    }
    case Ordered::value_t::number_float: {
        const double d = value.get<double>();
        if (!std::isfinite(d)) {
            return JsonResult<QJsonValue>::failure(QStringLiteral("Non-finite floating-point number cannot be represented in JSON."));
        }
        return JsonResult<QJsonValue>::success(QJsonValue(d));
    }
    case Ordered::value_t::string:
        return JsonResult<QJsonValue>::success(QJsonValue(QString::fromStdString(value.get_ref<const std::string&>())));
    case Ordered::value_t::array: {
        if (depth >= kMaxJsonDepth) {
            return JsonResult<QJsonValue>::failure(QStringLiteral("JSON nesting depth exceeds maximum."));
        }
        QJsonArray out;
        for (const auto& entry : value) {
            auto converted = toQJsonDepth(entry, depth + 1U);
            if (!converted) {
                return converted;
            }
            out.append(std::move(converted.value));
        }
        return JsonResult<QJsonValue>::success(out);
    }
    case Ordered::value_t::object: {
        if (depth >= kMaxJsonDepth) {
            return JsonResult<QJsonValue>::failure(QStringLiteral("JSON nesting depth exceeds maximum."));
        }
        QJsonObject out;
        for (const auto& [k, v] : value.items()) {
            auto converted = toQJsonDepth(v, depth + 1U);
            if (!converted) {
                return converted;
            }
            out.insert(QString::fromStdString(k), std::move(converted.value));
        }
        return JsonResult<QJsonValue>::success(out);
    }
    case Ordered::value_t::binary:
    case Ordered::value_t::discarded:
        return JsonResult<QJsonValue>::failure(QStringLiteral("Unsupported JSON value type."));
    }
    return JsonResult<QJsonValue>::failure(QStringLiteral("Unsupported JSON value type."));
}

JsonResult<Ordered> toOrderedDepth(const QJsonValue& value, std::size_t depth) {
    if (depth > kMaxJsonDepth) {
        return JsonResult<Ordered>::failure(QStringLiteral("JSON nesting depth exceeds maximum."));
    }
    switch (value.type()) {
    case QJsonValue::Undefined:
        return JsonResult<Ordered>::failure(QStringLiteral("Undefined value cannot be converted to JSON."));
    case QJsonValue::Null:
        return JsonResult<Ordered>::success(Ordered(nullptr));
    case QJsonValue::Bool:
        return JsonResult<Ordered>::success(Ordered(value.toBool()));
    case QJsonValue::Double: {
        const QVariant var = value.toVariant();
        if (var.metaType().id() == QMetaType::LongLong || var.metaType().id() == QMetaType::Int) {
            return JsonResult<Ordered>::success(Ordered(static_cast<std::int64_t>(value.toInteger())));
        }
        if (var.metaType().id() == QMetaType::ULongLong || var.metaType().id() == QMetaType::UInt) {
            const qulonglong u = var.toULongLong();
            if (u <= static_cast<qulonglong>(std::numeric_limits<std::int64_t>::max())) {
                return JsonResult<Ordered>::success(Ordered(static_cast<std::int64_t>(u)));
            }
            return JsonResult<Ordered>::success(Ordered(static_cast<std::uint64_t>(u)));
        }
        const double d = value.toDouble();
        if (!std::isfinite(d)) {
            return JsonResult<Ordered>::failure(QStringLiteral("Non-finite floating-point number cannot be converted to JSON."));
        }
        if (std::trunc(d) == d && d >= -kMaxSafeInt && d <= kMaxSafeInt) {
            return JsonResult<Ordered>::success(Ordered(static_cast<std::int64_t>(d)));
        }
        return JsonResult<Ordered>::success(Ordered(d));
    }
    case QJsonValue::String:
        return JsonResult<Ordered>::success(Ordered(value.toString().toStdString()));
    case QJsonValue::Array: {
        if (depth >= kMaxJsonDepth) {
            return JsonResult<Ordered>::failure(QStringLiteral("JSON nesting depth exceeds maximum."));
        }
        Ordered out = Ordered::array();
        for (const auto& entry : value.toArray()) {
            auto converted = toOrderedDepth(entry, depth + 1U);
            if (!converted) {
                return converted;
            }
            out.push_back(std::move(converted.value));
        }
        return JsonResult<Ordered>::success(std::move(out));
    }
    case QJsonValue::Object: {
        if (depth >= kMaxJsonDepth) {
            return JsonResult<Ordered>::failure(QStringLiteral("JSON nesting depth exceeds maximum."));
        }
        Ordered out = Ordered::object();
        const QJsonObject obj = value.toObject();
        for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
            if (it.value().isUndefined()) {
                continue;
            }
            auto converted = toOrderedDepth(it.value(), depth + 1U);
            if (!converted) {
                return converted;
            }
            out[it.key().toStdString()] = std::move(converted.value);
        }
        return JsonResult<Ordered>::success(std::move(out));
    }
    }
    return JsonResult<Ordered>::failure(QStringLiteral("Unsupported QJsonValue type."));
}

} // namespace

JsonResult<QJsonValue> toQJson(const Ordered& value) {
    return toQJsonDepth(value, 0U);
}

JsonResult<Ordered> toOrdered(const QJsonValue& value) {
    return toOrderedDepth(value, 0U);
}

JsonResult<QJsonValue> parseJsonValue(QByteArrayView bytes) {
    Ordered parsed;
    std::string err;
    const std::string_view sv(bytes.data(), static_cast<std::size_t>(bytes.size()));
    if (!nodetool::document_cores::savejson::parseStrict(sv, parsed, err)) {
        return JsonResult<QJsonValue>::failure(QString::fromStdString(err));
    }
    return toQJson(parsed);
}

QByteArray serializeJsonValue(const QJsonValue& value, bool indented) {
    if (value.isUndefined()) {
        return {};
    }
    if (value.isNull()) {
        return QByteArrayLiteral("null");
    }
    if (value.isArray()) {
        return QJsonDocument(value.toArray()).toJson(indented ? QJsonDocument::Indented : QJsonDocument::Compact);
    }
    if (value.isObject()) {
        return QJsonDocument(value.toObject()).toJson(indented ? QJsonDocument::Indented : QJsonDocument::Compact);
    }
    const QByteArray wrapped = QJsonDocument(QJsonArray{value}).toJson(QJsonDocument::Compact);
    if (wrapped.size() < 2) {
        return {};
    }
    return wrapped.mid(1, wrapped.size() - 2);
}

} // namespace nt::qtjson
