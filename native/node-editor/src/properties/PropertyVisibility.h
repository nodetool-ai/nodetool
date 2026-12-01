#pragma once
#include "model/generated/NodeEditorSchema.h"
#include <QJsonArray> // json-boundary: dynamic property value and json_schema_extra rule
#include <QJsonObject> // json-boundary: dynamic property value and json_schema_extra rule

namespace nodetool::node_editor {
// Metadata conditions use JavaScript scalar equality, not structural JSON equality.
inline bool visibilityScalarEqual(const QJsonValue &a, const QJsonValue &b) { // json-boundary: dynamic property value comparison
    return !a.isObject() && !a.isArray() && a == b;
}
inline bool propertyConditionSatisfiedFromExtra(const QJsonObject &extra, const QJsonObject &values) { // json-boundary: json_schema_extra visibility rule
    const auto raw = extra.value(QLatin1String("visible_when"));
    if (!raw.isObject() || !raw.toObject().value(QLatin1String("property")).isString()) { return true; }
    const auto rule = raw.toObject();
    auto candidate = values.value(rule.value(QLatin1String("property")).toString());
    const auto path = rule.value(QLatin1String("path")).toString();
    if (!path.isEmpty()) {
        for (const auto &segment : path.split('.')) {
            candidate = candidate.isObject() ? candidate.toObject().value(segment) : QJsonValue(QJsonValue::Undefined); // json-boundary: dynamic property value traversal
        }
    }
    const auto contains = [&](const QJsonValue &value) { // json-boundary: dynamic property value comparison
        if (!candidate.isArray()) { return false; }
        for (const auto &entry : candidate.toArray()) {
            if (visibilityScalarEqual(entry, value)) { return true; }
        }
        return false;
    };
    if (rule.value(QLatin1String("includes_any")).isArray()) {
        for (const auto &value : rule.value(QLatin1String("includes_any")).toArray()) {
            if (contains(value)) { return true; }
        }
        return false;
    }
    if (rule.contains(QLatin1String("includes"))) { return contains(rule.value(QLatin1String("includes"))); }
    if (rule.contains(QLatin1String("equals"))) { return visibilityScalarEqual(candidate, rule.value(QLatin1String("equals"))); }
    if (candidate.isNull() || candidate.isUndefined()) { return false; }
    if (candidate.isBool()) { return candidate.toBool(); }
    if (candidate.isDouble()) { return candidate.toDouble() != 0; }
    if (candidate.isString()) { return !candidate.toString().isEmpty(); }
    return true;
}
inline bool propertyConditionSatisfied(const schema::Property &property, const QJsonObject &values) { // json-boundary: dynamic node property map
    if (!property.json_schema_extra.has_value() || !property.json_schema_extra->value.has_value()) { return true; }
    return propertyConditionSatisfiedFromExtra(property.json_schema_extra->value->toObject(), values);
}
inline bool propertyConditionSatisfied(const QJsonObject &property, const QJsonObject &values) { // json-boundary: legacy JSON overload
    return propertyConditionSatisfiedFromExtra(property.value(QLatin1String("json_schema_extra")).toObject(), values);
}
}
