#include "properties/PropertyFields.h"
#include <QtTest>

using namespace nodetool::node_editor;

namespace {

QVariantMap findField(const QVariantList &rows, const QString &name) {
    for (const auto &entry : rows) {
        const auto row = entry.toMap();
        if (row.value(QStringLiteral("name")).toString() == name) {
            return row;
        }
    }
    return {};
}

}  // namespace

class NumberInputTest : public QObject {
    Q_OBJECT

private slots:
    // Match web useInputMinMax.ts & NumberProperty.tsx: IntegerInput and FloatInput
    // "value" inherits min/max bounds from node.data, and min/max properties hide slider.
    void inputNodeDynamicMinMaxAndShowSlider() {
        const QJsonArray props{
            QJsonObject{{"name", "value"}, {"type", QJsonObject{{"type", "int"}}}, {"default", 5}},
            QJsonObject{{"name", "min"}, {"type", QJsonObject{{"type", "int"}}}, {"default", 0}},
            QJsonObject{{"name", "max"}, {"type", QJsonObject{{"type", "int"}}}, {"default", 100}},
        };
        const QJsonObject metadata{{"node_type", "nodetool.input.IntegerInput"}, {"properties", props}};
        const QJsonObject node{
            {"id", "int-1"},
            {"type", "nodetool.input.IntegerInput"},
            {"data", QJsonObject{{"value", 25}, {"min", 10}, {"max", 50}}},
        };

        const auto rows = propertyFields(node, metadata, {});
        const auto valueRow = findField(rows, QStringLiteral("value"));
        QCOMPARE(valueRow.value(QStringLiteral("kind")).toString(), QStringLiteral("integer"));
        QCOMPARE(valueRow.value(QStringLiteral("min")).toDouble(), 10.0);
        QCOMPARE(valueRow.value(QStringLiteral("max")).toDouble(), 50.0);
        QCOMPARE(valueRow.value(QStringLiteral("showSlider")).toBool(), true);

        const auto minRow = findField(rows, QStringLiteral("min"));
        const auto maxRow = findField(rows, QStringLiteral("max"));
        QCOMPARE(minRow.value(QStringLiteral("showSlider")).toBool(), false);
        QCOMPARE(maxRow.value(QStringLiteral("showSlider")).toBool(), false);
    }

    void floatInputInheritsDataBoundsAndFallsBackToMetadata() {
        const QJsonArray props{
            QJsonObject{{"name", "value"}, {"type", QJsonObject{{"type", "float"}}}, {"min", -1.0}, {"max", 1.0}, {"default", 0.0}},
            QJsonObject{{"name", "min"}, {"type", QJsonObject{{"type", "float"}}}, {"default", 0.0}},
            QJsonObject{{"name", "max"}, {"type", QJsonObject{{"type", "float"}}}, {"default", 10.0}},
        };
        const QJsonObject metadata{{"node_type", "nodetool.input.FloatInput"}, {"properties", props}};
        // Only data.max is set; min falls back to metadata min (-1.0).
        const QJsonObject node{
            {"id", "float-1"},
            {"type", "nodetool.input.FloatInput"},
            {"data", QJsonObject{{"value", 0.5}, {"max", 5.0}}},
        };

        const auto rows = propertyFields(node, metadata, {});
        const auto valueRow = findField(rows, QStringLiteral("value"));
        QCOMPARE(valueRow.value(QStringLiteral("kind")).toString(), QStringLiteral("number"));
        QCOMPARE(valueRow.value(QStringLiteral("min")).toDouble(), -1.0);
        QCOMPARE(valueRow.value(QStringLiteral("max")).toDouble(), 5.0);
        QCOMPARE(valueRow.value(QStringLiteral("showSlider")).toBool(), true);
        QCOMPARE(findField(rows, QStringLiteral("min")).value(QStringLiteral("showSlider")).toBool(), false);
        QCOMPARE(findField(rows, QStringLiteral("max")).value(QStringLiteral("showSlider")).toBool(), false);
    }

    void regularNodePreservesDeclaredBoundsStepAndShowSlider() {
        const QJsonArray props{
            QJsonObject{{"name", "steps"}, {"type", QJsonObject{{"type", "int"}}}, {"min", 1}, {"max", 100}, {"step", 2}},
            QJsonObject{{"name", "cfg"}, {"type", QJsonObject{{"type", "float"}}}, {"json_schema_extra", QJsonObject{{"step", 0.05}}}},
            QJsonObject{{"name", "limit"}, {"type", QJsonObject{{"type", "int"}}}, {"step", -5}},
            QJsonObject{{"name", "min"}, {"type", QJsonObject{{"type", "float"}}}, {"min", 0.0}, {"max", 1.0}},
        };
        const QJsonObject metadata{{"node_type", "nodetool.image.Generate"}, {"properties", props}};
        const QJsonObject node{
            {"id", "gen-1"},
            {"type", "nodetool.image.Generate"},
            {"data", QJsonObject{{"limit", -1}}},
        };

        const auto rows = propertyFields(node, metadata, {});
        const auto stepsRow = findField(rows, QStringLiteral("steps"));
        QCOMPARE(stepsRow.value(QStringLiteral("step")).toDouble(), 2.0);
        QCOMPARE(stepsRow.value(QStringLiteral("min")).toDouble(), 1.0);
        QCOMPARE(stepsRow.value(QStringLiteral("max")).toDouble(), 100.0);
        QCOMPARE(stepsRow.value(QStringLiteral("showSlider")).toBool(), true);

        const auto cfgRow = findField(rows, QStringLiteral("cfg"));
        QCOMPARE(cfgRow.value(QStringLiteral("step")).toDouble(), 0.05);
        QVERIFY(!cfgRow.value(QStringLiteral("min")).isValid());
        QVERIFY(!cfgRow.value(QStringLiteral("max")).isValid());
        QCOMPARE(cfgRow.value(QStringLiteral("showSlider")).toBool(), true);

        // Non-positive declared step falls back to default (1.0 for integer).
        // Undeclared bounds stay invalid so sentinel -1 values remain allowed.
        const auto limitRow = findField(rows, QStringLiteral("limit"));
        QCOMPARE(limitRow.value(QStringLiteral("step")).toDouble(), 1.0);
        QVERIFY(!limitRow.value(QStringLiteral("min")).isValid());
        QVERIFY(!limitRow.value(QStringLiteral("max")).isValid());

        // Non-input node's "min" property still shows slider when bounded.
        const auto minRow = findField(rows, QStringLiteral("min"));
        QCOMPARE(minRow.value(QStringLiteral("showSlider")).toBool(), true);
    }
};

QTEST_GUILESS_MAIN(NumberInputTest)
#include "NumberInputTest.moc"
