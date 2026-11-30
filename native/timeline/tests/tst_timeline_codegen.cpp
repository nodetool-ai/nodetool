#include "model/generated/TimelineSchema.h"
#include "model/generated/TimelineGetterCheck.h"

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

    // Every typed `<name>Or` getter equals the old `raw.value(key).toX(fallback)`
    // for two fallbacks, over the document, its tracks and its clips. `json(key)`
    // reads only a key that the schema does not name.
    void typedGettersMatchTheOldRead() {
        const QDir dir(QStringLiteral(NT_FIXTURES_DIR));
        int checked = 0;
        const auto check = [&checked](const auto& node, const QJsonObject& source, const QString& where) {
            const QString failed = nt::schema::checkGetters(node, source);
            if (!failed.isEmpty()) {
                QTest::qFail(qPrintable(where + QStringLiteral(" ") + failed), __FILE__, __LINE__);
                return false;
            }
            for (const QString& key : source.keys()) {
                const QJsonValue extra = node.json(key);
                if (!extra.isUndefined() && extra != source.value(key)) {
                    QTest::qFail(qPrintable(where + QStringLiteral(" json ") + key), __FILE__, __LINE__);
                    return false;
                }
            }
            ++checked;
            return true;
        };
        for (const QString& name : dir.entryList({QStringLiteral("*.json")}, QDir::Files, QDir::Name)) {
            QString err;
            const QJsonObject input = loadJsonObject(dir.filePath(name), &err);
            QVERIFY2(err.isEmpty(), qPrintable(err));
            const auto doc = nt::schema::Document::fromJson(input);
            if (!check(doc, input, name)) { return; }
            const QJsonArray tracks = input.value(QStringLiteral("tracks")).toArray();
            const QJsonArray clips = input.value(QStringLiteral("clips")).toArray();
            QCOMPARE(int(doc.tracks.size()), int(tracks.size()));
            QCOMPARE(int(doc.clips.size()), int(clips.size()));
            for (qsizetype i = 0; i < tracks.size(); ++i) {
                if (!check(doc.tracks[std::size_t(i)].get(), tracks[i].toObject(), name)) { return; }
            }
            for (qsizetype i = 0; i < clips.size(); ++i) {
                if (!check(doc.clips[std::size_t(i)].get(), clips[i].toObject(), name)) { return; }
            }
        }
        QVERIFY2(checked > 100, qPrintable(QString::number(checked)));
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
        QVERIFY(!parsed.tracks.empty());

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
        QCOMPARE(doc.tracks.identity(), copy.tracks.identity());
        QCOMPARE(doc.clips.identity(), copy.clips.identity());
        if (!doc.tracks.empty()) {
            QCOMPARE(&doc.tracks[0].get(), &copy.tracks[0].get());
        }
        if (!doc.clips.empty()) {
            QCOMPARE(&doc.clips[0].get(), &copy.clips[0].get());
        }
        QCOMPARE(doc.extras.value(QStringLiteral("futureTopLevelFlag")).toBool(), true);
        QCOMPARE(doc.toJson(), withExtras);

        // Boxed blob setter preserves box address when content is equal (D18).
        nt::schema::JuceMidiInstrument inst;
        inst = inst.withState(QStringLiteral("AAAA"));
        const QString* addrBefore = &inst.state.get();
        const auto sameInst = inst.withState(QStringLiteral("AAAA"));
        QCOMPARE(&sameInst.state.get(), addrBefore);
        const auto diffInst = inst.withState(QStringLiteral("BBBB"));
        QVERIFY(&diffInst.state.get() != addrBefore);
    }

    void preservesNullVsOmitted() {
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

    void keepsFractionalValuesOfIntegerFields() {
        // A keyframed integer parameter samples between whole values.
        const auto fractional = nt::schema::ClipDenoiseEffect::fromJson({{"id", "e"}, {"type", "denoise"}, {"radius", 1.9}});
        QVERIFY(!fractional.radius.has_value());
        QCOMPARE(fractional.toJson().value(QStringLiteral("radius")).toDouble(), 1.9);
        const auto whole = nt::schema::ClipDenoiseEffect::fromJson({{"id", "e"}, {"type", "denoise"}, {"radius", 3}});
        QCOMPARE(whole.radiusOr(), int64_t(3));
    }
    void roundTripsRawWhitespaceInTrimmedFields() {
        // Fixture 1: ProductionGenerationSnapshotReferencesItem with leading/trailing whitespace
        // in Zod .trim() fields (descriptor, assetId, entityId, revision).
        {
            const QByteArray rawRef = QByteArrayLiteral(R"json({
                "kind": "character",
                "assetId": "  asset-1  ",
                "entityId": "\tentity-7\n",
                "descriptor": "  voice  ",
                "revision": " rev-2 "
            })json");
            QJsonParseError err{};
            const QJsonObject input = QJsonDocument::fromJson(rawRef, &err).object();
            QCOMPARE(err.error, QJsonParseError::NoError);

            const auto parsed = nt::schema::ProductionGenerationSnapshotReferencesItem::fromJson(input);
            QCOMPARE(parsed.assetId, QStringLiteral("  asset-1  "));
            QVERIFY(parsed.entityId.has_value());
            QCOMPARE(*parsed.entityId, QStringLiteral("\tentity-7\n"));
            QCOMPARE(parsed.descriptor, QStringLiteral("  voice  "));
            QVERIFY(parsed.revision.has_value());
            QCOMPARE(*parsed.revision, QStringLiteral(" rev-2 "));

            const QJsonObject output = parsed.toJson();
            const QString diff = describeJsonDiff(output, input);
            QVERIFY2(output == input, qPrintable(QStringLiteral("reference diff: %1").arg(diff)));
        }

        // Fixture 2: Full raw TimelineDocument with leading/trailing whitespace across
        // required, optional, and array-element Zod .trim() fields.
        {
            const QByteArray rawDoc = QByteArrayLiteral(R"json({
                "tracks": [],
                "markers": [],
                "clips": [
                    {
                        "id": "clip-1",
                        "trackId": "track-1",
                        "versions": [
                            {
                                "id": "v1",
                                "createdAt": "2026-11-29T00:00:00Z",
                                "jobId": "job-1",
                                "assetId": "asset-1",
                                "workflowUpdatedAt": "2026-11-29T00:00:00Z",
                                "dependencyHash": "hash-1",
                                "paramOverridesSnapshot": {},
                                "status": "success",
                                "candidateId": "  cand-42  ",
                                "batchId": "  batch-9  ",
                                "productionSnapshot": {
                                    "schemaVersion": 1,
                                    "batchId": "  batch-9  ",
                                    "requestId": " req-1 ",
                                    "candidateId": "  cand-42  ",
                                    "variationId": "\tvar-1\t",
                                    "variationIndex": 0,
                                    "destinationKind": "timeline_clip",
                                    "destinationId": "  clip-1  ",
                                    "operation": "initial_generation",
                                    "entityIds": ["  ent-a  ", " ent-b "],
                                    "referenceAssetIds": ["  ref-a  "],
                                    "references": [
                                        {
                                            "kind": "character",
                                            "assetId": "  ref-a  ",
                                            "descriptor": "  voice  "
                                        }
                                    ],
                                    "prompt": "  wide shot  ",
                                    "speech": {
                                        "text": "  hello world  ",
                                        "direction": "\twhisper\n"
                                    }
                                }
                            }
                        ]
                    }
                ]
            })json");
            QJsonParseError err{};
            const QJsonObject input = QJsonDocument::fromJson(rawDoc, &err).object();
            QCOMPARE(err.error, QJsonParseError::NoError);

            const auto parsed = nt::schema::TimelineDocument::fromJson(input);
            QCOMPARE(parsed.clips.size(), size_t(1));
            const auto& clip = parsed.clips[0].get();
            QCOMPARE(clip.versions.size(), size_t(1));
            const auto& version = clip.versions[0];
            QVERIFY(version.candidateId.has_value());
            QCOMPARE(*version.candidateId, QStringLiteral("  cand-42  "));
            QVERIFY(version.productionSnapshot.has_value());
            const auto& snap = version.productionSnapshot->get();
            QVERIFY(snap.references.has_value() && snap.references->size() == 1);
            QCOMPARE(snap.references->at(0).descriptor, QStringLiteral("  voice  "));
            QVERIFY(snap.entityIds.has_value() && snap.entityIds->size() == 2);
            QCOMPARE(snap.entityIds->at(0), QStringLiteral("  ent-a  "));

            const QJsonObject output = parsed.toJson();
            const QString diff = describeJsonDiff(output, input);
            QVERIFY2(output == input, qPrintable(QStringLiteral("document diff: %1").arg(diff)));
        }

        // Edit-time helper trims on demand without affecting decode.
        QCOMPARE(nt::schema::normalizeTrimmed(QStringLiteral("  voice  ")), QStringLiteral("voice"));
    }
};

QTEST_APPLESS_MAIN(TestTimelineCodegen)
#include "tst_timeline_codegen.moc"
