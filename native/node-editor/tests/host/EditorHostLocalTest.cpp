// EditorHost in local mode (A7a, A7c, A7e) on a temporary data folder: the
// datastore, the module bundles, writer.lock and an in-memory secret store.
// Nothing reads the OS keychain.
#include "host/EditorHost.h"
#include "host/RowJson.h"

#include <nodetool/media/media.h>
#include <nodetool/secrets/secrets.h>

#include <QCoreApplication>
#include <QCryptographicHash>
#include <QDir>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QScopeGuard>
#include <QTemporaryDir>
#include <QtTest>

using namespace nodetool;
using namespace nodetool::node_editor;

namespace {
EditorHost::LocalOptions options(const QString &dataDir) {
    EditorHost::LocalOptions local;
    local.dataDir = dataDir;
    local.moduleDir = QStringLiteral(NODETOOL_EDITOR_MODULE_DIR);
    local.secretItems = secrets::memoryItems();
    return local;
}
QString text(const Bytes &bytes) {
    const auto view = bytes.view();
    return QString::fromUtf8(reinterpret_cast<const char *>(view.data()), static_cast<qsizetype>(view.size()));
}
QStringList workflowIds(EditorHost &host) {
    auto page = std::move(host.rows()->listPage(rows::Kind::Workflow, {})).wait();
    if (!page) { qWarning() << "list failed:" << page.error().message.c_str(); return {}; }
    auto listed = rowjson::workflows(page.value());
    if (!listed) { return {}; }
    QStringList ids;
    for (const auto &row : listed.value()) { ids.append(row.toObject()["id"].toString()); }
    return ids;
}
// Opens and migrates the data folder, creates one workflow through the
// documents module's create procedure, and closes the folder.
QString prepare(const QString &dataDir, const QString &name) {
    auto opened = EditorHost::openLocal(options(dataDir));
    if (!opened) { qWarning() << opened.error().message.c_str(); return {}; }
    const QJsonObject body{{"name", name}, {"graph", QJsonObject{{"nodes", QJsonArray{}}, {"edges", QJsonArray{}}}}};
    auto created = std::move(opened.value()->documents()->create(documents::DocumentKind::Workflow,
        rowjson::bytesOf(QJsonDocument(body).toJson(QJsonDocument::Compact)))).wait();
    if (!created) { qWarning() << "create failed:" << created.error().message.c_str(); }
    (void)opened.value()->shutdown();
    return created ? QString::fromStdString(created.value().id) : QString();
}
} // namespace

class EditorHostLocalTest : public QObject {
    Q_OBJECT
private slots:
    void opensListsSavesAndReloads() {
        QTemporaryDir dir; QVERIFY(dir.isValid());
        const QString id = prepare(dir.path(), QStringLiteral("Local"));
        QVERIFY(!id.isEmpty());
        {
            auto opened = EditorHost::openLocal(options(dir.path()));
            QVERIFY2(opened, opened ? "" : opened.error().message.c_str());
            auto host = std::move(opened).value();
            QVERIFY(host->isLocal());
            QVERIFY(!host->readOnly());
            QVERIFY(host->app().holdsWriterLock());
            QVERIFY(!host->session());
            QCOMPARE(workflowIds(*host), QStringList{id});
            auto made = std::move(host->documents()->load(documents::DocumentKind::Workflow, id.toStdString())).wait();
            QVERIFY2(made, made ? "" : made.error().message.c_str());

            const QJsonObject edited{{"name", "Local"}, {"graph", QJsonObject{
                {"nodes", QJsonArray{QJsonObject{{"id", "n1"}, {"type", "nodetool.constant.String"}}}}, {"edges", QJsonArray{}}}}};
            auto saved = std::move(host->documents()->save({documents::DocumentKind::Workflow, id.toStdString(),
                std::string(32, 'a'), made.value().revision, rowjson::bytesOf(QJsonDocument(edited).toJson(QJsonDocument::Compact)),
                {}, {"autosave", false, {}, 10}})).wait();
            QVERIFY2(saved, saved ? "" : saved.error().message.c_str());

            // EditorRpc has no server in local mode (A7e).
            auto rpc = std::move(host->rpc().query(QStringLiteral("workers.list"))).wait();
            QVERIFY(!rpc);
            QCOMPARE(rpc.error().code, Errc::Unsupported);
            auto rest = std::move(host->rpc().rest("GET", QStringLiteral("/api/assets"))).wait();
            QVERIFY(!rest);
            QCOMPARE(rest.error().code, Errc::Unsupported);
            QCOMPARE(host->shutdown(), ShutdownStatus::Complete);
        }
        // A restart reads the edit back.
        auto reopened = EditorHost::openLocal(options(dir.path()));
        QVERIFY2(reopened, reopened ? "" : reopened.error().message.c_str());
        auto host = std::move(reopened).value();
        auto loaded = std::move(host->documents()->load(documents::DocumentKind::Workflow, id.toStdString())).wait();
        QVERIFY2(loaded, loaded ? "" : loaded.error().message.c_str());
        QVERIFY(text(loaded.value().body).contains(QStringLiteral("n1")));
    }

    // A second instance on the same folder reports the writer lock and opens read-only (A7c).
    void secondInstanceOpensReadOnly() {
        QTemporaryDir dir; QVERIFY(dir.isValid());
        const QString id = prepare(dir.path(), QStringLiteral("Shared"));
        QVERIFY(!id.isEmpty());
        auto first = EditorHost::openLocal(options(dir.path()));
        QVERIFY2(first, first ? "" : first.error().message.c_str());

        auto second = EditorHost::openLocal(options(dir.path()));
        QVERIFY2(second, second ? "" : second.error().message.c_str());
        auto host = std::move(second).value();
        QVERIFY(host->readOnly());
        QVERIFY(!host->app().holdsWriterLock());
        QVERIFY(host->writerLockError().startsWith(QStringLiteral("Another NodeTool app is currently using")));
        // Reads work, and the lock holder keeps the writer role.
        QCOMPARE(workflowIds(*host), QStringList{id});
        auto loaded = std::move(host->rows()->loadDocument(rows::DocumentKind::Workflow, id.toStdString())).wait();
        QVERIFY2(loaded, loaded ? "" : loaded.error().message.c_str());
        QVERIFY(text(loaded.value()).contains(id));
        // Documents::load falls back to the read module on a read-only host.
        auto document = std::move(host->documents()->load(documents::DocumentKind::Workflow, id.toStdString())).wait();
        QVERIFY2(document, document ? "" : document.error().message.c_str());
        QVERIFY(text(document.value().body).contains(id));
        auto writable = std::move(first.value()->documents()->load(documents::DocumentKind::Workflow, id.toStdString())).wait();
        QVERIFY(writable);
        const QJsonObject body{{"name", "Shared"}, {"graph", QJsonObject{{"nodes", QJsonArray{}}, {"edges", QJsonArray{}}}}};
        auto refused = std::move(host->documents()->save({documents::DocumentKind::Workflow, id.toStdString(),
            std::string(32, 'b'), writable.value().revision, rowjson::bytesOf(QJsonDocument(body).toJson(QJsonDocument::Compact)),
            {}, {}})).wait();
        QVERIFY(!refused);
        QCOMPARE(refused.error().code, Errc::NotGranted);
        QVERIFY(first.value()->app().holdsWriterLock());
    }

    // A database from before the current schema migrates at open, so saves work.
    void olderDatabaseMigratesAtOpen() {
        QTemporaryDir dir; QVERIFY(dir.isValid());
        {
            QFile empty(dir.filePath(QStringLiteral("nodetool.sqlite3")));
            QVERIFY(empty.open(QIODevice::WriteOnly));
        }
        auto opened = EditorHost::openLocal(options(dir.path()));
        QVERIFY2(opened, opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        QVERIFY(!host->readOnly());
        const QJsonObject body{{"name", "Old"}, {"graph", QJsonObject{{"nodes", QJsonArray{}}, {"edges", QJsonArray{}}}}};
        auto created = std::move(host->documents()->create(documents::DocumentKind::Workflow,
            rowjson::bytesOf(QJsonDocument(body).toJson(QJsonDocument::Compact)))).wait();
        QVERIFY2(created, created ? "" : created.error().message.c_str());
        QCOMPARE(host->shutdown(), ShutdownStatus::Complete);
    }

    void missingModulesFail() {
        QTemporaryDir dir; QVERIFY(dir.isValid());
        auto local = options(dir.path());
        local.owner = nodetool::app::LocalOwner::InProcess;
        local.moduleDir = dir.filePath(QStringLiteral("none"));
        auto opened = EditorHost::openLocal(std::move(local));
        QVERIFY(!opened);
        QCOMPARE(opened.error().code, Errc::NotFound);
    }

    void daemonModeOpensCreatesListsAndSaves() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) {
            QSKIP("NODETOOL_DAEMON_PATH is not set");
        }
        qputenv("NODETOOL_DAEMON_TEST_KEY_STORE", "none");
        const auto envGuard = qScopeGuard([] { qunsetenv("NODETOOL_DAEMON_TEST_KEY_STORE"); });

        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        EditorHost::LocalOptions local;
        local.owner = nodetool::app::LocalOwner::Daemon;
        local.dataDir = dir.path();
        // Daemon mode does not need in-process module bundles.
        local.moduleDir = dir.filePath(QStringLiteral("none"));
        auto opened = EditorHost::openLocal(std::move(local));
        QVERIFY2(opened, opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        QVERIFY(host->isLocal());
        QVERIFY(host->app().usesDaemon());
        QVERIFY(!host->readOnly());

        const QJsonObject body{{"name", "Daemon Workflow"},
                               {"graph", QJsonObject{{"nodes", QJsonArray{}}, {"edges", QJsonArray{}}}}};
        auto created = std::move(host->documents()->create(
                                     documents::DocumentKind::Workflow,
                                     rowjson::bytesOf(QJsonDocument(body).toJson(QJsonDocument::Compact))))
                           .wait();
        QVERIFY2(created, created ? "" : created.error().message.c_str());
        const QString id = QString::fromStdString(created.value().id);
        QCOMPARE(workflowIds(*host), QStringList{id});

        auto loaded = std::move(host->documents()->load(documents::DocumentKind::Workflow, id.toStdString())).wait();
        QVERIFY2(loaded, loaded ? "" : loaded.error().message.c_str());
        QVERIFY(text(loaded.value().body).contains(QStringLiteral("Daemon Workflow")));
        QCOMPARE(host->shutdown(), ShutdownStatus::Complete);
    }

    void localPackageMediaResolvesFromAssetsDirAndManifestCache() {
        QTemporaryDir dataDir;
        QTemporaryDir assetsDir;
        QTemporaryDir cacheDir;
        QVERIFY(dataDir.isValid() && assetsDir.isValid() && cacheDir.isValid());
        const QString id = prepare(dataDir.path(), QStringLiteral("PkgMedia"));
        QVERIFY(!id.isEmpty());

        // 1. Direct file in NODETOOL_PACKAGE_ASSETS_DIR.
        QVERIFY(QDir(assetsDir.path()).mkpath(QStringLiteral("sample-pkg/clips")));
        const QByteArray directBytes("direct-package-media");
        {
            QFile f(assetsDir.filePath(QStringLiteral("sample-pkg/clips/demo.png")));
            QVERIFY(f.open(QIODevice::WriteOnly));
            QCOMPARE(f.write(directBytes), directBytes.size());
        }

        // 2. Manifest entry resolved from NODETOOL_PACKAGE_MEDIA_CACHE.
        const QByteArray cachedBytes("cached-manifest-media-payload");
        const QByteArray sha256 = QCryptographicHash::hash(cachedBytes, QCryptographicHash::Sha256).toHex();
        {
            QFile cachedFile(cacheDir.filePath(QString::fromLatin1(sha256) + QStringLiteral(".jpg")));
            QVERIFY(cachedFile.open(QIODevice::WriteOnly));
            QCOMPARE(cachedFile.write(cachedBytes), cachedBytes.size());
        }
        {
            const QJsonObject manifest{
                {QStringLiteral("version"), 1},
                {QStringLiteral("base"), QStringLiteral("https://media.nodetool.ai/package-media/")},
                {QStringLiteral("files"),
                 QJsonObject{{QStringLiteral("recipe-inputs/cached.jpg"),
                              QJsonObject{{QStringLiteral("sha256"), QString::fromLatin1(sha256)},
                                          {QStringLiteral("size"), cachedBytes.size()}}}}},
            };
            QFile mf(assetsDir.filePath(QStringLiteral("manifest-pkg.media.json")));
            QVERIFY(mf.open(QIODevice::WriteOnly));
            const QByteArray json = QJsonDocument(manifest).toJson(QJsonDocument::Compact);
            QCOMPARE(mf.write(json), json.size());
        }

        qputenv("NODETOOL_PACKAGE_ASSETS_DIR", assetsDir.path().toUtf8());
        qputenv("NODETOOL_PACKAGE_MEDIA_CACHE", cacheDir.path().toUtf8());
        const auto envGuard = qScopeGuard([] {
            qunsetenv("NODETOOL_PACKAGE_ASSETS_DIR");
            qunsetenv("NODETOOL_PACKAGE_MEDIA_CACHE");
        });

        auto opened = EditorHost::openLocal(options(dataDir.path()));
        QVERIFY2(opened, opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        QVERIFY(host->media() != nullptr);

        auto directLease = host->media()
                               ->acquire({MediaRef::Kind::Package, "sample-pkg/clips/demo.png"},
                                         {MediaUse::Export, Priority::Interactive})
                               .wait();
        QVERIFY2(directLease, directLease ? "" : directLease.error().message.c_str());
        QCOMPARE(directLease.value().variant(), MediaVariant::Package);
        QCOMPARE(directLease.value().size(), static_cast<std::uint64_t>(directBytes.size()));

        auto cachedLease = host->media()
                               ->acquire({MediaRef::Kind::Package, "package://manifest-pkg/recipe-inputs/cached.jpg"},
                                         {MediaUse::Export, Priority::Interactive})
                               .wait();
        QVERIFY2(cachedLease, cachedLease ? "" : cachedLease.error().message.c_str());
        QCOMPARE(cachedLease.value().variant(), MediaVariant::Package);
        QCOMPARE(cachedLease.value().size(), static_cast<std::uint64_t>(cachedBytes.size()));

        // Traversal is rejected.
        auto traversal = host->media()
                             ->acquire({MediaRef::Kind::Package, "sample-pkg/../nodetool.sqlite3"},
                                       {MediaUse::Export, Priority::Interactive})
                             .wait();
        QVERIFY(!traversal);
        QCOMPARE(traversal.error().code, Errc::Invalid);

        // Repo checkout discovery finds nodetool-base example media without extra mediaRoots.
        auto repoLease = host->media()
                             ->acquire({MediaRef::Kind::Package, "nodetool-base/recipe-inputs/coffee.jpg"},
                                       {MediaUse::Export, Priority::Interactive})
                             .wait();
        QVERIFY2(repoLease, repoLease ? "" : repoLease.error().message.c_str());
        QCOMPARE(repoLease.value().variant(), MediaVariant::Package);
        QVERIFY(repoLease.value().size() > 0);

        QCOMPARE(host->shutdown(), ShutdownStatus::Complete);
    }
};

QTEST_GUILESS_MAIN(EditorHostLocalTest)
#include "EditorHostLocalTest.moc"
