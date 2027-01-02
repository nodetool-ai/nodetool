#include "model/DocumentJsonView.h"
#include "app/startup/DecodeDefault.h"
#include "app/startup/LocalDocumentSaver.h"
#include "app/startup/QmlGcStep.h"
#include "model/TimelineJson.h"
#include "HeapProbe.h"
#include <QDir>
#include <QFile>
#include <QJsonArray>
#include <QJsonObject>
#include <QTemporaryDir>
#include <QJsonDocument>
#include <QtTest>
#include <memory>

class TestStartupHooks : public QObject {
    Q_OBJECT
private slots:
    // The app splits each QML garbage collection into 2 ms steps and keeps a value the user set.
    void qmlGcStepLimitKeepsAUserValue() {
        qunsetenv("QV4_GC_TIMELIMIT");
        nt::app::limitQmlGcStep();
        QCOMPARE(qgetenv("QV4_GC_TIMELIMIT"), QByteArray("2"));
        qputenv("QV4_GC_TIMELIMIT", "7");
        nt::app::limitQmlGcStep();
        QCOMPARE(qgetenv("QV4_GC_TIMELIMIT"), QByteArray("7"));
        qunsetenv("QV4_GC_TIMELIMIT");
    }
    void a8WorkerKeepsNewestCommittedSnapshot() {
        QTemporaryDir dir;
        const auto path = dir.filePath("timeline.json");
        TimelineModel model;
        auto parsed = nt::parseTimeline(QJsonObject{{"fps", 30}, {"width", 100}, {"height", 100},
            {"tracks", QJsonArray{}}, {"clips", QJsonArray{}}});
        QVERIFY(parsed.timeline);
        model.setTimeline(*parsed.timeline);
        nt::app::LocalDocumentSaver saver(model, path, 0);
        QSignalSpy serializations(&saver, &nt::app::LocalDocumentSaver::serialized);
        model.addMarker(1, "first");
        // Dispatch the debounce, then commit while that immutable snapshot is
        // owned by the worker. Flush must wait and write the newer checkpoint.
        QCoreApplication::processEvents();
        model.addMarker(2, "second");
        const auto committed = model.documentObject();  // json-boundary: whole-document comparison
        model.replaceMarkers(QJsonArray{});
        QVERIFY(saver.flush());
        QFile file(path);
        QVERIFY(file.open(QIODevice::ReadOnly));
        QCOMPARE(QJsonDocument::fromJson(file.readAll()).object(), committed);
        QVERIFY(!serializations.isEmpty());
        for (const auto& event : serializations) { QVERIFY(!event[0].toBool()); }
    }
    void a8FailedWorkerSaveCanRetry() {
        QTemporaryDir dir;
        const auto path = dir.filePath("missing/timeline.json");
        TimelineModel model;
        nt::app::LocalDocumentSaver saver(model, path, 60000);
        model.addMarker(1, "retry");
        QVERIFY(!saver.flush());
        QVERIFY(!saver.lastError().isEmpty());
        QVERIFY(QDir(dir.path()).mkdir("missing"));
        QVERIFY(saver.flush());
        QVERIFY(saver.lastError().isEmpty());
        QFile file(path);
        QVERIFY(file.open(QIODevice::ReadOnly));
        QCOMPARE(QJsonDocument::fromJson(file.readAll()).object(), model.documentSnapshot()->toJson());
    }
    void localFileFollowsEdits() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const auto path = dir.filePath("timeline.json");
        const QByteArray initial = R"({"name":"local","fps":30,"width":100,"height":100,"tracks":[],"clips":[],"unknown":{"z":9007199254740993,"a":1e-7,"keep":true}})";
        { QFile file(path); QVERIFY(file.open(QIODevice::WriteOnly)); QCOMPARE(file.write(initial), initial.size()); }
        TimelineModel model;
        auto parsed = nt::loadTimelineFile(path);
        QVERIFY(parsed.timeline);
        model.setTimeline(*parsed.timeline);
        nt::app::LocalDocumentSaver saver(model, path, 1);
        QVERIFY(saver.flush());
        { QFile file(path); QVERIFY(file.open(QIODevice::ReadOnly)); QCOMPARE(file.readAll(), initial); }
        model.addMarker(12, "edit");
        QTRY_VERIFY_WITH_TIMEOUT(DocumentJsonView().document(nt::loadTimelineFile(path).timeline->root) == model.documentObject(), 2000);  // json-boundary: whole-document comparison
        auto saved = nt::loadTimelineFile(path);
        if (!saved.timeline) {
            QFAIL("Could not reload the saved timeline");
        }
        const QByteArray extension = R"("unknown":{"z":9007199254740993,"a":1e-7,"keep":true})";
        QVERIFY(model.documentJson().contains(extension));
        QVERIFY(saved.timeline->sourceJson.contains(extension));
        QVERIFY2(DocumentJsonView().document(saved.timeline->root) == model.documentObject(), "local file must contain the edited document");  // json-boundary: whole-document comparison
        model.undoStack()->undo();
        QVERIFY(saver.flush());
        QCOMPARE(DocumentJsonView().document(nt::loadTimelineFile(path).timeline->root), model.documentObject());  // json-boundary: whole-document comparison
        model.undoStack()->redo();
        QVERIFY(saver.flush());
        QCOMPARE(DocumentJsonView().document(nt::loadTimelineFile(path).timeline->root), model.documentObject());  // json-boundary: whole-document comparison
    }
    void settlementIsSavedAndPendingEditFlushesAtDestruction() {
        QTemporaryDir dir;
        const auto path = dir.filePath("timeline.json");
        const QByteArray initial = R"({"name":"local","fps":30,"width":100,"height":100,"tracks":[{"id":"v","type":"video"}],"clips":[]})";
        { QFile file(path); QVERIFY(file.open(QIODevice::WriteOnly)); QCOMPARE(file.write(initial), initial.size()); }
        TimelineModel model;
        model.setTimeline(*nt::loadTimelineFile(path).timeline);
        {
            nt::app::LocalDocumentSaver saver(model, path, 10000);
            auto clip = QJsonObject{{"id","drop"},{"trackId","v"},{"mediaType","video"},{"startMs",0},{"durationMs",1000}};
            const auto token = model.commitEdit("drop", {}, QJsonArray{clip});
            QVERIFY(saver.flush());
            auto settled = model.documentObject();  // json-boundary: whole-document comparison
            settled.insert("name", "settled");
            QVERIFY(model.settleCommand(token, settled));
            QVERIFY(saver.flush());
            QCOMPARE(DocumentJsonView().document(nt::loadTimelineFile(path).timeline->root), settled);  // json-boundary: whole-document comparison
            model.addMarker(25, "pending at quit");
        }
        QCOMPARE(DocumentJsonView().document(nt::loadTimelineFile(path).timeline->root), model.documentObject());  // json-boundary: whole-document comparison
    }
    // A project folder holds `Timelines/<name>.timeline.json`: the sequence
    // settings beside `document`, with no name (the file name is the name).
    void projectTimelineFileKeepsItsEnvelope() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QVERIFY(QDir(dir.path()).mkpath("Timelines"));
        const auto path = dir.filePath("Timelines/Opening cut.timeline.json");
        const QJsonObject document{
            {"tracks", QJsonArray{QJsonObject{{"id", "v"}, {"name", "V1"}, {"type", "video"}}}},
            {"clips", QJsonArray{QJsonObject{{"id", "c"}, {"trackId", "v"}, {"mediaType", "shape"},
                                             {"startMs", 0}, {"durationMs", 1500}}}},
            {"markers", QJsonArray{}},
            {"unknown", QJsonObject{{"keep", true}}}};
        const QJsonObject envelope{{"format", "nodetool.timeline"}, {"version", 1}, {"id", "tl-file"},
                                   {"fps", 25}, {"width", 640}, {"height", 360}, {"duration_ms", 1500},
                                   {"document", document}};
        {
            QFile file(path);
            QVERIFY(file.open(QIODevice::WriteOnly));
            file.write(QJsonDocument(envelope).toJson());
        }
        auto parsed = nt::loadTimelineFile(path);
        QVERIFY2(parsed.timeline, qPrintable(parsed.error));
        QCOMPARE(parsed.timeline->tracks.size(), size_t(1));
        QCOMPARE(parsed.timeline->clips.size(), size_t(1));
        QCOMPARE(parsed.timeline->fps, 25.0);
        QCOMPARE(parsed.timeline->width, 640);
        QCOMPARE(parsed.timeline->durationMs, 1500.0);
        QCOMPARE(QString::fromStdString(parsed.timeline->id), QString("tl-file"));
        QCOMPARE(QString::fromStdString(parsed.timeline->name), QString("Opening cut"));
        TimelineModel model;
        model.setTimeline(*parsed.timeline);
        nt::app::LocalDocumentSaver saver(model, path, 1);
        model.addMarker(12, "edit");
        QVERIFY(saver.flush());
        QFile file(path);
        QVERIFY(file.open(QIODevice::ReadOnly));
        const auto saved = QJsonDocument::fromJson(file.readAll()).object();
        QCOMPARE(saved.value("format").toString(), QString("nodetool.timeline"));
        QCOMPARE(saved.value("version").toInt(), 1);
        QCOMPARE(saved.value("id").toString(), QString("tl-file"));
        QCOMPARE(saved.value("fps").toDouble(), 25.0);
        QCOMPARE(saved.value("width").toInt(), 640);
        QCOMPARE(saved.value("height").toInt(), 360);
        QVERIFY(saved.contains("duration_ms"));
        QVERIFY2(!saved.contains("name"), "the file name is the name");
        for (const char* key : {"tracks", "clips", "markers", "durationMs"}) {
            QVERIFY2(!saved.contains(key), key);
        }
        const auto savedDocument = saved.value("document").toObject();
        QCOMPARE(savedDocument.value("tracks"), document.value("tracks"));
        // Legacy clips gain required fields when loaded, before either saver
        // sees the document. Saving must preserve that normalized clip.
        auto normalizedClip = document.value("clips").toArray().first().toObject();
        normalizedClip.insert("sourceType", "imported");
        normalizedClip.insert("status", "generated");
        normalizedClip.insert("versions", QJsonArray{});
        QCOMPARE(savedDocument.value("clips"), QJsonValue(QJsonArray{normalizedClip}));
        QCOMPARE(savedDocument.value("unknown"), document.value("unknown"));
        QCOMPARE(savedDocument.value("markers").toArray().size(), 1);
        for (const char* key : {"id", "name", "fps", "width", "height", "durationMs"}) {
            QVERIFY2(!savedDocument.contains(key), key);
        }
        // The saved file opens to the edited document.
        const auto reopened = nt::loadTimelineFile(path);
        QVERIFY(reopened.timeline);
        QCOMPARE(DocumentJsonView().document(reopened.timeline->root), model.documentObject());  // json-boundary: whole-document comparison
    }
    // The saver keeps the envelope of a timeline file, not its `document`:
    // every save writes the current document in its place.
    void timelineFileSaverKeepsNoDocument() {
        if (!nt::test::heapProbeAvailable()) {
            QSKIP("Heap probe unavailable under sanitizer");
        }
        QTemporaryDir dir;
        const auto path = dir.filePath("large.timeline.json");
        constexpr qsizetype kPayload = 32 * 1024 * 1024;
        {
            const QJsonObject envelope{{"format", "nodetool.timeline"}, {"version", 1}, {"id", "tl-large"},
                                       {"fps", 30}, {"width", 100}, {"height", 100},
                                       {"document", QJsonObject{{"tracks", QJsonArray{}}, {"clips", QJsonArray{}},
                                                                {"pluginState", QString(kPayload, QLatin1Char('s'))}}}};
            QFile file(path);
            QVERIFY(file.open(QIODevice::WriteOnly));
            QVERIFY(file.write(QJsonDocument(envelope).toJson(QJsonDocument::Compact)) > kPayload);
        }
        TimelineModel model;
        const std::size_t before = nt::test::heapBytesInUse();
        auto saver = std::make_unique<nt::app::LocalDocumentSaver>(model, path, 60000);
        const std::size_t after = nt::test::heapBytesInUse();
        const qint64 kept = qint64(after) - qint64(before);
        QVERIFY2(kept < kPayload / 4, qPrintable(QStringLiteral("the saver keeps %1 bytes").arg(kept)));
    }
    void unknownTimelineFileVersionDoesNotOpen() {
        QTemporaryDir dir;
        const auto path = dir.filePath("later.timeline.json");
        {
            QFile file(path);
            QVERIFY(file.open(QIODevice::WriteOnly));
            file.write(R"({"format":"nodetool.timeline","version":2,"id":"x","fps":30,"width":100,"height":100,"document":{"tracks":[],"clips":[],"markers":[]}})");
        }
        const auto parsed = nt::loadTimelineFile(path);
        QVERIFY(!parsed.timeline);
        QVERIFY2(parsed.error.contains("version 2"), qPrintable(parsed.error));
    }
    void failedLocalSaveDoesNotReportSuccessfulExit() {
        QTemporaryDir dir;
        TimelineModel model;
        nt::app::LocalDocumentSaver saver(model, dir.filePath("missing/timeline.json"));
        model.addMarker(0, "unsaved");
        QSignalSpy failures(&saver, &nt::app::LocalDocumentSaver::saveFailed);
        QCOMPARE(nt::app::exitCodeAfterLocalSave(&saver, 0), 4);
        QVERIFY(!failures.isEmpty());
        QCOMPARE(nt::app::exitCodeAfterLocalSave(nullptr, 7), 7);
    }
    void cleanup() { nt::app::clearDecodeModeProvider(); }
    void decodePrecedence() {
        QCOMPARE(nt::app::resolveDecodeMode(), QStringLiteral("sw"));
        nt::app::registerDecodeModeProvider(QStringLiteral("Preferences"), [] { return QStringLiteral("auto"); });
        QCOMPARE(nt::app::resolveDecodeMode(QStringLiteral("sw")), QStringLiteral("sw"));
        QCOMPARE(nt::app::resolveDecodeMode(QStringLiteral("sw"), QStringLiteral("hw")), QStringLiteral("hw"));
        QCOMPARE(nt::app::resolveDecodeMode(), QStringLiteral("auto"));
    }
    void helpNamesProvider() {
        nt::app::registerDecodeModeProvider(QStringLiteral("Preferences"), [] { return QStringLiteral("auto"); });
        QVERIFY2(nt::app::decodeModeHelp().contains("Preferences"), "decode help must name the registered provider");
    }
};
QTEST_GUILESS_MAIN(TestStartupHooks)
#include "tst_startuphooks.moc"
