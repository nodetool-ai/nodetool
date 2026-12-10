#pragma once
#include "model/generated/NodeEditorSchema.h"
#include <QJsonArray>  // json-boundary: legacy dynamic port type decoding
#include <QJsonObject> // json-boundary: legacy dynamic port type decoding
#include <QSet>

namespace nodetool::node_editor {

// Decode accepted legacy input declarations without changing their stored JSON.
// Output validation still requires the canonical object shape on import.
inline schema::PropertyTypeMetadata normalizedDynamicPortTypeFromJson(QJsonValue value) { // json-boundary: legacy dynamic port type decode
    for (int depth = 0; depth <= 128; ++depth) {
        if (value.isString()) {
            const auto name = value.toString();
            if (name.isEmpty()) { return {}; }
            return schema::PropertyTypeMetadata{}.withType(name);
        }
        if (!value.isObject()) { return {}; }
        const auto object = value.toObject();
        const auto type = object.value(QStringLiteral("type"));
        if (type.isString()) {
            return type.toString().isEmpty() ? schema::PropertyTypeMetadata{} : schema::PropertyTypeMetadata::fromJson(object);
        }
        if (!type.isObject()) { return {}; }
        value = type;
    }
    return {};
}

// An Agent control wire. edge_type is a typed field, so it never appears in
// extras once decoded. Legacy shapes keep `type` or `data.edge_type`.
inline bool isControlWireEdge(const schema::GraphEdge &edge) {
    return edge.edge_typeOr() == QLatin1String("control")
        || edge.sourceHandle == QLatin1String("__control__")
        || edge.targetHandle == QLatin1String("__control__")
        || edge.extras.value(QLatin1String("type")).toString() == QLatin1String("control")
        || edge.extras.value(QLatin1String("data")).toObject().value(QLatin1String("edge_type")).toString() == QLatin1String("control");
}

inline schema::PropertyTypeMetadata normalizedDynamicPortTypeTyped(const schema::GraphNodeDynamicInputsValue &slot) {
    if (const auto *name = std::get_if<QString>(&slot)) {
        return name->isEmpty() ? schema::PropertyTypeMetadata{} : schema::PropertyTypeMetadata{}.withType(*name);
    }
    if (const auto *meta = std::get_if<schema::DynamicSlotMetadata>(&slot)) {
        if (!meta->type.type.isEmpty()) { return meta->type; }
        if (meta->extras.contains(QLatin1String("type")) || meta->type.extras.contains(QLatin1String("type"))) {
            return normalizedDynamicPortTypeFromJson(meta->toJson());
        }
        return {};
    }
    if (const auto *raw = std::get_if<QJsonValue>(&slot)) { // json-boundary: unparsed legacy dynamic slot variant arm
        return normalizedDynamicPortTypeFromJson(*raw);
    }
    return {};
}

inline QJsonObject normalizedDynamicPortType(QJsonValue value) { // json-boundary: legacy dynamic port type decode
    for (int depth = 0; depth <= 128; ++depth) {
        if (value.isString()) { return value.toString().isEmpty() ? QJsonObject{} : QJsonObject{{"type", value}}; } // json-boundary: legacy string port
        if (!value.isObject()) { return {}; }
        const auto object = value.toObject();
        const auto type = object.value("type");
        if (type.isString()) { return type.toString().isEmpty() ? QJsonObject{} : object; } // json-boundary: legacy port object
        if (!type.isObject()) { return {}; }
        value = type;
    }
    return {};
}

// Mirrors web TypeHandler.isConnectable, including its permissive union overlap.
inline bool connectionTypesCompatible(const schema::PropertyTypeMetadata &source,
                                      const schema::PropertyTypeMetadata &target,
                                      int depth = 0) {
    if (depth > 128) { return false; }
    const auto &a = source.type;
    const auto &b = target.type;
    if (a.isEmpty() || b.isEmpty()) { return false; }
    if (a == QLatin1String("any") || b == QLatin1String("any")) { return true; }
    if ((a == QLatin1String("cv") && b == QLatin1String("chunk"))
        || (a == QLatin1String("chunk") && b == QLatin1String("cv"))) { return true; }
    const auto aaSize = source.type_args ? source.type_args->size() : std::size_t{0};
    const auto baSize = target.type_args ? target.type_args->size() : std::size_t{0};
    if (a != QLatin1String("list") && b == QLatin1String("list") && baSize == 1
        && target.type_args->at(0)
        && connectionTypesCompatible(source, *target.type_args->at(0), depth + 1)) {
        return true;
    }
    if (a == QLatin1String("union")) {
        if (source.type_args) {
            for (const auto &arg : *source.type_args) {
                if (arg && connectionTypesCompatible(*arg, target, depth + 1)) { return true; }
            }
        }
        return false;
    }
    if (b == QLatin1String("union")) {
        if (target.type_args) {
            for (const auto &arg : *target.type_args) {
                if (arg && connectionTypesCompatible(source, *arg, depth + 1)) { return true; }
            }
        }
        return false;
    }
    if (b == QLatin1String("object")) {
        static const QSet<QString> nonObjects{
            QStringLiteral("str"), QStringLiteral("number"), QStringLiteral("boolean"),
            QStringLiteral("null"), QStringLiteral("enum"), QStringLiteral("list"),
            QStringLiteral("dict"), QStringLiteral("union"), QStringLiteral("tuple")};
        return !nonObjects.contains(a);
    }
    if (b == QLatin1String("enum")) {
        const auto srcName = source.type_nameOr();
        const auto tgtName = target.type_nameOr();
        return a == QLatin1String("str")
            || (a == QLatin1String("enum") && !srcName.isEmpty() && srcName == tgtName);
    }
    if (a == QLatin1String("enum")) { return b == QLatin1String("str"); }
    if (a == QLatin1String("list")) {
        return b == QLatin1String("list")
            && (aaSize != 1 || baSize != 1
                || (source.type_args->at(0) && target.type_args->at(0)
                    && connectionTypesCompatible(*source.type_args->at(0), *target.type_args->at(0), depth + 1)));
    }
    if (a == QLatin1String("dict")) {
        if (b != QLatin1String("dict")) { return false; }
        if (aaSize < 2 || baSize < 2) { return true; }
        return aaSize == 2 && baSize == 2
            && source.type_args->at(0) && target.type_args->at(0)
            && source.type_args->at(1) && target.type_args->at(1)
            && connectionTypesCompatible(*source.type_args->at(0), *target.type_args->at(0), depth + 1)
            && connectionTypesCompatible(*source.type_args->at(1), *target.type_args->at(1), depth + 1);
    }
    return a == b;
}

inline bool connectionTypesCompatible(const QJsonObject &source, const QJsonObject &target, int depth = 0) { // json-boundary: legacy JSON type check bridge
    return connectionTypesCompatible(schema::PropertyTypeMetadata::fromJson(source),
                                     schema::PropertyTypeMetadata::fromJson(target), depth);
}

}
