#include "model/generated/TimelineSchema.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonValue>
#include <QTest>

namespace {

QString describeJsonDiff(const QJsonValue& actual, const QJsonValue& expected, const QString& path = QStringLiteral("$")) {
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
            const QString sub = describeJsonDiff(aObj.value(it.key()), it.value(), path + QLatin1Char('.') + it.key());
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
            const QString sub = describeJsonDiff(
                aArr.at(i),
                eArr.at(i),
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
        if (errorOut) *errorOut = QStringLiteral("Failed to open %1: %2").arg(filePath, file.errorString());
        return {};
    }
    QJsonParseError err{};
    const QJsonDocument doc = QJsonDocument::fromJson(file.readAll(), &err);
    if (err.error != QJsonParseError::NoError || !doc.isObject()) {
        if (errorOut) *errorOut = QStringLiteral("Invalid JSON object in %1: %2").arg(filePath, err.errorString());
        return {};
    }
    return doc.object();
}

}  // namespace

class TestTimelineCodegen : public QObject {
    Q_OBJECT

private slots:
    void roundTripsAllNativeFixtures() {
        const QDir dir(QStringLiteral(NT_FIXTURES_DIR));
        const QStringList files = dir.entryList({QStringLiteral("*.json")}, QDir::Files, QDir::Name);
        QVERIFY2(!files.isEmpty(), "Expected native timeline fixtures in NT_FIXTURES_DIR");

        int checked = 0;
        for (const QString& name : files) {
            const QString path = dir.filePath(name);
            QString err;
            const QJsonObject input = loadJsonObject(path, &err);
            QVERIFY2(err.isEmpty(), qPrintable(err));

            const nt::schema::TimelineDocument parsed = nt::schema::TimelineDocument::fromJson(input);
            const QJsonObject output = parsed.toJson();
            const QString diff = describeJsonDiff(output, input);
            QVERIFY2(output == input, qPrintable(QStringLiteral("%1: %2").arg(name, diff)));
            ++checked;
        }
        QVERIFY2(checked >= 30, qPrintable(QStringLiteral("Only checked %1 fixtures").arg(checked)));
    }

    void roundTripsEffectsFixtures() {
        const QDir dir(QStringLiteral(NT_EFFECTS_FIXTURES_DIR));
        if (!dir.exists()) {
            QSKIP("Effects fixtures directory not present");
        }
        const QStringList files = dir.entryList({QStringLiteral("*.json")}, QDir::Files, QDir::Name);
        int checked = 0;
        for (const QString& name : files) {
            const QString path = dir.filePath(name);
            QString err;
            const QJsonObject input = loadJsonObject(path, &err);
            QVERIFY2(err.isEmpty(), qPrintable(err));
            if (!input.contains(QStringLiteral("tracks")) || !input.contains(QStringLiteral("clips"))) {
                continue;
            }

            const nt::schema::TimelineDocument parsed = nt::schema::TimelineDocument::fromJson(input);
            const QJsonObject output = parsed.toJson();
            const QString diff = describeJsonDiff(output, input);
            QVERIFY2(output == input, qPrintable(QStringLiteral("%1: %2").arg(name, diff)));
            ++checked;
        }
        QVERIFY2(checked > 0, "Expected at least one timeline fixture in effects fixtures");
    }

    void roundTripsScratchpadRealDocumentIfProvided() {
        const QByteArray envPath = qgetenv("NT_CODEGEN_REAL_DOC");
        if (envPath.isEmpty()) {
            QSKIP("Set NT_CODEGEN_REAL_DOC to a scratchpad copy of a real timeline document to run this check");
        }
        const QString path = QString::fromUtf8(envPath);
        QVERIFY2(QFileInfo::exists(path), qPrintable(QStringLiteral("File does not exist: %1").arg(path)));

        QString err;
        const QJsonObject input = loadJsonObject(path, &err);
        QVERIFY2(err.isEmpty(), qPrintable(err));

        const nt::schema::TimelineDocument parsed = nt::schema::TimelineDocument::fromJson(input);
        QVERIFY(parsed.tracks && !parsed.tracks->empty());
        QVERIFY(parsed.clips != nullptr);

        const QJsonObject output = parsed.toJson();
        const QString diff = describeJsonDiff(output, input);
        QVERIFY2(output == input, qPrintable(QStringLiteral("real document diff: %1").arg(diff)));
    }

    void sharesLargeCollectionsAndPreservesExtras() {
        QString err;
        const QJsonObject input = loadJsonObject(QStringLiteral(NT_FIXTURES_DIR "/three-tracks.json"), &err);
        QVERIFY2(err.isEmpty(), qPrintable(err));

        QJsonObject withExtras = input;
        withExtras.insert(QStringLiteral("futureTopLevelFlag"), QJsonValue(true));

        const nt::schema::TimelineDocument doc = nt::schema::TimelineDocument::fromJson(withExtras);
        const nt::schema::TimelineDocument copy = doc;
        QVERIFY(doc.tracks != nullptr);
        QVERIFY(doc.clips != nullptr);
        QCOMPARE(doc.tracks.get(), copy.tracks.get());
        QCOMPARE(doc.clips.get(), copy.clips.get());
        QCOMPARE(doc.extras.value(QStringLiteral("futureTopLevelFlag")).toBool(), true);
        QCOMPARE(doc.toJson(), withExtras);
    }

    void trimsConfiguredStringFieldsAndPreservesNullVsOmitted() {
        QJsonObject versionObj;
        versionObj.insert(QStringLiteral("id"), QStringLiteral("v1"));
        versionObj.insert(QStringLiteral("sourceType"), QStringLiteral("generated"));
        versionObj.insert(QStringLiteral("candidateId"), QStringLiteral("  cand-42  "));
        versionObj.insert(QStringLiteral("createdAt"), QStringLiteral("2026-11-29T00:00:00Z"));

        const nt::schema::ClipVersion parsed = nt::schema::ClipVersion::fromJson(versionObj);
        QVERIFY(parsed.candidateId.has_value());
        QCOMPARE(*parsed.candidateId, QStringLiteral("cand-42"));

        // Nullable optional field: omitted vs explicit null vs string
        QJsonObject docOmitted;
        docOmitted.insert(QStringLiteral("id"), QStringLiteral("doc1"));
        const auto d1 = nt::schema::TimelineDocument::fromJson(docOmitted);
        QVERIFY(!d1.templateId.has_value());
        QVERIFY(!d1.toJson().contains(QStringLiteral("templateId")));

        QJsonObject docNull = docOmitted;
        docNull.insert(QStringLiteral("templateId"), QJsonValue(QJsonValue::Null));
        const auto d2 = nt::schema::TimelineDocument::fromJson(docNull);
        QVERIFY(d2.templateId.has_value());
        QVERIFY(!d2.templateId->value.has_value());
        QVERIFY(d2.toJson().contains(QStringLiteral("templateId")));
        QVERIFY(d2.toJson().value(QStringLiteral("templateId")).isNull());
    }
};

QTEST_APPLESS_MAIN(TestTimelineCodegen)
#include "tst_timeline_codegen.moc"
