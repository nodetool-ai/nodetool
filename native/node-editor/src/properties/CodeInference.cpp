#include "CodeInference.h"
#include "workflow/code_inference.h"
#include <immer/flex_vector_transient.hpp>

namespace nodetool::node_editor {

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
    const QByteArray sourceUtf8 =
        node.data.has_value() ? node.data->toObject().value(QLatin1String("code")).toString().toUtf8() : QByteArray{};
    const auto analysis = nodetool::document_cores::workflow::analyzeCodeBody(
        std::string_view(sourceUtf8.constData(), static_cast<std::size_t>(sourceUtf8.size())));
    if (!analysis.parseOk) { return node; }

    auto inputs = node.dynamic_properties().has_value() ? node.dynamic_properties()->toObject() : QJsonObject{}; // json-boundary: dynamic property values map
    for (const auto& keyStd : analysis.inferredInputs) {
        const QString key = QString::fromUtf8(keyStd.data(), static_cast<qsizetype>(keyStd.size()));
        if (!inputs.contains(key)) { inputs.insert(key, QString{}); }
    }
    auto outputs = node.dynamic_outputs().value_or(schema::Map<schema::PropertyTypeMetadata>{});
    if (!analysis.inferredOutputs.empty()) {
        schema::Map<schema::PropertyTypeMetadata> next;
        schema::PropertyTypeMetadata defaultAny;
        defaultAny.omittedFields_.set();
        defaultAny = defaultAny.withType(QStringLiteral("any"));
        defaultAny.type_args = schema::List<schema::Indirect<schema::PropertyTypeMetadata>>{};
        defaultAny.optional = false;
        for (const auto& keyStd : analysis.inferredOutputs) {
            const QString key = QString::fromUtf8(keyStd.data(), static_cast<qsizetype>(keyStd.size()));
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
