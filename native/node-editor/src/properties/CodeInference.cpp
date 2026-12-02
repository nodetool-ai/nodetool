#include "CodeInference.h"
#include <QDebug>
#include <QFile>
#include <QHash>
#include <QJSEngine>
#include <QStringList>
#include <immer/flex_vector_transient.hpp>

namespace nodetool::node_editor {
namespace {
struct InferredCodePorts {
    QStringList inputs;
    QStringList outputs;
};
} // namespace

schema::GraphNode withVisibleCodePorts(schema::GraphNode node) {
    if (node.type != QLatin1String("nodetool.code.Code")) { return node; }
    auto inferred = withInferredCodePorts(node);
    auto outputs = inferred.dynamic_outputs().value_or(schema::Map<schema::PropertyTypeMetadata>{});
    if (const auto& existing = node.dynamic_outputs(); existing.has_value()) {
        for (const auto& [k, v] : *existing) { outputs.insert_or_assign(k, v); }
    }
    inferred.editCold([&](auto& cold) { cold.dynamic_outputs = std::move(outputs); });
    return inferred;
}

schema::GraphNode withInferredCodePorts(schema::GraphNode node, const schema::Rows<schema::GraphEdge>& edges) {
    if (node.type != QLatin1String("nodetool.code.Code")) { return node; }
    // The parser is local and never evaluates the user's source.
    // native-rules #14: thread_local mutable engine and init flag
    thread_local QJSEngine engine;
    thread_local bool initialized = false;
    if (!initialized) {
        for (const auto& path : {":/editor/code/acorn.js", ":/editor/code/inference.js"}) {
            QFile file(path);
            if (!file.open(QIODevice::ReadOnly)) { qWarning() << file.errorString(); return node; }
            auto script = QString::fromUtf8(file.readAll());
            // QV4 tail-call optimization drops Acorn's returned property assignment.
            // Sloppy mode disables that optimization without changing parsed syntax.
            if (QString::fromLatin1(path).endsWith(QLatin1String("acorn.js"))) { script.replace(QLatin1String("'use strict';"), QString{}); }
            const auto loaded = engine.evaluate(script, path);
            if (loaded.isError()) { qWarning() << loaded.toString(); return node; }
        }
        initialized = true;
    }
    // Graph projection asks for every card on each refresh, so parse each source once.
    // native-rules #14: thread_local mutable parse cache
    thread_local QHash<QString, InferredCodePorts> parsed;
    const auto source = node.data.has_value() ? node.data->toObject().value(QLatin1String("code")).toString() : QString{};
    auto cached = parsed.constFind(source);
    if (cached == parsed.constEnd()) {
        const auto result = engine.globalObject().property(QStringLiteral("infer")).call({source});
        if (result.isError()) { qWarning() << result.toString() << result.property(QStringLiteral("stack")).toString(); return node; }
        if (parsed.size() >= 256) { parsed.clear(); }
        const auto map = result.toVariant().toMap();
        InferredCodePorts ports;
        ports.inputs = map.value(QStringLiteral("inputs")).toStringList();
        ports.outputs = map.value(QStringLiteral("outputs")).toStringList();
        cached = parsed.insert(source, std::move(ports));
    }
    const auto& inferred = cached.value();
    auto inputs = node.dynamic_properties().has_value() ? node.dynamic_properties()->toObject() : QJsonObject{}; // json-boundary: dynamic property values map
    for (const auto& key : inferred.inputs) {
        if (!inputs.contains(key)) { inputs.insert(key, QString{}); }
    }
    auto outputs = node.dynamic_outputs().value_or(schema::Map<schema::PropertyTypeMetadata>{});
    if (!inferred.outputs.isEmpty()) {
        schema::Map<schema::PropertyTypeMetadata> next;
        schema::PropertyTypeMetadata defaultAny;
        defaultAny.omittedFields_.set();
        defaultAny = defaultAny.withType(QStringLiteral("any"));
        defaultAny.type_args = schema::List<schema::Indirect<schema::PropertyTypeMetadata>>{};
        defaultAny.optional = false;
        for (const auto& key : inferred.outputs) {
            const auto found = outputs.find(key);
            next.insert_or_assign(key, found != outputs.end() ? found->second : defaultAny);
        }
        for (const auto& box : edges) {
            const auto& edge = box.get();
            if (edge.source == node.id) {
                const auto found = outputs.find(edge.sourceHandle);
                if (found != outputs.end()) { next.insert_or_assign(edge.sourceHandle, found->second); }
            }
        }
        outputs = std::move(next);
    }
    node.editCold([&](auto& cold) {
        cold.dynamic_properties = QJsonValue{inputs}; // json-boundary: dynamic property values map
        cold.dynamic_outputs = std::move(outputs);
    });
    return node;
}

QJsonObject withVisibleCodePorts(QJsonObject node) { // json-boundary: legacy JSON overload
    if (node.value(QLatin1String("type")) != QLatin1String("nodetool.code.Code")) { return node; }
    return withVisibleCodePorts(schema::GraphNode::fromJson(node)).toJson();
}

QJsonObject withInferredCodePorts(QJsonObject node, const QJsonArray& edges) { // json-boundary: legacy JSON overload
    if (node.value(QLatin1String("type")) != QLatin1String("nodetool.code.Code")) { return node; }
    schema::Rows<schema::GraphEdge> typedEdges;
    {
        auto t = typedEdges.transient();
        for (const auto& v : edges) {
            t.push_back(schema::Box<schema::GraphEdge>{schema::GraphEdge::fromJson(v.toObject())});
        }
        typedEdges = t.persistent();
    }
    return withInferredCodePorts(schema::GraphNode::fromJson(node), typedEdges).toJson();
}
}
