#include "OrderedJson.h"
#include "DocumentJson.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QtTest>

#include <cstdint>
#include <limits>

using namespace nt::qtjson;
using nodetool::document_cores::savejson::Ordered;

class TestOrderedJson final : public QObject {
    Q_OBJECT
private slots:
    void preservesScalarsNullEmptyContainersAndInt64() {
        Ordered doc = Ordered::object();
        doc["nullVal"] = nullptr;
        doc["boolVal"] = true;
        doc["emptyArr"] = Ordered::array();
        doc["emptyObj"] = Ordered::object();
        doc["str"] = "hello";
        doc["pow53Plus1"] = static_cast<std::int64_t>(9007199254740993LL);
        doc["i64Max"] = std::numeric_limits<std::int64_t>::max();
        doc["i64Min"] = std::numeric_limits<std::int64_t>::min();
        doc["u64WithinInt64"] = static_cast<std::uint64_t>(9007199254740993ULL);
        doc["flt"] = 3.25;

        const auto qres = toQJson(doc);
        QVERIFY2(qres.ok(), qPrintable(qres.error));
        const QJsonObject obj = qres.value.toObject();
        QVERIFY(obj.value(QStringLiteral("nullVal")).isNull());
        QCOMPARE(obj.value(QStringLiteral("boolVal")).toBool(), true);
        QVERIFY(obj.value(QStringLiteral("emptyArr")).isArray());
        QVERIFY(obj.value(QStringLiteral("emptyArr")).toArray().isEmpty());
        QVERIFY(obj.value(QStringLiteral("emptyObj")).isObject());
        QVERIFY(obj.value(QStringLiteral("emptyObj")).toObject().isEmpty());
        QCOMPARE(obj.value(QStringLiteral("str")).toString(), QStringLiteral("hello"));
        QCOMPARE(obj.value(QStringLiteral("pow53Plus1")).toInteger(), qint64(9007199254740993LL));
        QCOMPARE(obj.value(QStringLiteral("i64Max")).toInteger(), std::numeric_limits<qint64>::max());
        QCOMPARE(obj.value(QStringLiteral("i64Min")).toInteger(), std::numeric_limits<qint64>::min());
        QCOMPARE(obj.value(QStringLiteral("u64WithinInt64")).toInteger(), qint64(9007199254740993LL));
        QCOMPARE(obj.value(QStringLiteral("flt")).toDouble(), 3.25);

        const auto back = toOrdered(qres.value);
        QVERIFY2(back.ok(), qPrintable(back.error));
        QCOMPARE(back.value["pow53Plus1"].get<std::int64_t>(), 9007199254740993LL);
        QCOMPARE(back.value["i64Max"].get<std::int64_t>(), std::numeric_limits<std::int64_t>::max());
        QCOMPARE(back.value["i64Min"].get<std::int64_t>(), std::numeric_limits<std::int64_t>::min());
    }

    void retainsWriterOrderAndExactNumbersAcrossEdits() {
        const auto source = QByteArrayLiteral(R"({"document":{"z":1e-7,"shots":[{"id":"a"},{"seed":9007199254740993,"id":"b","a":true}],"a":2}})");
        const auto document = jsonAt(source, {"document"});
        auto projection = parseJsonValue(document).value.toObject();
        auto shots = projection.value("shots").toArray();
        shots.removeFirst();
        projection.insert("shots", shots);
        projection.insert("a", 3);
        const auto edited = exactJson(projection, document);
        QCOMPARE(edited, QByteArrayLiteral(R"({"z":1e-7,"shots":[{"seed":9007199254740993,"id":"b","a":true}],"a":3})"));
        const auto wire = withDocument({{"id", "board"}, {"document", QJsonObject{}}}, edited);
        QCOMPARE(jsonAt(wire, {"document"}), edited);
        QCOMPARE(jsonAt(wire, {"id"}), QByteArrayLiteral(R"("board")"));
        QVERIFY(exactJson(projection, "{").isEmpty());
        QVERIFY(withDocument({}, "[]").isEmpty());
        QVERIFY(jsonAt(source, {"missing"}).isEmpty());
    }

    void preservesAnUnrepresentableFileExtensionInItsOriginalRow() {
        const auto bytes = QByteArrayLiteral(R"({"seed":18446744073709551615,"name":"old"})");
        QJsonValue checked;
        QVERIFY(jsonAt(bytes, {}, &checked).isEmpty());
        const QJsonObject projection{{"seed", static_cast<double>(std::numeric_limits<std::uint64_t>::max())},
                                     {"name", "edited"}};
        QCOMPARE(exactJson(projection, bytes), QByteArrayLiteral(R"({"seed":18446744073709551615,"name":"edited"})"));
    }

    void preservesSeedThroughDoubleProjection() {
        const auto bytes = QByteArrayLiteral(R"({"seed":9007199254740993,"negative":-9007199254740993})");
        const auto source = parseJsonValue(bytes).value.toObject();
        QJsonObject view{{"seed", source.value("seed").toDouble()},
                         {"negative", source.value("negative").toDouble()}};
        QCOMPARE(exactJson(view, bytes), bytes);
        view["seed"] = qint64{9007199254740995LL};
        view["negative"] = -10;
        QCOMPARE(exactJson(view, bytes), QByteArrayLiteral(R"({"seed":9007199254740995,"negative":-10})"));
    }

    void matchesRowsByIdAfterLargeReorder() {
        QJsonArray reversed;
        Ordered original = Ordered::array();
        for (int i = 0; i < 10000; ++i) {
            original.push_back(Ordered{{"z", i}, {"id", std::to_string(i)}});
            reversed.append(QJsonObject{{"id", QString::number(9999 - i)}, {"z", 9999 - i}});
        }
        const auto encoded = exactJson(reversed, QByteArray::fromStdString(original.dump()));
        QVERIFY(encoded.startsWith(R"([{"z":9999,"id":"9999"},)"));
        QVERIFY(encoded.endsWith(R"({"z":0,"id":"0"}])"));
    }

    void rejectsUnrepresentableValues() {
        Ordered overU64 = std::numeric_limits<std::uint64_t>::max();
        const auto u64Res = toQJson(overU64);
        QVERIFY(!u64Res.ok());

        Ordered nanVal = std::numeric_limits<double>::quiet_NaN();
        QVERIFY(!toQJson(nanVal).ok());

        Ordered infVal = std::numeric_limits<double>::infinity();
        QVERIFY(!toQJson(infVal).ok());

        QVERIFY(!toOrdered(QJsonValue::Undefined).ok());
        QVERIFY(!toOrdered(QJsonValue(std::numeric_limits<double>::quiet_NaN())).ok());
        QVERIFY(!toOrdered(QJsonValue(std::numeric_limits<double>::infinity())).ok());
    }

    void parsesAndSerializesScalarsIndependently() {
        QCOMPARE(serializeJsonValue(1e-7), QByteArrayLiteral("1e-7"));
        const auto nullParsed = parseJsonValue("null");
        QVERIFY(nullParsed.ok() && nullParsed.value.isNull());
        QCOMPARE(serializeJsonValue(nullParsed.value), QByteArrayLiteral("null"));

        const auto numParsed = parseJsonValue("9007199254740993");
        QVERIFY(numParsed.ok());
        QCOMPARE(numParsed.value.toInteger(), qint64(9007199254740993LL));

        const auto boolParsed = parseJsonValue("false");
        QVERIFY(boolParsed.ok() && boolParsed.value.isBool() && !boolParsed.value.toBool());
        QCOMPARE(serializeJsonValue(boolParsed.value), QByteArrayLiteral("false"));

        const auto strParsed = parseJsonValue("\"abc\"");
        QVERIFY(strParsed.ok() && strParsed.value.toString() == QStringLiteral("abc"));
        QCOMPARE(serializeJsonValue(strParsed.value), QByteArrayLiteral("\"abc\""));

        QVERIFY(serializeJsonValue(QJsonValue::Undefined).isEmpty());
        QVERIFY(!parseJsonValue("").ok());
        QVERIFY(!parseJsonValue("1 2").ok());
        QVERIFY(!parseJsonValue("18446744073709551615").ok());
        // F4: reject integer tokens overflowing uint64/int64 and exponent overflow
        // instead of silently rounding them to floating-point doubles.
        QVERIFY(!parseJsonValue("18446744073709551616").ok());
        QVERIFY(!parseJsonValue("18446744073709551617").ok());
        QVERIFY(!parseJsonValue("-9223372036854775809").ok());
        QVERIFY(!parseJsonValue("{\"seed\":18446744073709551617}").ok());
        QVERIFY(!parseJsonValue("1e400").ok());
        QVERIFY(!parseJsonValue("-1e400").ok());
    }
};

QTEST_GUILESS_MAIN(TestOrderedJson)
#include "tst_orderedjson.moc"
