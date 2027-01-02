#include "model/generated/TimelineSchema.h"
#include "model/generated/TimelineGetterCheck.h"
#include "HeapProbe.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonValue>
#include <QTest>

#include <optional>

// An edit copies the inline part of a clip, a note and the root, and each undo
// step keeps that copy (D26). These ceilings hold the split; lower them when a
// field moves to the cold part, and raise one only with a measured reason.
static_assert(sizeof(nt::schema::TimelineClip) <= 464, "TimelineClip grew: move a seldom-written field to TimelineClipCold");
static_assert(sizeof(nt::schema::MidiNote) <= 88, "MidiNote grew: move a seldom-written field to MidiNoteCold");
static_assert(sizeof(nt::schema::Document) <= 144, "Document grew: move a seldom-written field to TimelineSequenceResponseCold");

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
    // for two fallbacks, on every struct of every fixture tree. `extras` holds
    // exactly the source keys that no typed field decoded, with their values.
    void typedGettersMatchTheOldRead() {
        const QDir dir(QStringLiteral(NT_FIXTURES_DIR));
        int checked = 0;
        for (const QString& name : dir.entryList({QStringLiteral("*.json")}, QDir::Files, QDir::Name)) {
            QString err;
            const QJsonObject input = loadJsonObject(dir.filePath(name), &err);
            QVERIFY2(err.isEmpty(), qPrintable(err));
            const auto doc = nt::schema::Document::fromJson(input);
            const QString failed = nt::schema::checkTree(doc, input);
            QVERIFY2(failed.isEmpty(), qPrintable(name + QStringLiteral(" ") + failed));
            ++checked;
        }
        QVERIFY2(checked >= 30, qPrintable(QString::number(checked)));
    }

    // The tree check finds a wrong getter, a schema key in `extras`, an
    // unknown key outside `extras`, and a nested struct that differs.
    void treeCheckRejectsBrokenNodes() {
        const QJsonObject clip{{"id", "c"}, {"trackId", "t"}, {"name", "n"}, {"startMs", 0}, {"durationMs", 10},
                               {"mediaType", "text"}, {"sourceType", "upload"}, {"status", "ready"}, {"locked", false},
                               {"versions", QJsonArray{}}, {"unknownKey", 7},
                               {"transform", QJsonObject{{"rotation", 5}, {"nestedUnknown", true}}}};
        const auto node = nt::schema::TimelineClip::fromJson(clip);
        QCOMPARE(nt::schema::checkTree(node, clip), QString());
        auto schemaKeyInExtras = node;
        schemaKeyInExtras.extras.insert(QStringLiteral("startMs"), 0);
        QVERIFY(!nt::schema::checkTree(schemaKeyInExtras, clip).isEmpty());
        auto unknownKeyLost = node;
        unknownKeyLost.extras.remove(QStringLiteral("unknownKey"));
        QVERIFY(!nt::schema::checkTree(unknownKeyLost, clip).isEmpty());
        auto wrongGetter = node;
        wrongGetter.startMs = 1;
        QVERIFY(!nt::schema::checkTree(wrongGetter, clip).isEmpty());
        auto nested = node;
        auto transform = nested.transform->get();
        transform.extras.remove(QStringLiteral("nestedUnknown"));
        nested.transform = nt::schema::Box<nt::schema::ClipTransform>(transform);
        QVERIFY(!nt::schema::checkTree(nested, clip).isEmpty());
    }

    // A setter replaces a malformed input value that `extras` held, so the
    // node no longer keeps it (generated setters drop the superseded key).
    void setterReleasesTheMalformedValue() {
        if (!nt::test::heapProbeAvailable()) {
            QSKIP("Heap probe unavailable under sanitizer");
        }
        constexpr qsizetype kPayload = 32 * 1024 * 1024;
        std::optional<nt::schema::TimelineClip> malformed =
            nt::schema::TimelineClip::fromJson({{"id", "c"}, {"startMs", QString(kPayload / 2, QLatin1Char('x'))}});
        QVERIFY(!malformed->has(nt::schema::TimelineClip::Field::StartMs));
        QVERIFY(malformed->extras.contains(QStringLiteral("startMs")));
        const auto moved = malformed->withStartMs(250);
        QVERIFY(moved.has(nt::schema::TimelineClip::Field::StartMs));
        QVERIFY(!moved.extras.contains(QStringLiteral("startMs")));
        QCOMPARE(moved.toJson().value(QStringLiteral("startMs")).toDouble(), 250.0);
        const std::size_t before = nt::test::heapBytesInUse();
        malformed.reset();
        const std::size_t after = nt::test::heapBytesInUse();
        QVERIFY2(before > after && before - after >= std::size_t(kPayload / 2),
                 qPrintable(QStringLiteral("released %1 bytes").arg(qint64(before) - qint64(after))));
    }

    // A clip copy shares the cold part. A write copies a shared part first and
    // writes an unshared part in place. A clip with no cold key allocates no
    // part, and it equals a clip whose part holds only defaults (D26).
    void coldPartIsSharedAndCopiedOnWrite() {
        using nt::schema::TimelineClip;
        using nt::schema::TimelineClipCold;
        TimelineClip clip = TimelineClip::fromJson({{"id", "c"}, {"startMs", 10}, {"prompt", "p"}});
        QCOMPARE(clip.prompt().value_or(QString()), QStringLiteral("p"));
        const TimelineClip copy = clip;
        QCOMPARE(&copy.cold(), &clip.cold());
        const TimelineClip moved = clip.withStartMs(20);
        QCOMPARE(&moved.cold(), &clip.cold());

        clip.editCold([&](auto& cold) { cold.prompt = QStringLiteral("q"); });
        QVERIFY(&copy.cold() != &clip.cold());
        QCOMPARE(copy.prompt().value_or(QString()), QStringLiteral("p"));
        QCOMPARE(clip.toJson().value(QStringLiteral("prompt")).toString(), QStringLiteral("q"));
        const TimelineClipCold* unshared = &clip.cold();
        clip.editCold([&](auto& cold) { cold.model = QStringLiteral("m"); });
        QCOMPARE(&clip.cold(), unshared);

        const TimelineClip plain = TimelineClip::fromJson({{"id", "c"}, {"startMs", 10}});
        QCOMPARE(&plain.cold(), &TimelineClipCold::empty());
        TimelineClip defaults = plain;
        defaults.editCold([&](auto& cold) { cold.prompt = std::nullopt; });
        QVERIFY(&defaults.cold() != &plain.cold());
        QVERIFY(defaults == plain);
        QCOMPARE(defaults.toJson(), plain.toJson());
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
            QCOMPARE(clip.versions().size(), size_t(1));
            const auto& version = clip.versions()[0];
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
