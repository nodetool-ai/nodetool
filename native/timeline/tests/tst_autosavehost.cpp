// AutosaveController saves through Host Documents on the fake backend: the
// lost-reply recovery walkthrough of the native Host design, section 7.4.

#include <QElapsedTimer>
#include <QJsonArray>
#include <QJsonDocument>
#include <QTemporaryDir>
#include <QUndoStack>
#include <QtTest>

// Included after <QtTest> (<QObject>) to verify N-4: DocumentServer::publish has no Qt `emit` macro collision.
#include <nodetool/core/detail/thread_role.h>
#include <nodetool/documents/fake.h>

#include "server/AutosaveController.h"

#include <algorithm>
#include <memory>

using namespace nt::server;
namespace host = nodetool;
namespace docs = nodetool::documents;

namespace {

class Bump : public QUndoCommand {
public:
    explicit Bump(int* value) : m_value(value) {}
    void redo() override { ++*m_value; }
    void undo() override { --*m_value; }

private:
    int* m_value;
};

QJsonObject rawDoc(int value) {
    return QJsonObject{{QStringLiteral("id"), QStringLiteral("seq")},
                       {QStringLiteral("projectId"), QStringLiteral("p")},
                       {QStringLiteral("name"), QStringLiteral("n")},
                       {QStringLiteral("fps"), 30},
                       {QStringLiteral("width"), 1920},
                       {QStringLiteral("height"), 1080},
                       {QStringLiteral("updatedAt"), QStringLiteral("r0")},
                       {QStringLiteral("tracks"), QJsonArray{}},
                       {QStringLiteral("clips"),
                        QJsonArray{QJsonObject{{QStringLiteral("id"), QStringLiteral("a")},
                                               {QStringLiteral("trackId"), QStringLiteral("t1")},
                                               {QStringLiteral("name"), QStringLiteral("Clip A")},
                                               {QStringLiteral("startMs"), value},
                                               {QStringLiteral("durationMs"), 1000},
                                               {QStringLiteral("mediaType"), QStringLiteral("video")},
                                               {QStringLiteral("sourceType"), QStringLiteral("imported")},
                                               {QStringLiteral("status"), QStringLiteral("generated")},
                                               {QStringLiteral("locked"), false},
                                               {QStringLiteral("versions"), QJsonArray{}}}}},
                       {QStringLiteral("markers"), QJsonArray{}}};
}

int storedStart(const std::string& body) {
    const auto saved = QJsonDocument::fromJson(QByteArray::fromStdString(body)).object();
    return saved.value(u"document").toObject().value(u"clips").toArray().at(0).toObject().value(u"startMs").toInt(-1);
}

// Thread-safe post onto the test thread, timing each callback on it.
class TimedReceiver final : public host::Receiver {
public:
    void post(std::function<void()> fn) override {
        QMetaObject::invokeMethod(QCoreApplication::instance(), [this, fn = std::move(fn)] {  // the test keeps this receiver alive past its loop
            QElapsedTimer clock;
            clock.start();
            fn();
            samples.push_back(clock.nsecsElapsed());
        }, Qt::QueuedConnection);
    }
    std::vector<qint64> samples;
};

// Thread-safe Documents adapter that exposes backend() == "local" while forwarding
// all operations to an inner fake Documents backend so tests can exercise local-only preflight.
class LocalBackendDocuments final : public docs::Documents {
public:
    explicit LocalBackendDocuments(std::shared_ptr<docs::Documents> inner) : m_inner(std::move(inner)) {}
    host::Op<docs::DocumentEnvelope> load(docs::DocumentKind kind, std::string id, host::Priority p) override {
        return m_inner->load(kind, std::move(id), p);
    }
    host::Op<docs::DocumentEnvelope> create(docs::DocumentKind kind, host::Bytes input) override {
        return m_inner->create(kind, std::move(input));
    }
    host::Op<docs::SaveResult> save(docs::SaveRequest request) override { return m_inner->save(std::move(request)); }
    host::Op<void> remove(docs::DocumentKind kind, std::string id) override {
        return m_inner->remove(kind, std::move(id));
    }
    host::Subscription watch(docs::DocumentKind kind, std::string id, std::shared_ptr<host::Receiver> on,
                             std::function<void(const docs::DocumentEvent&)> fn) override {
        return m_inner->watch(kind, std::move(id), std::move(on), std::move(fn));
    }
    std::string_view backend() const noexcept override { return "local"; }
    std::string_view instanceId() const noexcept override { return m_inner->instanceId(); }
    docs::DocumentGrants grants() const override { return m_inner->grants(); }
    void setProject(std::string projectId) override { m_inner->setProject(std::move(projectId)); }
    host::ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override {
        return m_inner->shutdown(deadline);
    }

protected:
    std::shared_ptr<host::Lane> codecLane() const override { return std::make_shared<host::Lane>(1); }
    std::function<host::Op<docs::SaveResult>(docs::SaveRequest)> saver() const override {
        return [inner = m_inner](docs::SaveRequest req) { return inner->save(std::move(req)); };
    }

private:
    // Shared with the test fixture that owns the underlying fake backend.
    std::shared_ptr<docs::Documents> m_inner;
};

}  // namespace

class TestAutosaveHost : public QObject {
    Q_OBJECT

    QTemporaryDir m_dir;
    std::shared_ptr<docs::fake::DocumentServer> m_rows;
    std::shared_ptr<docs::Documents> m_documents;
    std::unique_ptr<QUndoStack> m_undo;
    int m_value = 0;
    std::unique_ptr<AutosaveController> m_save;

    int writes() const { return static_cast<int>(m_rows->writes(docs::DocumentKind::Timeline, "seq")); }
    void edit() { m_undo->push(std::make_unique<Bump>(&m_value).release()); }  // owned by the undo stack

private slots:
    void init() {
        m_rows = std::make_shared<docs::fake::DocumentServer>();
        m_rows->put(docs::DocumentKind::Timeline, "seq", "{}", "p");
        docs::DocumentGrants grants;
        grants.readDocuments = grants.writeDocuments = {docs::DocumentKind::Timeline};
        m_documents = docs::fake::make({std::make_shared<host::Lane>(2), "test", m_rows}, grants);
        m_undo = std::make_unique<QUndoStack>();
        m_value = 0;
        SaveTarget target{QUrl(QStringLiteral("http://127.0.0.1:1")), {}, QStringLiteral("seq"), m_dir.path(), {}, m_documents};
        m_save = std::make_unique<AutosaveController>(AssetCacheRoot(m_dir.path()), target, m_undo.get(),
                                                      [this] { return rootFromJson(rawDoc(m_value)); }, QStringLiteral("r0"));
        m_save->setQuitFallbackDirs({m_dir.filePath(QStringLiteral("fallback"))});
        m_save->setExternalSync(false);
        m_save->setAutosave(false);
        m_save->setRetryBaseMs(60000);
    }
    void cleanup() {
        QTRY_COMPARE_WITH_TIMEOUT(AutosaveController::liveFetchWorkers(), 0, 5000);
        m_save.reset();
        m_undo.reset();
        (void)m_documents->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1));
        m_documents.reset();
    }

    void preservesWriterOrderAndExactNumbersAcrossEdits() {
        const QByteArray source = R"({"tracks":[],"extension":{"z":9007199254740993,"a":1e-7},"clips":[]})";
        auto raw = rawDoc(0);
        raw.insert("extension", QJsonDocument::fromJson(source).object().value("extension"));
        SaveTarget target{QUrl{}, {}, QStringLiteral("seq"), m_dir.path(), {}, m_documents};
        AutosaveController controller(AssetCacheRoot(m_dir.path()), target, m_undo.get(),
                                      [&raw] { return rootFromJson(raw); }, QStringLiteral("r0"), source);
        controller.setExternalSync(false);
        controller.setAutosave(false);
        raw.insert("name", "edited");
        edit();
        const auto saved = controller.saveNow();
        QVERIFY2(saved.ok, qPrintable(saved.error));
        const auto body = QByteArray::fromStdString(m_rows->body(docs::DocumentKind::Timeline, "seq"));
        QVERIFY(body.contains(R"("document":{"tracks":[],"extension":{"z":9007199254740993,"a":1e-7},"clips":[)"));
        QCOMPARE(QJsonDocument::fromJson(body).object().value("name").toString(), QStringLiteral("edited"));
    }

    // Walkthrough steps 1 to 5, no other writer: B survives and A is written once.
    void lostReplyThenEditKeepsB() {
        edit();
        m_rows->loseNextReply(host::Errc::Timeout);
        QVERIFY(!m_save->saveNow().ok);
        const QString pending = m_save->pendingMutationId();
        QCOMPARE(pending.size(), 32);
        QCOMPARE(writes(), 1);
        QCOMPARE(m_save->baseUpdatedAt(), QStringLiteral("r0"));
        edit();
        const auto saved = m_save->saveNow();
        QVERIFY2(saved.ok, qPrintable(saved.error));
        QCOMPARE(writes(), 2);
        QCOMPARE(storedStart(m_rows->body(docs::DocumentKind::Timeline, "seq")), 2);
        QCOMPARE(m_save->baseUpdatedAt(), QStringLiteral("r2"));
        QVERIFY(m_save->pendingMutationId().isEmpty());
        QVERIFY(!m_save->dirty());
        QVERIFY(!m_save->conflict());
    }

    // Another writer after A: the repeat returns R1, B on R1 conflicts and never overwrites R2.
    void lostReplyThenConcurrentWriterConflicts() {
        edit();
        m_rows->loseNextReply(host::Errc::Offline);
        QVERIFY(!m_save->saveNow().ok);
        m_rows->writeConcurrently(docs::DocumentKind::Timeline, "seq", "{\"other\":true}");
        edit();
        const auto saved = m_save->saveNow();
        QVERIFY(!saved.ok);
        QVERIFY(saved.conflict);
        QVERIFY(m_save->conflict());
        QCOMPARE(m_rows->body(docs::DocumentKind::Timeline, "seq"), std::string("{\"other\":true}"));
        QCOMPARE(writes(), 1);
        QVERIFY(m_save->pendingMutationId().isEmpty());
    }

    // A lost reply, then an undo back to the acknowledged root: quitting must
    // still settle the pending save, or the server keeps the undone edit (F11).
    void quitSettlesAPendingSaveAfterUndo() {
        edit();
        m_rows->loseNextReply(host::Errc::Timeout);
        QVERIFY(!m_save->saveNow().ok);
        QCOMPARE(storedStart(m_rows->body(docs::DocumentKind::Timeline, "seq")), 1);
        m_undo->undo();
        QVERIFY(!m_save->dirty());
        QVERIFY(m_save->flushBeforeQuit(2000));
        QCOMPARE(storedStart(m_rows->body(docs::DocumentKind::Timeline, "seq")), 0);
        QVERIFY(m_save->pendingMutationId().isEmpty());
    }

    void concurrentWriterConflicts() {
        m_rows->writeConcurrently(docs::DocumentKind::Timeline, "seq", "{\"other\":true}");
        edit();
        const auto saved = m_save->saveNow();
        QVERIFY(saved.conflict);
        QCOMPARE(m_rows->body(docs::DocumentKind::Timeline, "seq"), std::string("{\"other\":true}"));
        QCOMPARE(writes(), 0);
    }

    void outcomeUnknownKeepsThePendingSave_data() {
        QTest::addColumn<int>("code");
        QTest::addColumn<bool>("kept");
        QTest::newRow("timeout") << int(host::Errc::Timeout) << true;
        QTest::newRow("offline") << int(host::Errc::Offline) << true;
        QTest::newRow("cancelled") << int(host::Errc::Cancelled) << true;
        QTest::newRow("server-error") << int(host::Errc::Internal) << true;
        QTest::newRow("busy") << int(host::Errc::Busy) << true;
        QTest::newRow("invalid") << int(host::Errc::Invalid) << false;
    }
    void outcomeUnknownKeepsThePendingSave() {
        QFETCH(int, code);
        QFETCH(bool, kept);
        edit();
        m_rows->failNext(static_cast<host::Errc>(code));
        QVERIFY(!m_save->saveNow().ok);
        const QString pending = m_save->pendingMutationId();
        QCOMPARE(!pending.isEmpty(), kept);
        if (!kept) return;
        m_rows->failNext(static_cast<host::Errc>(code));
        QVERIFY(!m_save->saveNow().ok);
        QCOMPARE(m_save->pendingMutationId(), pending);
        QVERIFY(m_save->saveNow().ok);
        QCOMPARE(writes(), 1);
        QVERIFY(m_save->pendingMutationId().isEmpty());
    }

    void noSaveRunsOnTheUiThread() {
        edit();
        m_rows->loseNextReply(host::Errc::Timeout);
        QVERIFY(!m_save->saveNow().ok);
        edit();
        QVERIFY(m_save->saveNow().ok);
        const auto roles = m_rows->saveRoles();
        QCOMPARE(roles.size(), std::size_t(3));
        for (const auto role : roles) QVERIFY(role == host::ThreadRole::HostLane);
    }

    // Strict protocol preflight rejects undeclared keys before calling Documents::save in local mode.
    void preflightRejectsUnknownFieldsBeforeSend() {
        QJsonObject invalid = rawDoc(1);
        auto clips = invalid.value(u"clips").toArray();
        auto clip = clips.at(0).toObject();
        clip.insert(QStringLiteral("inventedKey"), 123);
        clips[0] = clip;
        invalid.insert(QStringLiteral("clips"), clips);
        invalid.insert(QStringLiteral("tempo"),
                       QJsonObject{{QStringLiteral("bpm"), 120},
                                   {QStringLiteral("offsetMs"), 0},
                                   {QStringLiteral("timeSignature"),
                                    QJsonObject{{QStringLiteral("beatsPerBar"), 4}, {QStringLiteral("beatUnit"), 4}}},
                                   {QStringLiteral("swing"), 0.5}});
        bool useInvalid = false;
        auto localDocs = std::make_shared<LocalBackendDocuments>(m_documents);
        SaveTarget target{QUrl{}, {}, QStringLiteral("seq"), m_dir.path(), {}, localDocs};
        AutosaveController controller(AssetCacheRoot(m_dir.path()), target, m_undo.get(),
                                      [&] { return rootFromJson(useInvalid ? invalid : rawDoc(m_value)); },
                                      QStringLiteral("r0"));
        controller.setQuitFallbackDirs({m_dir.filePath(QStringLiteral("fallback"))});
        controller.setExternalSync(false);
        controller.setAutosave(false);

        useInvalid = true;
        edit();
        const auto saved = controller.saveNow();
        QVERIFY(!saved.ok);
        QVERIFY(!saved.conflict);
        QCOMPARE(writes(), 0);
        QVERIFY(controller.pendingMutationId().isEmpty());
        const QStringList expected{QStringLiteral("document.clips[0].inventedKey"), QStringLiteral("document.tempo.swing")};
        QCOMPARE(saved.unknownFields, expected);
        QCOMPARE(controller.unknownFields(), expected);
        QVERIFY(QFileInfo::exists(saved.keptCopy));
        QVERIFY(controller.dirty());
    }

    // Strict protocol preflight rejects missing required fields before calling Documents::save in local mode.
    void preflightRejectsSchemaInvalidDocumentBeforeSend() {
        QJsonObject invalid = rawDoc(1);
        invalid.insert(QStringLiteral("clips"),
                       QJsonArray{QJsonObject{{QStringLiteral("id"), QStringLiteral("bad")},
                                              {QStringLiteral("startMs"), 1}}});
        bool useInvalid = false;
        auto localDocs = std::make_shared<LocalBackendDocuments>(m_documents);
        SaveTarget target{QUrl{}, {}, QStringLiteral("seq"), m_dir.path(), {}, localDocs};
        AutosaveController controller(AssetCacheRoot(m_dir.path()), target, m_undo.get(),
                                      [&] { return rootFromJson(useInvalid ? invalid : rawDoc(m_value)); },
                                      QStringLiteral("r0"));
        controller.setQuitFallbackDirs({m_dir.filePath(QStringLiteral("fallback"))});
        controller.setExternalSync(false);
        controller.setAutosave(false);

        useInvalid = true;
        edit();
        const auto saved = controller.saveNow();
        QVERIFY(!saved.ok);
        QCOMPARE(writes(), 0);
        QVERIFY(saved.unknownFields.isEmpty());
        QVERIFY2(saved.error.contains(QStringLiteral("trackId")), qPrintable(saved.error));
    }

    // Remote saves skip client-side strict preflight so forward-compatible fields reach the authoritative server.
    void remoteSaveAllowsForwardCompatibleExtraFields() {
        QJsonObject forwardCompat = rawDoc(1);
        auto clips = forwardCompat.value(u"clips").toArray();
        auto clip = clips.at(0).toObject();
        clip.insert(QStringLiteral("futureFeatureFlag"), true);
        clips[0] = clip;
        forwardCompat.insert(QStringLiteral("clips"), clips);
        bool useForward = false;
        SaveTarget target{QUrl(QStringLiteral("http://127.0.0.1:1")), {}, QStringLiteral("seq"), m_dir.path(), {}, m_documents};
        AutosaveController controller(AssetCacheRoot(m_dir.path()), target, m_undo.get(),
                                      [&] { return rootFromJson(useForward ? forwardCompat : rawDoc(m_value)); },
                                      QStringLiteral("r0"));
        controller.setQuitFallbackDirs({m_dir.filePath(QStringLiteral("fallback"))});
        controller.setExternalSync(false);
        controller.setAutosave(false);

        useForward = true;
        edit();
        const auto saved = controller.saveNow();
        QVERIFY2(saved.ok, qPrintable(saved.error));
        QCOMPARE(writes(), 1);
        const std::string stored = m_rows->body(docs::DocumentKind::Timeline, "seq");
        QVERIFY(stored.find("\"futureFeatureFlag\":true") != std::string::npos);
    }

    // Preflight scans deduplicated sorted 32-hex asset references across supported fields via nodetool::protocol::refsOf.
    void preflightScansAssetRefsWithProtocolRefsOf() {
        const QString idA = QStringLiteral("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        const QString idB = QStringLiteral("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
        const QString idC = QStringLiteral("cccccccccccccccccccccccccccccccc");
        const QString idD = QStringLiteral("dddddddddddddddddddddddddddddddd");
        const QString idE = QStringLiteral("eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");
        QJsonObject withRefs = rawDoc(1);
        auto clips = withRefs.value(u"clips").toArray();
        auto clip = clips.at(0).toObject();
        clip.insert(QStringLiteral("currentAssetId"), idD);
        clip.insert(QStringLiteral("thumbnailAssetId"), idB);
        clip.insert(QStringLiteral("waveformAssetId"), idA);
        clip.insert(QStringLiteral("referenceEntityIds"), QJsonArray{idC, idA});
        clip.insert(QStringLiteral("versions"),
                    QJsonArray{QJsonObject{{QStringLiteral("id"), QStringLiteral("v1")},
                                           {QStringLiteral("jobId"), QStringLiteral("j1")},
                                           {QStringLiteral("workflowUpdatedAt"), QStringLiteral("2026-12-01T00:00:00Z")},
                                           {QStringLiteral("dependencyHash"), QStringLiteral("h1")},
                                           {QStringLiteral("paramOverridesSnapshot"), QJsonObject{}},
                                           {QStringLiteral("status"), QStringLiteral("success")},
                                           {QStringLiteral("assetId"), idE},
                                           {QStringLiteral("createdAt"), QStringLiteral("2026-12-01T00:00:00Z")}}});
        clips[0] = clip;
        withRefs.insert(QStringLiteral("clips"), clips);
        bool useRefs = false;
        SaveTarget target{QUrl(QStringLiteral("http://127.0.0.1:1")), {}, QStringLiteral("seq"), m_dir.path(), {}, m_documents};
        AutosaveController controller(AssetCacheRoot(m_dir.path()), target, m_undo.get(),
                                      [&] { return rootFromJson(useRefs ? withRefs : rawDoc(m_value)); },
                                      QStringLiteral("r0"));
        controller.setQuitFallbackDirs({m_dir.filePath(QStringLiteral("fallback"))});
        controller.setExternalSync(false);
        controller.setAutosave(false);

        useRefs = true;
        edit();
        const auto saved = controller.saveNow();
        QVERIFY2(saved.ok, qPrintable(saved.error));
        QCOMPARE(controller.lastAssetRefs(), (QStringList{idA, idB, idC, idD, idE}));
    }

    // T6: Host work on the UI thread per event: submission and the delivered callback.
    void t6UiThreadHostWork() {
        auto receiver = std::make_shared<TimedReceiver>();
        const QByteArray body = QJsonDocument(rawDoc(0)).toJson(QJsonDocument::Compact).repeated(20000);
        auto shared = std::make_shared<const QByteArray>(body);
        const auto view = std::as_bytes(std::span(shared->constData(), static_cast<std::size_t>(shared->size())));
        std::vector<qint64> submits;
        int wrongThread = 0;
        QString base = QStringLiteral("r0");
        for (int i = 0; i < 200; ++i) {
            QElapsedTimer clock;
            clock.start();
            const auto id = QUuid::createUuid().toString(QUuid::Id128).toStdString();
            auto op = m_documents->save({docs::DocumentKind::Timeline, "seq", id, {base.toStdString(), 0},
                                         host::Bytes::adopt(shared, view), {}});
            bool done = false;
            auto task = std::move(op).then(receiver, [&done, &base, &wrongThread](host::Result<docs::SaveResult> r) {
                if (!r && r.error().code == host::Errc::WrongThread) ++wrongThread;
                if (r) base = QString::fromStdString(r.value().revision.updatedAt);
                done = true;
            });
            submits.push_back(clock.nsecsElapsed());
            QTRY_VERIFY(done);
        }
        QCOMPARE(wrongThread, 0);
        QCOMPARE(writes(), 200);
        QCOMPARE(receiver->samples.size(), std::size_t{200});
        const auto roles = m_rows->saveRoles();
        QCOMPARE(roles.size(), std::size_t{200});
        QVERIFY(std::none_of(roles.begin(), roles.end(), [](host::ThreadRole role) { return role == host::ThreadRole::Ui; }));
#ifdef NT_AUTOSAVE_BENCH
        std::sort(submits.begin(), submits.end());
        auto& callbacks = receiver->samples;
        std::sort(callbacks.begin(), callbacks.end());
        const auto ms = [](const std::vector<qint64>& v, std::size_t percent) {
            return double(v[std::min(v.size() - 1, v.size() * percent / 100)]) / 1e6;
        };
        std::printf("T6 body_bytes=%lld submit_ms p50=%.4f p99=%.4f max=%.4f callback_ms p50=%.4f p99=%.4f max=%.4f\n",
                    static_cast<long long>(body.size()), ms(submits, 50), ms(submits, 99), ms(submits, 100),
                    ms(callbacks, 50), ms(callbacks, 99), ms(callbacks, 100));
        QVERIFY2(ms(submits, 99) <= 0.2 && ms(callbacks, 99) <= 0.2, "T6: at most 0.2 ms of Host work per UI event");
#endif
    }
};

int main(int argc, char** argv) {
    QCoreApplication app(argc, argv);
    host::setThreadRole(host::ThreadRole::Ui);
    TestAutosaveHost test;
#ifdef NT_AUTOSAVE_BENCH
    if (argc == 1) {
        QStringList args{QString::fromLocal8Bit(argv[0]), QStringLiteral("t6UiThreadHostWork")};
        return QTest::qExec(&test, args);
    }
#endif
    return QTest::qExec(&test, argc, argv);
}

#include "tst_autosavehost.moc"
