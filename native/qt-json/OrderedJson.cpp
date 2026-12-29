#include "OrderedJson.h"
#include "DocumentJson.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QMetaType>
#include <QVariant>

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <string>
#include <unordered_map>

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

namespace {
namespace savejson = nodetool::document_cores::savejson;

bool readOrdered(QByteArrayView bytes, Ordered& value) {
    std::string error;
    return savejson::parseStrict({bytes.data(), static_cast<std::size_t>(bytes.size())}, value, error);
}

const std::string* rowId(const Ordered& row) {
    const auto id = row.find("id");
    return id == row.end() ? nullptr : id->get_ptr<const std::string*>();
}

} // namespace

// Both trees have passed the depth check. Reuse untouched values, including
// the original 64-bit integer representation of a projected number.
Ordered applyProjection(Ordered edited, const Ordered& original) {
    if (edited.is_object() && original.is_object()) {
        Ordered result = Ordered::object();
        for (const auto& [key, previous] : original.items()) {
            auto field = edited.find(key);
            if (field != edited.end()) {
                result[key] = applyProjection(std::move(*field), previous);
            }
        }
        for (auto& [key, value] : edited.items()) {
            if (!original.contains(key)) { result[key] = std::move(value); }
        }
        return result;
    }
    if (edited.is_array() && original.is_array()) {
        std::unordered_map<std::string_view, const Ordered*> byId;
        for (const auto& row : original) {
            if (const auto* id = rowId(row)) { byId.emplace(*id, &row); }
        }
        for (std::size_t i = 0; i < edited.size(); ++i) {
            auto& row = edited[i];
            if (const auto* id = rowId(row)) {
                if (const auto found = byId.find(*id); found != byId.end()) {
                    row = applyProjection(std::move(row), *found->second);
                }
            } else if (i < original.size()) {
                row = applyProjection(std::move(row), original[i]);
            }
        }
    } else if (original.is_number_integer() && edited.is_number()) {
        // Generated double fields and uint64 file extensions can only project
        // the nearest double. Qt may store that double as an integral value.
        // Compare the actual projected integer, since two distinct exact
        // 64-bit edits can also have the same double representation.
        const double projected = original.get<double>();
        if (std::abs(projected) > kMaxSafeInt && projected == edited.get<double>() &&
            (edited.is_number_float() || edited == QJsonValue(projected).toInteger())) {
            return original;
        }
    }
    return edited;
}

QByteArray exactJson(const QJsonValue& value, QByteArrayView original) {
    auto edited = toOrdered(value);
    if (!edited) { return {}; }
    if (!original.isEmpty()) {
        Ordered source;
        if (!readOrdered(original, source)) { return {}; }
        edited.value = applyProjection(std::move(edited.value), source);
    }
    return QByteArray::fromStdString(savejson::stringifyExact(edited.value));
}

QByteArray jsonAt(QByteArrayView bytes, std::initializer_list<std::string_view> path, QJsonValue* projection) {
    Ordered root;
    if (!readOrdered(bytes, root)) { return {}; }
    const Ordered* value = &root;
    for (const auto key : path) {
        const auto it = value->find(key);
        if (it == value->end()) { return {}; }
        value = &*it;
    }
    if (projection) {
        auto result = toQJson(*value);
        if (!result) { return {}; }
        *projection = std::move(result.value);
    }
    return QByteArray::fromStdString(savejson::stringifyExact(*value));
}

QByteArray withDocument(const QJsonObject& fields, QByteArrayView document) {
    auto metadata = fields;
    metadata.remove(QStringLiteral("document"));
    auto encoded = toOrdered(metadata);
    Ordered body;
    if (!encoded || !readOrdered(document, body) || !body.is_object()) { return {}; }
    encoded.value["document"] = std::move(body);
    if (!savejson::checkDepth(encoded.value)) { return {}; }
    return QByteArray::fromStdString(savejson::stringifyExact(encoded.value));
}

QByteArray serializeJsonValue(const QJsonValue& value, bool indented) {
    if (!indented) { return exactJson(value); }
    const auto ordered = toOrdered(value);
    return ordered ? QByteArray::fromStdString(savejson::stringifyExact(ordered.value, 4)) : QByteArray{};
}

} // namespace nt::qtjson
