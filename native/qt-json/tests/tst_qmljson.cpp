#include "QmlJson.h"

#include <QDateTime>
#include <QJSEngine>
#include <QJsonArray>
#include <QJsonObject>
#include <QtTest>

#include <cstdint>
#include <limits>

using namespace nt::qtjson;

class TestQmlJson final : public QObject {
    Q_OBJECT
private slots:
    void unwrapsJsObjectsArraysNullsAndScalars() {
        QJSEngine engine;
        const QJSValue val = engine.evaluate(QStringLiteral(
            "({ n: null, emptyArr: [], emptyObj: {}, nested: [1, { ok: true, s: 'hi' }], skipped: undefined })"));
        QVERIFY(!val.isError());

        const auto jsonRes = qmlVariantToJson(QVariant::fromValue(val));
        QVERIFY2(jsonRes.ok(), qPrintable(jsonRes.error));
        const QJsonObject obj = jsonRes.value.toObject();
        QVERIFY(obj.contains(QStringLiteral("n")) && obj.value(QStringLiteral("n")).isNull());
        QVERIFY(obj.value(QStringLiteral("emptyArr")).isArray() && obj.value(QStringLiteral("emptyArr")).toArray().isEmpty());
        QVERIFY(obj.value(QStringLiteral("emptyObj")).isObject() && obj.value(QStringLiteral("emptyObj")).toObject().isEmpty());
        QVERIFY(!obj.contains(QStringLiteral("skipped")));
        QCOMPARE(obj.value(QStringLiteral("nested")).toArray().at(1).toObject().value(QStringLiteral("s")).toString(),
                 QStringLiteral("hi"));
    }

    void rejectsNonFiniteCyclesQObjectsAndOverflow() {
        QJSEngine engine;

        const QJSValue nanObj = engine.evaluate(QStringLiteral("({ a: [1, NaN] })"));
        QVERIFY(!qmlVariantToJson(QVariant::fromValue(nanObj)).ok());

        const QJSValue infObj = engine.evaluate(QStringLiteral("({ a: { b: 1e400 } })"));
        QVERIFY(!qmlVariantToJson(QVariant::fromValue(infObj)).ok());

        const QJSValue cyclic = engine.evaluate(QStringLiteral("(() => { const a = {}; a.self = a; return a; })()"));
        const auto cycRes = qmlVariantToJson(QVariant::fromValue(cyclic));
        QVERIFY(!cycRes.ok());
        QVERIFY(cycRes.error.contains(QStringLiteral("Cyclic")));

        const QJSValue cyclicArr = engine.evaluate(QStringLiteral("(() => { const a = []; a.push(a); return a; })()"));
        QVERIFY(!qmlVariantToJson(QVariant::fromValue(cyclicArr)).ok());

        QObject dummy;
        const QJSValue qobjJs = engine.newQObject(&dummy);
        QJSEngine::setObjectOwnership(&dummy, QJSEngine::CppOwnership);
        QVERIFY(!qmlVariantToJson(QVariant::fromValue(qobjJs)).ok());
        QVERIFY(!qmlVariantToJson(QVariant::fromValue(static_cast<QObject*>(&dummy))).ok());

        const QJSValue fn = engine.evaluate(QStringLiteral("(function() { return 1; })"));
        QVERIFY(!qmlVariantToJson(QVariant::fromValue(fn)).ok());

        const QVariant overU64 = QVariant::fromValue(std::numeric_limits<qulonglong>::max());
        QVERIFY(!qmlVariantToJson(overU64).ok());

        const QVariant undef;
        QVERIFY(!qmlVariantToJson(undef).ok());
    }

    void handlesSharedNonCyclicReferences() {
        QJSEngine engine;
        // Diamond DAG (same object referenced twice, NOT cyclic) must succeed!
        const QJSValue dag = engine.evaluate(QStringLiteral("(() => { const leaf = { x: 1 }; return { a: leaf, b: leaf }; })()"));
        const auto res = qmlVariantToJson(QVariant::fromValue(dag));
        QVERIFY2(res.ok(), qPrintable(res.error));
        QCOMPARE(res.value.toObject().value(QStringLiteral("a")).toObject().value(QStringLiteral("x")).toInt(), 1);
        QCOMPARE(res.value.toObject().value(QStringLiteral("b")).toObject().value(QStringLiteral("x")).toInt(), 1);
    }

    void rejectsDateTypedArraysAndExoticJsObjects() {
        QJSEngine engine;

        const QJSValue dateVal = engine.evaluate(QStringLiteral("({ created: new Date(0) })"));
        const auto dateRes = qmlVariantToJson(QVariant::fromValue(dateVal));
        QVERIFY(!dateRes.ok());
        QVERIFY2(dateRes.error.contains(QStringLiteral("Date")), qPrintable(dateRes.error));

        const QJSValue uint8Val = engine.evaluate(QStringLiteral("({ bytes: new Uint8Array([1, 2]) })"));
        const auto uint8Res = qmlVariantToJson(QVariant::fromValue(uint8Val));
        QVERIFY(!uint8Res.ok());
        QVERIFY2(uint8Res.error.contains(QStringLiteral("Uint8Array")), qPrintable(uint8Res.error));

        for (const char* expr : {
                 "new Date(0)",
                 "new Int32Array([1, 2])",
                 "new Float64Array([1.5])",
                 "new ArrayBuffer(4)",
                 "new DataView(new ArrayBuffer(4))",
                 "new Map([['a', 1]])",
                 "new Set([1, 2])",
                 "new RegExp('abc')",
                 "new Error('boom')",
                 "new Number(1)",
                 "new String('x')",
                 "new Boolean(true)",
             }) {
            const QJSValue v = engine.evaluate(QString::fromLatin1(expr));
            const auto r = qmlVariantToJson(QVariant::fromValue(v));
            QVERIFY2(!r.ok(), expr);
        }

        // QDateTime C++ QVariant is also rejected.
        const auto dtRes = qmlVariantToJson(QVariant::fromValue(QDateTime::fromSecsSinceEpoch(0)));
        QVERIFY(!dtRes.ok());

        // Plain object with own property named "constructor" and null-prototype objects remain valid.
        const QJSValue plainCtorProp = engine.evaluate(QStringLiteral("({ constructor: { name: 'Date' }, ok: true })"));
        const auto plainCtorRes = qmlVariantToJson(QVariant::fromValue(plainCtorProp));
        QVERIFY2(plainCtorRes.ok(), qPrintable(plainCtorRes.error));
        QCOMPARE(plainCtorRes.value.toObject().value(QStringLiteral("ok")).toBool(), true);

        const QJSValue nullProto = engine.evaluate(QStringLiteral("(() => { const o = Object.create(null); o.a = 7; return o; })()"));
        const auto nullProtoRes = qmlVariantToJson(QVariant::fromValue(nullProto));
        QVERIFY2(nullProtoRes.ok(), qPrintable(nullProtoRes.error));
        QCOMPARE(nullProtoRes.value.toObject().value(QStringLiteral("a")).toInt(), 7);
    }
};

QTEST_GUILESS_MAIN(TestQmlJson)
#include "tst_qmljson.moc"
