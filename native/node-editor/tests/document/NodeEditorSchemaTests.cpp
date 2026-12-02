#include "model/generated/NodeEditorGetterCheck.h"
#include "model/generated/NodeEditorSchema.h"

#include <QDir>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonValue>
#include <QTest>

namespace schema = nodetool::node_editor::schema;

namespace {

QString describeJsonDiff(const QJsonValue& actual, const QJsonValue& expected,
                         const QString& path = QStringLiteral("$")) {
    if (actual == expected) {
        return {};
    }
    if (actual.type() != expected.type()) {
        return QStringLiteral("%1: type mismatch (actual=%2, expected=%3)")
            .arg(path)
            .arg(int(actual.type()))
            .arg(int(expected.type()));
    }
    if (actual.isObject()) {
        const QJsonObject aObj = actual.toObject();
        const QJsonObject eObj = expected.toObject();
        for (auto it = eObj.constBegin(); it != eObj.constEnd(); ++it) {
            if (!aObj.contains(it.key())) {
                return QStringLiteral("%1.%2: missing key in actual").arg(path, it.key());
            }
            const QString sub = describeJsonDiff(aObj.value(it.key()), it.value(),
                                                 path + QLatin1Char('.') + it.key());
            if (!sub.isEmpty()) {
                return sub;
            }
        }
        for (auto it = aObj.constBegin(); it != aObj.constEnd(); ++it) {
            if (!eObj.contains(it.key())) {
                return QStringLiteral("%1.%2: unexpected extra key in actual").arg(path, it.key());
            }
        }
    } else if (actual.isArray()) {
        const QJsonArray aArr = actual.toArray();
        const QJsonArray eArr = expected.toArray();
        if (aArr.size() != eArr.size()) {
            return QStringLiteral("%1: array length mismatch (actual=%2, expected=%3)")
                .arg(path)
                .arg(aArr.size())
                .arg(eArr.size());
        }
        for (qsizetype i = 0; i < eArr.size(); ++i) {
            const QString sub = describeJsonDiff(aArr.at(i), eArr.at(i),
                                                 QStringLiteral("%1[%2]").arg(path).arg(i));
            if (!sub.isEmpty()) {
                return sub;
            }
        }
    }
    return QStringLiteral("%1: value mismatch (actual=%2, expected=%3)")
        .arg(path,
             QString::fromUtf8(QJsonDocument(QJsonArray{actual}).toJson(QJsonDocument::Compact)),
             QString::fromUtf8(QJsonDocument(QJsonArray{expected}).toJson(QJsonDocument::Compact)));
}

QJsonObject loadJsonObject(const QString& filePath, QString* errorOut) {
    QFile file(filePath);
    if (!file.open(QIODevice::ReadOnly)) {
        if (errorOut) {
            *errorOut = QStringLiteral("Failed to open %1: %2").arg(filePath, file.errorString());
        }
        return {};
    }
    QJsonParseError err{};
    const QJsonDocument doc = QJsonDocument::fromJson(file.readAll(), &err);
    if (err.error != QJsonParseError::NoError || !doc.isObject()) {
        if (errorOut) {
            *errorOut = QStringLiteral("Invalid JSON object in %1: %2").arg(filePath, err.errorString());
        }
        return {};
    }
    return doc.object();
}

}  // namespace

class NodeEditorSchemaTests final : public QObject {
    Q_OBJECT

private slots:
    void roundTripsAllShippedExamples() {
        const QDir dir(QStringLiteral(NT_NODE_EDITOR_EXAMPLES_DIR));
        const QStringList files = dir.entryList({QStringLiteral("*.json")}, QDir::Files, QDir::Name);
        QVERIFY2(!files.isEmpty(), "Expected example workflow JSON files in NT_NODE_EDITOR_EXAMPLES_DIR");

        int checked = 0;
        for (const QString& name : files) {
            QString err;
            const QJsonObject input = loadJsonObject(dir.filePath(name), &err);
            QVERIFY2(err.isEmpty(), qPrintable(err));

            const schema::WorkflowResponse parsed = schema::WorkflowResponse::fromJson(input);
            const QJsonObject output = parsed.toJson();
            const QString diff = describeJsonDiff(output, input);
            QVERIFY2(output == input, qPrintable(QStringLiteral("%1: %2").arg(name, diff)));

            const QString treeErr = schema::checkTree(parsed, input);
            QVERIFY2(treeErr.isEmpty(), qPrintable(QStringLiteral("%1: %2").arg(name, treeErr)));
            ++checked;
        }
        QVERIFY2(checked >= 10, qPrintable(QStringLiteral("Only checked %1 examples").arg(checked)));
    }

    void recursiveTypeMetadataAndTypedMapsRoundTrip() {
        const QJsonObject rawNode{
            {"id", "n1"},
            {"type", "nodetool.code.Code"},
            {"ui_properties", QJsonObject{
                {"position", QJsonObject{{"x", 120.5}, {"y", -40.0}}},
                {"width", 320.0},
                {"title", "Transform"},
                {"bypassed", false},
                {"exposed_inputs_labeled", QJsonArray{"prompt", "seed"}},
                {"custom_ui_flag", true}
            }},
            {"dynamic_inputs", QJsonObject{
                {"legacy_in", "str"},
                {"typed_in", QJsonObject{
                    {"type", QJsonObject{
                        {"type", "list"},
                        {"type_args", QJsonArray{
                            QJsonObject{{"type", "union"}, {"type_args", QJsonArray{
                                QJsonObject{{"type", "str"}},
                                QJsonObject{{"type", "int"}}
                            }}}
                        }}
                    }},
                    {"required", true}
                }}
            }},
            {"dynamic_outputs", QJsonObject{
                {"items", QJsonObject{
                    {"type", "list"},
                    {"type_args", QJsonArray{QJsonObject{{"type", "image"}}}}
                }}
            }},
            {"dynamic_output_correlation", QJsonObject{
                {"items", QJsonObject{{"kind", "forward"}, {"source", "typed_in"}}}
            }},
            {"future_unknown_key", 42}
        };

        const auto node = schema::GraphNode::fromJson(rawNode);
        QCOMPARE(node.id, QStringLiteral("n1"));
        QVERIFY(node.ui_properties.has_value());
        QVERIFY(node.ui_properties->value.has_value());
        const auto& ui = node.ui_properties->value->get();
        QVERIFY(ui.position.has_value());
        QCOMPARE(ui.position->get().x, 120.5);
        QCOMPARE(ui.position->get().y, -40.0);
        QCOMPARE(ui.titleOr(), QStringLiteral("Transform"));
        QCOMPARE(ui.extras.value(QStringLiteral("custom_ui_flag")).toBool(), true);
        // The web editor writes a list of input names, never a boolean.
        QVERIFY(ui.exposed_inputs_labeled.has_value());
        QVERIFY(ui.exposed_inputs_labeled->value.has_value());
        QCOMPARE(*ui.exposed_inputs_labeled->value, (std::vector<QString>{QStringLiteral("prompt"), QStringLiteral("seed")}));
        QVERIFY(!ui.extras.contains(QStringLiteral("exposed_inputs_labeled")));

        // Cold part holds dynamic maps and supports copy-on-write edits.
        QVERIFY(node.dynamic_inputs().has_value());
        QCOMPARE(node.dynamic_inputs()->size(), std::size_t{2});
        QVERIFY(std::holds_alternative<QString>(node.dynamic_inputs()->at(QStringLiteral("legacy_in"))));
        QVERIFY(std::holds_alternative<schema::DynamicSlotMetadata>(
            node.dynamic_inputs()->at(QStringLiteral("typed_in"))));

        QVERIFY(node.dynamic_outputs().has_value());
        const auto& outMeta = node.dynamic_outputs()->at(QStringLiteral("items"));
        QCOMPARE(outMeta.type, QStringLiteral("list"));
        QVERIFY(outMeta.type_args.has_value());
        QCOMPARE(outMeta.type_args->size(), std::size_t{1});
        QCOMPARE((*outMeta.type_args->at(0)).type, QStringLiteral("image"));

        // Value equality through Indirect<PropertyTypeMetadata>.
        const auto nodeCopy = schema::GraphNode::fromJson(rawNode);
        QCOMPARE(node, nodeCopy);

        const QJsonObject roundTripped = node.toJson();
        QVERIFY2(roundTripped == rawNode, qPrintable(describeJsonDiff(roundTripped, rawNode)));
        QCOMPARE(schema::checkTree(node, rawNode), QString());
    }

    void nodeMetadataAndRuntimeMessagesRoundTrip() {
        const QJsonObject rawMeta{
            {"node_type", "nodetool.image.Resize"},
            {"title", "Resize"},
            {"description", "Resize an image"},
            {"namespace", "nodetool.image"},
            {"effect", "pure"},
            {"cache_ttl", "forever"},
            {"properties", QJsonArray{
                QJsonObject{
                    {"name", "width"},
                    {"type", QJsonObject{{"type", "int"}, {"optional", false}}},
                    {"default", 512},
                    {"min", 1},
                    {"max", 4096},
                    {"required", true}
                }
            }},
            {"outputs", QJsonArray{
                QJsonObject{
                    {"name", "output"},
                    {"type", QJsonObject{{"type", "image"}}},
                    {"stream", false}
                }
            }}
        };
        const auto meta = schema::NodeMetadata::fromJson(rawMeta);
        QCOMPARE(meta.node_type, QStringLiteral("nodetool.image.Resize"));
        QCOMPARE(meta.effect, std::optional<schema::NodeEffect>(schema::NodeEffect::Pure));
        QCOMPARE(meta.toJson(), rawMeta);
        QCOMPARE(schema::checkTree(meta, rawMeta), QString());

        const QJsonObject rawChunk{
            {"type", "chunk"},
            {"node_id", "osc1"},
            {"content_type", "audio"},
            {"content", "AAAA"},
            {"content_metadata", QJsonObject{
                {"sample_rate", 48000},
                {"channels", 2},
                {"encoding", "f32le"}
            }},
            {"done", false}
        };
        const auto chunk = schema::WireChunk::fromJson(rawChunk);
        QCOMPARE(chunk.content, QStringLiteral("AAAA"));
        QVERIFY(chunk.content_metadata.has_value());
        QCOMPARE(chunk.content_metadata->get().sample_rateOr(), 48000.0);
        QCOMPARE(chunk.content_metadata->get().channelsOr(), 2.0);
        QCOMPARE(chunk.content_metadata->get().encodingOr(), QStringLiteral("f32le"));
        QCOMPARE(chunk.toJson(), rawChunk);
        QCOMPARE(schema::checkTree(chunk, rawChunk), QString());

        const QJsonObject rawNodeUpdate{
            {"type", "node_update"},
            {"node_id", "n1"},
            {"node_name", "Resize"},
            {"node_type", "nodetool.image.Resize"},
            {"status", "completed"},
            {"job_id", "j1"},
            {"result", QJsonObject{{"output", QJsonObject{{"type", "image"}, {"uri", "asset://abc"}}}}}
        };
        const auto update = schema::NodeUpdate::fromJson(rawNodeUpdate);
        QCOMPARE(update.status, QStringLiteral("completed"));
        QCOMPARE(update.toJson(), rawNodeUpdate);
        QCOMPARE(schema::checkTree(update, rawNodeUpdate), QString());
    }
};

QTEST_GUILESS_MAIN(NodeEditorSchemaTests)
#include "NodeEditorSchemaTests.moc"
